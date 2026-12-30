import * as ts from "typescript";

// Policy checker for e2e output (TT10, B1, issue #279): the suite captures no screenshots and attaches no output,
// because no named review consumes them. Playwright's `retain-on-failure` trace and the failure-only report upload
// remain the diagnostics. A screenshot/attach call (property or string-literal element access) fails naming the file,
// line and API; the decision covers every e2e source, support helpers included.

export type OutputSource = { path: string; text: string };
export type OutputViolation = { code: string; file: string; line: number; api: string; message: string };

const BANNED_APIS = new Set(["screenshot", "attach", "toHaveScreenshot"]);

function unwrap(node: ts.Expression): ts.Expression {
  let cur = node;
  while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isTypeAssertionExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur)) {
    cur = cur.expression;
  }
  return cur;
}

function apiName(callee: ts.Expression): string | null {
  const node = unwrap(callee);
  if (ts.isPropertyAccessExpression(node)) {
    const name = node.name.text;
    return BANNED_APIS.has(name) ? name : null;
  }
  if (ts.isElementAccessExpression(node)) {
    const arg = node.argumentExpression;
    if (arg === undefined) return null;
    if (!ts.isStringLiteral(arg) && !ts.isNoSubstitutionTemplateLiteral(arg)) return null;
    return BANNED_APIS.has(arg.text) ? arg.text : null;
  }
  return null;
}

/** Every screenshot/attachment call in the given e2e sources; an empty list means no unread output is captured. */
export function checkE2eOutput(sources: readonly OutputSource[]): OutputViolation[] {
  const violations: OutputViolation[] = [];
  for (const source of sources) {
    const sf = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const api = apiName(node.expression);
        if (api !== null) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push({
            code: "O1",
            file: source.path,
            line,
            api,
            message: `${api}() captures output with no named review consumer (TT10, #279)`,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.api.localeCompare(b.api));
}
