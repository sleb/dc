import * as ts from "typescript";

// Policy checker for the Playwright specs (LLD 7 section 11.2, TT6): every `e2e/**/*.spec.ts` test declares one project with
// `onlyInProject(testInfo, project, why)` (non-empty why) or runs in both with `bothProjects(testInfo, reason)` (non-empty
// reason); a file-scope `test.beforeEach` guard counts for the whole file; a test that sizes by `testInfo.project.name`
// must be `bothProjects`; and the both-project set matches the exact allowlist passed in by the policy test.

export type SpecSource = { path: string; text: string };
export type AllowlistEntry = { file: string; title: string };
export type ViolationCode = "P1" | "P2" | "P3";
export type Violation = { code: ViolationCode; file: string; title?: string; message: string };

type Scalar = string | number | boolean;
type Env = Map<string, Scalar>;
type DeclKind = "onlyInProject" | "bothProjects";
type ParsedDecl = { kind: DeclKind; project?: "desktop" | "pixel"; why?: string; error?: string };
type TestRecord = { file: string; title: string; hooks: ParsedDecl[]; decls: ParsedDecl[]; usesProjectName: boolean };

const PROJECTS = new Set(["desktop", "pixel"]);
// Top-level Playwright calls that are not test declarations or describe blocks.
const KNOWN_CONFIG = new Set(["test.slow", "test.use", "test.beforeEach", "test.afterEach", "test.beforeAll", "test.afterAll", "test.describe.configure"]);

const unwrap = (node: ts.Expression): ts.Expression => {
  let cur = node;
  while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isTypeAssertionExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur)) cur = cur.expression;
  return cur;
};

function calleePath(expr: ts.Expression): string | null {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) {
    const left = calleePath(expr.expression);
    return left === null ? null : `${left}.${expr.name.text}`;
  }
  return null;
}

function resolveValue(expr: ts.Expression, env: Env): Scalar | null {
  const node = unwrap(expr);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isIdentifier(node)) return env.get(node.text) ?? null;
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text;
    for (const span of node.templateSpans) {
      const value = resolveValue(span.expression, env);
      if (value === null) return null;
      out += String(value) + span.literal.text;
    }
    return out;
  }
  return null;
}

function resolveText(expr: ts.Expression, env: Env): string | null {
  const value = resolveValue(expr, env);
  return value === null ? null : String(value);
}

function parseDecl(call: ts.CallExpression, kind: DeclKind, env: Env): ParsedDecl {
  const args = call.arguments;
  const first = args[0];
  if (first === undefined || unwrap(first).kind !== ts.SyntaxKind.Identifier || (unwrap(first) as ts.Identifier).text !== "testInfo")
    return { kind, error: `${kind} must take testInfo as its first argument` };
  if (kind === "onlyInProject") {
    if (args.length !== 3) return { kind, error: "onlyInProject(testInfo, project, why) takes three arguments" };
    const project = resolveText(args[1]!, env);
    if (project === null || !PROJECTS.has(project)) return { kind, error: `onlyInProject project must be "desktop" or "pixel", got ${args[1]!.getText()}` };
    const why = resolveText(args[2]!, env);
    if (why === null || why.trim() === "") return { kind, error: "onlyInProject requires a non-empty static reason" };
    return { kind, project: project as "desktop" | "pixel", why };
  }
  if (args.length !== 2) return { kind, error: "bothProjects(testInfo, why) takes two arguments" };
  const why = resolveText(args[1]!, env);
  if (why === null || why.trim() === "") return { kind, error: "bothProjects requires a non-empty static reason" };
  return { kind, why };
}

function collectDecls(node: ts.Node, env: Env): ParsedDecl[] {
  const out: ParsedDecl[] = [];
  const visit = (cur: ts.Node): void => {
    if (ts.isCallExpression(cur)) {
      const path = calleePath(cur.expression);
      if (path === "onlyInProject" || path === "bothProjects") out.push(parseDecl(cur, path, env));
    }
    ts.forEachChild(cur, visit);
  };
  visit(node);
  return out;
}

function usesProjectName(node: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(node) && node.name.text === "name") {
    const project = unwrap(node.expression);
    if (ts.isPropertyAccessExpression(project) && project.name.text === "project") {
      const info = unwrap(project.expression);
      if (ts.isIdentifier(info) && info.text === "testInfo") return true;
    }
  }
  if (ts.isElementAccessExpression(node)) {
    const arg = node.argumentExpression;
    if (arg !== undefined && ts.isStringLiteralLike(arg) && arg.text === "name") {
      const project = unwrap(node.expression);
      if (ts.isElementAccessExpression(project) && ts.isStringLiteralLike(project.argumentExpression) && project.argumentExpression.text === "project") {
        const info = unwrap(project.expression);
        if (ts.isIdentifier(info) && info.text === "testInfo") return true;
      }
    }
  }
  let found = false;
  ts.forEachChild(node, (child) => {
    if (!found && usesProjectName(child)) found = true;
  });
  return found;
}

const isDescribePath = (path: string): boolean =>
  path === "describe" || /^describe\.(?:serial|parallel)$/.test(path) || /^test\.describe(?:\.(?:serial|parallel))?$/.test(path);
const isTestPath = (path: string): boolean => path === "test" || /^test\.(?:only|skip|fixme)$/.test(path);

/** Parse one spec file and return its tests (with simple `for (const x of [..])` loops expanded) and parse-level violations. */
function parseSpec(source: SpecSource): { tests: TestRecord[]; parseViolations: Violation[] } {
  const sf = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const tests: TestRecord[] = [];
  const parseViolations: Violation[] = [];

  const callbackOf = (call: ts.CallExpression): ts.ArrowFunction | ts.FunctionExpression | undefined =>
    call.arguments.find((a): a is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(a) || ts.isFunctionExpression(a));

  const recordTest = (call: ts.CallExpression, env: Env, hooks: ParsedDecl[]): void => {
    const titleExpr = call.arguments[0];
    const title = titleExpr === undefined ? "(missing title)" : resolveText(titleExpr, env) ?? titleExpr.getText(sf);
    const callback = callbackOf(call);
    const decls = callback === undefined ? [] : collectDecls(callback, env);
    const sizesByProject = callback !== undefined && usesProjectName(callback);
    tests.push({ file: source.path, title, hooks: [...hooks], decls, usesProjectName: sizesByProject });
  };

  /** Direct `test.beforeEach` calls declared in this statement list (nested blocks and describes are separate scopes). */
  const hooksOf = (statements: readonly ts.Statement[], env: Env): ParsedDecl[] => {
    const out: ParsedDecl[] = [];
    for (const stmt of statements) {
      if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) continue;
      const call = stmt.expression;
      if (calleePath(call.expression) !== "test.beforeEach") continue;
      const callback = call.arguments[0];
      if (callback !== undefined) out.push(...collectDecls(callback, env));
    }
    return out;
  };

  const visitStatements = (statements: readonly ts.Statement[], env: Env, hooks: ParsedDecl[]): void => {
    const scopedHooks = [...hooks, ...hooksOf(statements, env)];
    for (const stmt of statements) visitStatement(stmt, env, scopedHooks);
  };

  const visitStatement = (stmt: ts.Statement, env: Env, hooks: ParsedDecl[]): void => {
    if (ts.isForOfStatement(stmt)) {
      const init = stmt.initializer;
      if (ts.isVariableDeclarationList(init) && init.declarations.length === 1) {
        const decl = init.declarations[0]!;
        const name = ts.isIdentifier(decl.name) ? decl.name.text : null;
        const iterable = unwrap(stmt.expression);
        if (name !== null && ts.isArrayLiteralExpression(iterable)) {
          const values = iterable.elements.map((el) => resolveValue(el, env));
          if (values.every((v): v is Scalar => v !== null)) {
            for (const value of values) {
              const next = new Map(env);
              next.set(name, value);
              visitStatement(stmt.statement, next, hooks);
            }
            return;
          }
        }
      }
      visitStatement(stmt.statement, env, hooks);
      return;
    }
    if (ts.isBlock(stmt)) {
      visitStatements(stmt.statements, env, hooks);
      return;
    }
    if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) return;
    const call = stmt.expression;
    const path = calleePath(call.expression);
    if (path === null) return;
    if (isTestPath(path)) {
      recordTest(call, env, hooks);
      return;
    }
    if (isDescribePath(path)) {
      const callback = callbackOf(call);
      if (callback !== undefined && ts.isBlock(callback.body)) visitStatements(callback.body.statements, env, hooks);
      return;
    }
    if (KNOWN_CONFIG.has(path)) return;
    if (path.startsWith("test.")) {
      const titleExpr = call.arguments[0];
      const title = titleExpr === undefined ? undefined : resolveText(titleExpr, env) ?? titleExpr.getText(sf);
      parseViolations.push({ code: "P1", file: source.path, ...(title === undefined ? {} : { title }), message: `unrecognised test.* wrapper "${path}"` });
    }
  };

  visitStatements(sf.statements, new Map(), []);
  return { tests, parseViolations };
}

/** Return every violation of the one-project / kept-both policy, in source order plus unmatched allowlist entries last. */
export function checkE2eProjects(sources: readonly SpecSource[], allowlist: readonly AllowlistEntry[]): Violation[] {
  const violations: Violation[] = [];
  const allowed = new Set(allowlist.map((e) => `${e.file} :: ${e.title}`));
  const matched = new Set<string>();
  for (const source of sources) {
    const { tests, parseViolations } = parseSpec(source);
    violations.push(...parseViolations);
    if (tests.length === 0) violations.push({ code: "P1", file: source.path, message: "spec yielded no tests" });
    for (const t of tests) {
      const where = { code: "P1" as const, file: t.file, title: t.title };
      const effective = [...t.hooks, ...t.decls];
      if (effective.length === 0) {
        violations.push({ ...where, message: "test has no onlyInProject or bothProjects declaration" });
      } else if (effective.length > 1) {
        violations.push({ ...where, message: `test has ${effective.length} project declarations; declare exactly one` });
      }
      for (const d of effective) {
        if (d.error !== undefined) violations.push({ ...where, message: d.error });
      }
      const single = effective.length === 1 ? effective[0]! : null;
      if (t.usesProjectName && single?.kind !== "bothProjects") {
        violations.push({ code: "P2", file: t.file, title: t.title, message: "test sizes by testInfo.project.name and must use bothProjects" });
      }
      if (single?.kind === "bothProjects" && single.error === undefined) {
        const key = `${t.file} :: ${t.title}`;
        if (!allowed.has(key)) {
          violations.push({ code: "P3", file: t.file, title: t.title, message: "bothProjects test is not on the kept-both allowlist" });
        } else {
          matched.add(key);
        }
      }
    }
  }
  for (const entry of allowlist) {
    const key = `${entry.file} :: ${entry.title}`;
    if (!matched.has(key)) {
      violations.push({ code: "P3", file: entry.file, title: entry.title, message: "allowlist entry has no matching bothProjects test" });
    }
  }
  return violations;
}
