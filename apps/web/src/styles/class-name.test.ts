import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// #194 (LLD 7 section 9.1): Tailwind's source scanner does not pick up a class candidate that runs straight into a
// template literal's `${`, so a class name written `bg-felt${paused ? ...}` never gets a CSS rule. A static source guard
// over every non-test `.tsx` file under `apps/web/src/`: class-bearing template literals (direct `className` templates
// and const templates used as `className`) may not end a static class token directly against `${`. Planted joined-class
// controls prove the guard can fail; leading-space interpolations, URL/key templates, dynamic prefixes and comments pass.
const SRC = new URL("..", import.meta.url).pathname;

function sources(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path, rel);
    return entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx") ? [rel] : [];
  });
}

/** Blank JS/TS comments with spaces (newlines kept) so a comment cannot trip the guard; strings and templates stay raw. */
export function stripComments(text: string): string {
  const out: string[] = [];
  let i = 0;
  const templateBody = (): void => {
    while (i < text.length) {
      const ch = text[i]!;
      if (ch === "\\") {
        out.push(ch);
        i++;
        if (i < text.length) { out.push(text[i]!); i++; }
        continue;
      }
      if (ch === "`") { out.push(ch); i++; return; }
      if (ch === "$" && text[i + 1] === "{") {
        out.push("$", "{");
        i += 2;
        code(true);
        continue;
      }
      out.push(ch);
      i++;
    }
  };
  const code = (stopOnBrace: boolean): void => {
    let depth = 0;
    while (i < text.length) {
      const ch = text[i]!;
      const next = text[i + 1];
      if (ch === "/" && next === "/") {
        while (i < text.length && text[i] !== "\n") { out.push(" "); i++; }
        continue;
      }
      if (ch === "/" && next === "*") {
        out.push(" ", " ");
        i += 2;
        while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
          out.push(text[i] === "\n" ? "\n" : " ");
          i++;
        }
        if (i < text.length) { out.push(" ", " "); i += 2; }
        continue;
      }
      if (ch === '"' || ch === "'") {
        out.push(ch);
        i++;
        while (i < text.length) {
          const c = text[i]!;
          out.push(c);
          i++;
          if (c === "\\") {
            if (i < text.length) { out.push(text[i]!); i++; }
            continue;
          }
          if (c === ch) break;
        }
        continue;
      }
      if (ch === "`") {
        out.push(ch);
        i++;
        templateBody();
        continue;
      }
      if (ch === "{") { depth++; out.push(ch); i++; continue; }
      if (ch === "}") {
        if (depth === 0 && stopOnBrace) { out.push(ch); i++; return; }
        if (depth > 0) depth--;
        out.push(ch);
        i++;
        continue;
      }
      out.push(ch);
      i++;
    }
  };
  code(false);
  return out.join("");
}

type ParsedTemplate = { end: number; chunks: string[]; nested: ParsedTemplate[] };

/** Parse a `${ ... }` expression starting just after `${`; returns the index past its closing `}` and any templates inside. */
function parseExpression(text: string, start: number): { end: number; templates: ParsedTemplate[] } {
  let i = start;
  let depth = 1;
  const templates: ParsedTemplate[] = [];
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'") {
      i++;
      while (i < text.length) {
        const c = text[i]!;
        i++;
        if (c === "\\") { if (i < text.length) i++; continue; }
        if (c === ch) break;
      }
      continue;
    }
    if (ch === "`") {
      const parsed = parseTemplate(text, i);
      templates.push(parsed);
      i = parsed.end;
      continue;
    }
    if (ch === "{") { depth++; i++; continue; }
    if (ch === "}") {
      depth--;
      i++;
      if (depth === 0) return { end: i, templates };
      continue;
    }
    i++;
  }
  return { end: i, templates };
}

/** Parse a template literal at `start` (the backtick); returns its chunks, nested templates and the index past the closing backtick. */
function parseTemplate(text: string, start: number): ParsedTemplate {
  let i = start + 1;
  let chunk = "";
  const chunks: string[] = [];
  const nested: ParsedTemplate[] = [];
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\") {
      chunk += ch + (text[i + 1] ?? "");
      i += 2;
      continue;
    }
    if (ch === "`") {
      chunks.push(chunk);
      return { end: i + 1, chunks, nested };
    }
    if (ch === "$" && text[i + 1] === "{") {
      chunks.push(chunk);
      chunk = "";
      const expr = parseExpression(text, i + 2);
      nested.push(...expr.templates);
      i = expr.end;
      continue;
    }
    chunk += ch;
    i++;
  }
  chunks.push(chunk);
  return { end: i, chunks, nested };
}

/** A template and every template nested inside its interpolations. */
function flatten(parsed: ParsedTemplate): ParsedTemplate[] {
  return [parsed, ...parsed.nested.flatMap(flatten)];
}

/** Replace string and template literals in an expression with spaces, leaving identifiers and punctuation. */
function blankLiterals(expr: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out.push(" ");
      i++;
      while (i < expr.length) {
        const c = expr[i]!;
        i++;
        if (c === "\\") { if (i < expr.length) i++; out.push(" "); continue; }
        out.push(" ");
        if (c === quote) break;
      }
      continue;
    }
    if (ch === "`") {
      const parsed = parseTemplate(expr, i);
      for (let j = i; j < parsed.end; j++) out.push(expr[j] === "\n" ? "\n" : " ");
      i = parsed.end;
      continue;
    }
    out.push(ch);
    i++;
  }
  return out.join("");
}

/** Joined class tokens in class-bearing template literals, as `file: token${` strings (empty means clean). */
export function violations(text: string, file: string): string[] {
  if (typeof file !== "string" || file === "") throw new Error("violations requires an explicit file name");
  const clean = stripComments(text);
  const constTemplates = new Map<string, ParsedTemplate[]>();
  for (const m of clean.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*`/g)) {
    const name = m[1]!;
    const start = m.index! + m[0].length - 1;
    const parsed = parseTemplate(clean, start);
    const list = constTemplates.get(name) ?? [];
    list.push(...flatten(parsed));
    constTemplates.set(name, list);
  }

  const templates: ParsedTemplate[] = [];
  for (const m of clean.matchAll(/\bclassName\s*=\s*\{/g)) {
    let i = m.index! + m[0].length;
    let depth = 1;
    const exprStart = i;
    while (i < clean.length && depth > 0) {
      const ch = clean[i]!;
      if (ch === '"' || ch === "'") {
        const quote = ch;
        i++;
        while (i < clean.length) {
          const c = clean[i]!;
          i++;
          if (c === "\\") { if (i < clean.length) i++; continue; }
          if (c === quote) break;
        }
        continue;
      }
      if (ch === "`") {
        const parsed = parseTemplate(clean, i);
        templates.push(...flatten(parsed));
        i = parsed.end;
        continue;
      }
      if (ch === "{") { depth++; i++; continue; }
      if (ch === "}") {
        depth--;
        if (depth === 0) break;
        i++;
        continue;
      }
      i++;
    }
    const expr = clean.slice(exprStart, i);
    for (const id of blankLiterals(expr).matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)/g)) {
      const parsed = constTemplates.get(id[1]!);
      if (parsed !== undefined) templates.push(...parsed);
    }
  }

  const found = new Set<string>();
  for (const template of templates) {
    for (let idx = 0; idx < template.chunks.length - 1; idx++) {
      const chunk = template.chunks[idx]!;
      const token = /([^\s]+)$/.exec(chunk)?.[1];
      if (token === undefined || !/[A-Za-z0-9]/.test(token) || token.endsWith("-")) continue;
      found.add(`${file}: ${token}\${`);
    }
  }
  return [...found];
}

describe("class-name join guard (#194, LLD 7 section 9.1)", () => {
  test("negative controls: planted joined classes fail; leading space, URL/key templates, dynamic prefixes and comments pass", () => {
    expect(violations('<div className={`x bg-felt${p ? " opacity-50" : ""}`} />', "planted.tsx")).toEqual(["planted.tsx: bg-felt${"]);
    expect(violations('const classes = `avatar-tile p-0.5${loop}${shot ? " avatar-shot" : ""}`;\nconst el = <span className={classes} />;', "Plant.tsx")).toEqual(["Plant.tsx: p-0.5${"]);
    // A class template nested inside a className interpolation is still class-bearing (inline and via a classes const).
    expect(violations('<div className={`x ${ok ? `bg-felt${p ? " opacity-50" : ""}` : ""}`} />', "nested.tsx")).toEqual(["nested.tsx: bg-felt${"]);
    expect(violations('const classes = `x ${ok ? `ring-fg${dim ? " opacity-50" : ""}` : ""}`;\nconst el = <span className={classes} />;', "Nested.tsx")).toEqual(["Nested.tsx: ring-fg${"]);
    // A leading space before every interpolation, and an interpolation first, are fine.
    expect(violations('<div className={`x bg-felt ${p ? "opacity-50" : ""}`} />', "ok.tsx")).toEqual([]);
    expect(violations('<div className={`${gone ? "opacity-60 grayscale" : ""}${dim ? " opacity-50" : ""}`} />', "ok.tsx")).toEqual([]);
    // Templates outside className are not class-bearing: URLs and keys.
    expect(violations('<Link href={`/g/${id}`} /><rect key={`v${i}`} />', "ok.tsx")).toEqual([]);
    // A dynamic class prefix ends in `-` and is not a complete utility joined to the interpolation.
    expect(violations('const loop = ` avatar-bored-${bored}`;\nconst el = <span className={`x ${loop}`} />;', "ok.tsx")).toEqual([]);
    expect(violations('<span className={`avatar-bored-${bored}`} />', "ok.tsx")).toEqual([]);
    // Comments never trip the guard.
    expect(violations('// className={`x bg-felt${p ? " opacity-50" : ""}`}\n/* <div className={`y ring-fg${dim ? " opacity-50" : ""}`} /> */', "ok.tsx")).toEqual([]);
  });

  test("the guard has sources to read, including the three table files", () => {
    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(0);
    expect(files).toEqual(expect.arrayContaining(["table/TableScene.tsx", "table/Seat.tsx", "table/Avatar.tsx"]));
  });

  test("no class name in a class-bearing template runs into an interpolation", () => {
    const found = sources(SRC).sort().flatMap((file) => violations(readFileSync(join(SRC, file), "utf8"), file));
    expect(found).toEqual([]);
  });
});
