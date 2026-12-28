import * as ts from "typescript";
import { posix } from "node:path";

// Policy checker for accessibility scan ownership (LLD 7 section 11.3, TT9, B1): only the one axe helper
// (`e2e/support/a11y.ts`), the two walk specs (`e2e/a11y.spec.ts` and `e2e/table-a11y.spec.ts`) and the exact
// feature-scan exception allowlist call `scan()`. Each exception names the spec file, the exact label argument source
// text and the exact static call-site count, with a non-empty reason; a stale (unmatched) exception fails too.
// Static bindings are resolved from relative import specifiers against the source path (including `./a11y` inside
// `e2e/support/`), then tracked through local aliases, namespace destructuring and property/element access.

export type A11ySource = { path: string; text: string };
export type FeatureScanException = { file: string; label: string; count: number; reason: string };
export type A11yViolationCode = "A1" | "A2" | "A3" | "A4";
export type A11yViolation = { code: A11yViolationCode; file: string; label?: string; message: string };

/** The only files that own the axe helper and the two screen walks. */
export const A11Y_OWNER_FILES: readonly string[] = ["e2e/support/a11y.ts", "e2e/a11y.spec.ts", "e2e/table-a11y.spec.ts"];
const OWNER = new Set(A11Y_OWNER_FILES);
const A11Y_HELPER = "e2e/support/a11y";

type ScanCall = { label: string };
type Bindings = { names: Set<string>; namespaces: Set<string> };

function unwrap(node: ts.Expression): ts.Expression {
  let cur = node;
  while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isTypeAssertionExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur)) cur = cur.expression;
  return cur;
}

function unwrapAwait(node: ts.Expression): ts.Expression {
  let cur = unwrap(node);
  while (ts.isAwaitExpression(cur)) cur = unwrap(cur.expression);
  return cur;
}

/** Resolve a relative module specifier against the source path and match the one axe helper. */
function resolvesToA11yHelper(sourcePath: string, specifier: string): boolean {
  if (!specifier.startsWith(".")) return false;
  const resolved = posix.normalize(posix.join(posix.dirname(sourcePath), specifier));
  return resolved.replace(/\.(?:[cm]?[jt]sx?)$/, "") === A11Y_HELPER;
}

/** A static `import(...)` call whose specifier resolves to the axe helper; returns a module marker or null. */
function dynamicImportOfHelper(expr: ts.Expression, sourcePath: string): string | null {
  const node = unwrapAwait(expr);
  if (!ts.isCallExpression(node) || node.expression.kind !== ts.SyntaxKind.ImportKeyword) return null;
  const arg = node.arguments[0];
  if (arg === undefined || node.arguments.length !== 1) return null;
  if (!ts.isStringLiteral(arg) && !ts.isNoSubstitutionTemplateLiteral(arg)) return null;
  return resolvesToA11yHelper(sourcePath, arg.text) ? "a11y" : null;
}

/** True when a member expression is named `scan` via `.scan` or `["scan"]` / ``[`scan`]``. */
function isScanMember(node: ts.Expression): boolean {
  const n = unwrap(node);
  if (ts.isPropertyAccessExpression(n)) return n.name.text === "scan";
  if (ts.isElementAccessExpression(n)) {
    const arg = n.argumentExpression;
    if (arg === undefined) return false;
    return (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) && arg.text === "scan";
  }
  return false;
}

function memberObject(node: ts.Expression): ts.Expression | null {
  const n = unwrap(node);
  if (ts.isPropertyAccessExpression(n)) return n.expression;
  if (ts.isElementAccessExpression(n)) return n.expression;
  return null;
}

function isModuleObject(expr: ts.Expression, bindings: Bindings, sourcePath: string): boolean {
  const n = unwrapAwait(expr);
  if (ts.isIdentifier(n)) return bindings.namespaces.has(n.text);
  return dynamicImportOfHelper(n, sourcePath) !== null;
}

function isScanValue(expr: ts.Expression, bindings: Bindings, sourcePath: string): boolean {
  const n = unwrapAwait(expr);
  if (ts.isIdentifier(n)) return bindings.names.has(n.text);
  if (isScanMember(n)) {
    const object = memberObject(n);
    return object !== null && isModuleObject(object, bindings, sourcePath);
  }
  return false;
}

/** Local identifiers bound to the helper's `scan`, module namespaces, and local aliases of either. */
function scanBindings(sf: ts.SourceFile, sourcePath: string): Bindings {
  const bindings: Bindings = { names: new Set<string>(), namespaces: new Set<string>() };
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (!resolvesToA11yHelper(sourcePath, stmt.moduleSpecifier.text)) continue;
    const named = stmt.importClause?.namedBindings;
    if (named === undefined) continue;
    if (ts.isNamespaceImport(named)) {
      bindings.namespaces.add(named.name.text);
    } else {
      for (const el of named.elements) {
        const imported = el.propertyName?.text ?? el.name.text;
        if (imported === "scan") bindings.names.add(el.name.text);
      }
    }
  }

  // Fixed point: local aliases (`const run = scan`, `const run = a11y.scan`, `const run = a11y["scan"]`),
  // namespace destructuring and dynamic imports (`const { scan: run } = await import("./support/a11y")`).
  let changed = true;
  while (changed) {
    changed = false;
    const addName = (name: string): void => {
      if (!bindings.names.has(name)) {
        bindings.names.add(name);
        changed = true;
      }
    };
    const addNamespace = (name: string): void => {
      if (!bindings.namespaces.has(name)) {
        bindings.namespaces.add(name);
        changed = true;
      }
    };
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
        const init = node.initializer;
        if (ts.isIdentifier(node.name)) {
          if (isScanValue(init, bindings, sourcePath)) addName(node.name.text);
          else if (isModuleObject(init, bindings, sourcePath)) addNamespace(node.name.text);
        } else if (ts.isObjectBindingPattern(node.name) && isModuleObject(init, bindings, sourcePath)) {
          for (const el of node.name.elements) {
            if (el.dotDotDotToken !== undefined || !ts.isIdentifier(el.name)) continue;
            const prop = el.propertyName;
            const imported = prop === undefined ? el.name.text : ts.isIdentifier(prop) || ts.isStringLiteral(prop) ? prop.text : null;
            if (imported === "scan") addName(el.name.text);
          }
        }
      } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const left = unwrap(node.left);
        if (ts.isIdentifier(left)) {
          if (isScanValue(node.right, bindings, sourcePath)) addName(left.text);
          else if (isModuleObject(node.right, bindings, sourcePath)) addNamespace(left.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return bindings;
}

function isScanCallee(callee: ts.Expression, bindings: Bindings, sourcePath: string): boolean {
  const node = unwrap(callee);
  if (ts.isIdentifier(node)) return bindings.names.has(node.text);
  if (isScanMember(node)) {
    const object = memberObject(node);
    return object !== null && isModuleObject(object, bindings, sourcePath);
  }
  return false;
}

/** Every `scan(...)` call in one source, in source order, with the exact source text of its label argument. */
function scanCalls(source: A11ySource): ScanCall[] {
  const sf = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const bindings = scanBindings(sf, source.path);
  const calls: ScanCall[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isScanCallee(node.expression, bindings, source.path)) {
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
    const problems: string[] = [];
    if (entry.file.trim() === "" || entry.label.trim() === "") problems.push("exception allowlist entry needs a file and an exact label");
    else if (OWNER.has(entry.file)) problems.push("exception allowlist entry names an owner file, which already owns scan()");
    if (entry.reason.trim() === "") problems.push("exception allowlist entry needs a non-empty reason");
    if (!Number.isInteger(entry.count) || entry.count < 1) problems.push("exception allowlist count must be a positive integer");
    const key = keyOf(entry.file, entry.label);
    if (problems.length === 0 && seen.has(key)) problems.push("duplicate exception allowlist entry");
    if (problems.length > 0) {
      for (const message of problems) violations.push({ code: "A4", file: entry.file, label: entry.label, message });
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
