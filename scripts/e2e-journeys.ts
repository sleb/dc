import * as ts from "typescript";

// Policy checker for the journey specs (docs/testing.md 4.10, J1, L4, B1, TT9, TT12): a journey asserts step arrival and
// cross-device state only, so its source may not use browser layout, geometry, styling, screenshot or class-inspection
// APIs. Contract 4.7's browser layout owners are an exact list so a moved layout claim cannot lose its owner. Planted
// fixtures in `e2e-journeys.test.ts` prove every violation fails for the stated reason.

export type JourneySource = { path: string; text: string };
export type JourneyViolationCode = "J1" | "J2";
export type JourneyViolation = { code: JourneyViolationCode; file: string; api?: string; line?: number; message: string };

/** Browser APIs banned in a journey; layout, geometry, styling and screenshots belong to the 4.7 layout specs. */
export const BANNED_JOURNEY_APIS = [
  "getBoundingClientRect",
  "getClientRects",
  "getComputedStyle",
  "boundingBox",
  "scrollWidth",
  "clientWidth",
  "scrollHeight",
  "clientHeight",
  "innerWidth",
  "innerHeight",
  "setViewportSize",
  "screenshot",
  "testInfo.attach",
  "elementHandle",
  "compareDocumentPosition",
  "toHaveCSS",
  "className",
  "classList",
] as const;

const BANNED_NAMES = new Set<string>(BANNED_JOURNEY_APIS.filter((api) => api !== "testInfo.attach"));

function unwrap(node: ts.Expression): ts.Expression {
  let cur = node;
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAsExpression(cur) ||
    ts.isTypeAssertionExpression(cur) ||
    ts.isSatisfiesExpression(cur) ||
    ts.isNonNullExpression(cur)
  )
    cur = cur.expression;
  return cur;
}

type Hit = { api: string; line: number };

/** Every banned API identifier, property or element access in a source, in source order; comments and strings are not calls. */
function bannedApisIn(source: JourneySource): Hit[] {
  const sf = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const hits: Hit[] = [];
  const report = (api: string, node: ts.Node): void => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    hits.push({ api, line: line + 1 });
  };
  const isTestInfo = (expr: ts.Expression): boolean => {
    const node = unwrap(expr);
    return ts.isIdentifier(node) && node.text === "testInfo";
  };
  const isPropertyName = (node: ts.Identifier): boolean => {
    const parent = node.parent;
    return (
      (ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node
    );
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && BANNED_NAMES.has(node.text) && !isPropertyName(node)) report(node.text, node);
    if (ts.isPropertyAccessExpression(node) && node.name.text === "attach" && isTestInfo(node.expression)) report("testInfo.attach", node);
    if (ts.isElementAccessExpression(node)) {
      const arg = node.argumentExpression;
      if (arg !== undefined && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
        if (BANNED_NAMES.has(arg.text)) report(arg.text, node);
        else if (arg.text === "attach" && isTestInfo(node.expression)) report("testInfo.attach", node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

/** Return every banned browser API used by a journey source (J1). */
export function checkJourneySources(sources: readonly JourneySource[]): JourneyViolation[] {
  const violations: JourneyViolation[] = [];
  for (const source of sources) {
    for (const hit of bannedApisIn(source)) {
      violations.push({
        code: "J1",
        file: source.path,
        api: hit.api,
        line: hit.line,
        message: `${hit.api} is a browser layout/geometry/screenshot API banned in a journey spec (J1); the claim belongs to a layout spec named in docs/testing.md 4.7 or a component/static owner`,
      });
    }
  }
  return violations;
}

/** Compare contract 4.7's browser layout owners with the exact expected list (J2). */
export function checkJourneyLayoutOwners(actual: readonly string[], expected: readonly string[], file = "docs/testing.md"): JourneyViolation[] {
  const violations: JourneyViolation[] = [];
  const counts = new Map<string, number>();
  for (const owner of actual) counts.set(owner, (counts.get(owner) ?? 0) + 1);
  const wanted = new Set(expected);
  for (const owner of expected) {
    if (!counts.has(owner)) violations.push({ code: "J2", file, message: `contract 4.7 is missing layout owner "${owner}"` });
  }
  for (const [owner, count] of counts) {
    if (!wanted.has(owner)) violations.push({ code: "J2", file, message: `contract 4.7 lists unexpected layout owner "${owner}"` });
    if (count > 1) violations.push({ code: "J2", file, message: `contract 4.7 lists layout owner "${owner}" ${count} times` });
  }
  return violations;
}
