import * as ts from "typescript";
import { posix } from "node:path";

// Policy checker for e2e setup ownership (docs/testing.md 4.10/4.12 TT7, TT8, B1, LLD 7 section 11.2): only the named
// flow-owner specs drive UI join or UI writing/typing/Finish. `e2e/support/game.ts` holds the UI helpers and is skipped as
// the one helper implementation; every other e2e source, `e2e/support/seed.ts` and `e2e/support/fold.ts` included, may
// not call those helpers or interact with join/write screen controls. Static bindings are resolved from relative import
// specifiers against the source path, then tracked through local aliases, namespace destructuring, element access and
// literal dynamic imports. Bounded static policy: wrapper functions around the helpers, computed property keys, constants
// passed as locator selectors, re-exports through another module and non-literal dynamic imports are left to source review.

export type SeedingSource = { path: string; text: string };
export type SeedingViolationCode = "S1" | "S2" | "S3" | "S4";
export type SeedingViolation = { code: SeedingViolationCode; file: string; line?: number; helper?: string; control?: string; message: string };

/** The only spec that owns the UI join flow. */
export const UI_JOIN_FILES: readonly string[] = ["e2e/join.spec.ts"];
/** The only specs that own UI writing/typing/Finish. */
export const UI_WRITING_FILES: readonly string[] = ["e2e/draft.spec.ts", "e2e/offline.spec.ts", "e2e/keyboard.spec.ts"];

const GAME_HELPER = "e2e/support/game";
// The one implementation module of the UI helpers; its call sites are what the allowlists govern.
const HELPER_IMPLEMENTATION = "e2e/support/game.ts";
const JOIN_HELPERS = new Set(["joinByCode", "joinByLink"]);
const WRITE_HELPERS = new Set(["writeCards"]);
const ALL_HELPERS = new Set([...JOIN_HELPERS, ...WRITE_HELPERS]);
const INTERACTION_METHODS = new Set(["click", "dblclick", "tap", "fill", "type", "press", "check", "uncheck", "selectOption", "clear"]);
const JOIN_CONTROLS = ["Join game", "Join as", "Your name", 'data-screen="invite"', "data-screen='invite'"];
const WRITING_CONTROLS = ["Add a card", "Finish writing", "Red card", 'data-screen="write"', "data-screen='write'"];

type Bindings = { names: Map<string, Set<string>>; namespaces: Set<string> };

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

/** Resolve a relative module specifier against the source path and match the UI helper module. */
function resolvesToGameHelper(sourcePath: string, specifier: string): boolean {
  if (!specifier.startsWith(".")) return false;
  const resolved = posix.normalize(posix.join(posix.dirname(sourcePath), specifier));
  return resolved.replace(/\.(?:[cm]?[jt]sx?)$/, "") === GAME_HELPER;
}

/** A static `import(...)` call whose specifier resolves to the UI helper module. */
function dynamicImportOfGameHelper(expr: ts.Expression, sourcePath: string): boolean {
  const node = unwrapAwait(expr);
  if (!ts.isCallExpression(node) || node.expression.kind !== ts.SyntaxKind.ImportKeyword) return false;
  const arg = node.arguments[0];
  if (arg === undefined || node.arguments.length !== 1) return false;
  if (!ts.isStringLiteral(arg) && !ts.isNoSubstitutionTemplateLiteral(arg)) return false;
  return resolvesToGameHelper(sourcePath, arg.text);
}

function memberName(node: ts.Expression): string | null {
  const n = unwrap(node);
  if (ts.isPropertyAccessExpression(n)) return n.name.text;
  if (ts.isElementAccessExpression(n)) {
    const arg = n.argumentExpression;
    if (arg !== undefined && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) return arg.text;
  }
  return null;
}

function memberObject(node: ts.Expression): ts.Expression | null {
  const n = unwrap(node);
  if (ts.isPropertyAccessExpression(n)) return n.expression;
  if (ts.isElementAccessExpression(n)) return n.expression;
  return null;
}

function helperNamesOfModuleMember(expr: ts.Expression, bindings: Bindings, sourcePath: string): Set<string> {
  const n = unwrap(expr);
  const name = memberName(n);
  if (name === null || !ALL_HELPERS.has(name)) return new Set();
  const object = memberObject(n);
  if (object === null) return new Set();
  const obj = unwrapAwait(object);
  if ((ts.isIdentifier(obj) && bindings.namespaces.has(obj.text)) || dynamicImportOfGameHelper(obj, sourcePath)) return new Set([name]);
  return new Set();
}

function helperValueSet(expr: ts.Expression, bindings: Bindings, sourcePath: string): Set<string> {
  const n = unwrapAwait(expr);
  if (ts.isIdentifier(n)) return new Set(bindings.names.get(n.text) ?? []);
  return helperNamesOfModuleMember(n, bindings, sourcePath);
}

function isModuleObject(expr: ts.Expression, bindings: Bindings, sourcePath: string): boolean {
  const n = unwrapAwait(expr);
  if (ts.isIdentifier(n)) return bindings.namespaces.has(n.text);
  return dynamicImportOfGameHelper(n, sourcePath);
}

/** Local identifiers bound to the UI helper functions, module namespaces, and local aliases of either. */
function helperBindings(sf: ts.SourceFile, sourcePath: string): Bindings {
  const bindings: Bindings = { names: new Map(), namespaces: new Set() };
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (!resolvesToGameHelper(sourcePath, stmt.moduleSpecifier.text)) continue;
    const named = stmt.importClause?.namedBindings;
    if (named === undefined) continue;
    if (ts.isNamespaceImport(named)) {
      bindings.namespaces.add(named.name.text);
    } else {
      for (const el of named.elements) {
        const imported = el.propertyName?.text ?? el.name.text;
        if (ALL_HELPERS.has(imported)) bindings.names.set(el.name.text, new Set([imported]));
      }
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    const addName = (name: string, helpers: Set<string>): void => {
      const prior = bindings.names.get(name) ?? new Set<string>();
      const before = prior.size;
      for (const helper of helpers) prior.add(helper);
      if (prior.size !== before) {
        bindings.names.set(name, prior);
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
          const helpers = helperValueSet(init, bindings, sourcePath);
          if (helpers.size > 0) addName(node.name.text, helpers);
          else if (isModuleObject(init, bindings, sourcePath)) addNamespace(node.name.text);
        } else if (ts.isObjectBindingPattern(node.name) && isModuleObject(init, bindings, sourcePath)) {
          for (const el of node.name.elements) {
            if (el.dotDotDotToken !== undefined || !ts.isIdentifier(el.name)) continue;
            const prop = el.propertyName;
            const imported = prop === undefined ? el.name.text : ts.isIdentifier(prop) || ts.isStringLiteral(prop) ? prop.text : null;
            if (imported !== null && ALL_HELPERS.has(imported)) addName(el.name.text, new Set([imported]));
          }
        }
      } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const left = unwrap(node.left);
        if (ts.isIdentifier(left)) {
          const helpers = helperValueSet(node.right, bindings, sourcePath);
          if (helpers.size > 0) addName(left.text, helpers);
          else if (isModuleObject(node.right, bindings, sourcePath)) addNamespace(left.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return bindings;
}

function calledHelpers(call: ts.CallExpression, bindings: Bindings, sourcePath: string): Set<string> {
  const callee = unwrap(call.expression);
  if (ts.isIdentifier(callee)) return new Set(bindings.names.get(callee.text) ?? []);
  return helperNamesOfModuleMember(callee, bindings, sourcePath);
}

/** Collect literal text inside a locator chain, including simple local const string constants. */
function chainLiterals(expr: ts.Expression, constStrings: Map<string, string>): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) out.push(node.text);
    else if (ts.isTemplateExpression(node)) {
      out.push(node.head.text);
      for (const span of node.templateSpans) {
        visit(span.expression);
        out.push(span.literal.text);
      }
      return;
    } else if (ts.isRegularExpressionLiteral(node)) out.push(node.text);
    else if (ts.isIdentifier(node)) {
      const value = constStrings.get(node.text);
      if (value !== undefined) out.push(value);
    }
    ts.forEachChild(node, visit);
  };
  visit(expr);
  return out;
}

function constStringValues(sf: ts.SourceFile): Map<string, string> {
  const map = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      const init = unwrap(node.initializer);
      if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) map.set(node.name.text, init.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return map;
}

function interactionMethod(call: ts.CallExpression): string | null {
  const callee = unwrap(call.expression);
  if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return null;
  const name = memberName(callee);
  return name !== null && INTERACTION_METHODS.has(name) ? name : null;
}

/** Return every violation of the e2e UI-flow ownership policy for `sources`. */
export function checkE2eSeeding(sources: readonly SeedingSource[]): SeedingViolation[] {
  const violations: SeedingViolation[] = [];
  const joinOwners = new Set(UI_JOIN_FILES);
  const writingOwners = new Set(UI_WRITING_FILES);
  for (const source of sources) {
    if (source.path === HELPER_IMPLEMENTATION) continue;
    const sf = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const bindings = helperBindings(sf, source.path);
    const constStrings = constStringValues(sf);
    const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const helpers = calledHelpers(node, bindings, source.path);
        for (const helper of helpers) {
          if (JOIN_HELPERS.has(helper) && !joinOwners.has(source.path)) {
            violations.push({
              code: "S1",
              file: source.path,
              line: lineOf(node),
              helper,
              message: `UI join helper ${helper}() is called outside the owner ${UI_JOIN_FILES.join(", ")}`,
            });
          }
          if (WRITE_HELPERS.has(helper) && !writingOwners.has(source.path)) {
            violations.push({
              code: "S2",
              file: source.path,
              line: lineOf(node),
              helper,
              message: `UI writing helper ${helper}() is called outside the owners ${UI_WRITING_FILES.join(", ")}`,
            });
          }
        }
        const method = interactionMethod(node);
        if (method !== null) {
          const callee = unwrap(node.expression) as ts.PropertyAccessExpression | ts.ElementAccessExpression;
          const literals = chainLiterals(callee.expression, constStrings);
          const joined = literals.join("\n");
          const joinControl = JOIN_CONTROLS.find((token) => joined.includes(token));
          if (joinControl !== undefined && !joinOwners.has(source.path)) {
            violations.push({
              code: "S3",
              file: source.path,
              line: lineOf(node),
              control: joinControl,
              message: `UI join control (${JSON.stringify(joinControl)}) is driven with .${method}() outside the owner ${UI_JOIN_FILES.join(", ")}`,
            });
          }
          const writeControl = WRITING_CONTROLS.find((token) => joined.includes(token));
          if (writeControl !== undefined && !writingOwners.has(source.path)) {
            violations.push({
              code: "S4",
              file: source.path,
              line: lineOf(node),
              control: writeControl,
              message: `UI writing control (${JSON.stringify(writeControl)}) is driven with .${method}() outside the owners ${UI_WRITING_FILES.join(", ")}`,
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return violations;
}
