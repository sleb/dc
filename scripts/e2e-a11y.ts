import * as ts from "typescript";

// Policy checker for accessibility scan ownership (LLD 7 section 11.3, TT9, B1): only the one axe helper
// (`e2e/support/a11y.ts`), the two walk specs (`e2e/a11y.spec.ts` and `e2e/table-a11y.spec.ts`) and the exact
// feature-scan exception allowlist call `scan()`. Each exception names the spec file, the exact label argument source
// text and the exact static call-site count, with a non-empty reason; a stale (unmatched) exception fails too.

export type A11ySource = { path: string; text: string };
export type FeatureScanException = { file: string; label: string; count: number; reason: string };
export type A11yViolationCode = "A1" | "A2" | "A3" | "A4";
export type A11yViolation = { code: A11yViolationCode; file: string; label?: string; message: string };

/** The only files that own the axe helper and the two screen walks. */
export const A11Y_OWNER_FILES: readonly string[] = ["e2e/support/a11y.ts", "e2e/a11y.spec.ts", "e2e/table-a11y.spec.ts"];
const OWNER = new Set(A11Y_OWNER_FILES);

type ScanCall = { label: string };

function unwrap(node: ts.Expression): ts.Expression {
  let cur = node;
  while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isTypeAssertionExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur)) cur = cur.expression;
  return cur;
}

/** Local identifiers bound to `scan` from the support/a11y module (aliases included) and namespaces importing it. */
function scanBindings(sf: ts.SourceFile): { names: Set<string>; namespaces: Set<string> } {
  const names = new Set(["scan"]);
  const namespaces = new Set<string>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const spec = stmt.moduleSpecifier.text;
    if (!/support\/a11y(?:\.ts)?$/.test(spec)) continue;
    const bindings = stmt.importClause?.namedBindings;
    if (bindings === undefined) continue;
    if (ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
    } else {
      for (const el of bindings.elements) {
        if (el.propertyName?.text === "scan" || (el.propertyName === undefined && el.name.text === "scan")) names.add(el.name.text);
      }
    }
  }
  return { names, namespaces };
}

function isScanCallee(callee: ts.Expression, bindings: { names: Set<string>; namespaces: Set<string> }): boolean {
  const node = unwrap(callee);
  if (ts.isIdentifier(node)) return bindings.names.has(node.text);
  if (ts.isPropertyAccessExpression(node) && node.name.text === "scan") {
    const left = unwrap(node.expression);
    if (ts.isIdentifier(left)) return left.text === "a11y" || bindings.namespaces.has(left.text);
  }
  return false;
}

/** Every `scan(...)` call in one source, in source order, with the exact source text of its label argument. */
function scanCalls(source: A11ySource): ScanCall[] {
  const sf = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const bindings = scanBindings(sf);
  const calls: ScanCall[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isScanCallee(node.expression, bindings)) {
      const labelExpr = node.arguments[1];
      const label = labelExpr === undefined ? "(missing label)" : labelExpr.getText(sf).trim();
      calls.push({ label });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
}

const keyOf = (file: string, label: string): string => `${file}\u0000${label}`;

/** Return every violation of the one-owner-per-screen scan policy, planted controls and stale exceptions included. */
export function checkE2eA11y(sources: readonly A11ySource[], allowlist: readonly FeatureScanException[]): A11yViolation[] {
  const violations: A11yViolation[] = [];
  const counts = new Map<string, number>();
  const allowed = new Set<string>();
  for (const entry of allowlist) allowed.add(keyOf(entry.file, entry.label));

  for (const source of sources) {
    if (OWNER.has(source.path)) continue;
    for (const call of scanCalls(source)) {
      const key = keyOf(source.path, call.label);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (!allowed.has(key)) {
        violations.push({ code: "A1", file: source.path, label: call.label, message: `scan() call with label ${call.label} is not on the feature-scan exception allowlist` });
      }
    }
  }

  const seen = new Set<string>();
  for (const entry of allowlist) {
    const bad = (message: string): void => {
      violations.push({ code: "A4", file: entry.file, label: entry.label, message });
    };
    if (entry.file.trim() === "" || entry.label.trim() === "") bad("exception allowlist entry needs a file and an exact label");
    else if (OWNER.has(entry.file)) bad("exception allowlist entry names an owner file, which already owns scan()");
    if (entry.reason.trim() === "") bad("exception allowlist entry needs a non-empty reason");
    if (!Number.isInteger(entry.count) || entry.count < 1) bad("exception allowlist count must be a positive integer");
    const key = keyOf(entry.file, entry.label);
    if (seen.has(key)) {
      bad("duplicate exception allowlist entry");
      continue;
    }
    seen.add(key);
    const actual = counts.get(key) ?? 0;
    if (actual === 0) {
      violations.push({ code: "A3", file: entry.file, label: entry.label, message: "exception allowlist entry has no matching scan() call site" });
    } else if (actual !== entry.count) {
      violations.push({ code: "A2", file: entry.file, label: entry.label, message: `exception allowlist expects ${entry.count} scan() call site(s), found ${actual}` });
    }
  }
  return violations;
}
