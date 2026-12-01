import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findSentinels, formatHit, scanFiles } from "./log-sentinels";
import type { Hit } from "./log-sentinels";

// The P19 harness (LLD 0, issue #16): run the integration suite, keep everything it prints (the Functions emulator
// writes its function logs to the same stream), and fail if a sentinel planted by the suite shows up. A failing suite
// keeps its own exit code. `firebase-debug.log` is read too, after being removed first so only this run counts.

export interface HarnessOptions {
  command: string[];
  /** Log files the command may write; removed before the run, scanned after. */
  extraLogs: string[];
  cwd?: string;
  /** Where the command's output is echoed (default stdout). */
  out?: (s: string) => void;
  /** Where findings are reported (default stderr). */
  report?: (s: string) => void;
  /** Values the suite wrote at run time (a derived secret, a custom token), one per line; each is a literal sentinel. */
  literalValuesFile?: string;
}

/** Values of at least 16 chars; shorter ones are too likely to collide with ordinary log text. */
export async function literalsOf(path: string | undefined): Promise<string[]> {
  if (path === undefined) return [];
  const text = await readFile(path, "utf8").catch(() => "");
  return text.split("\n").map((s) => s.trim()).filter((s) => s.length >= 16);
}

export function literalHits(text: string, file: string, literals: string[]): Hit[] {
  const lines = text.split("\n");
  const hits: Hit[] = [];
  for (const value of literals) {
    const index = lines.findIndex((line) => line.includes(value));
    if (index >= 0) hits.push({ file, line: index + 1, kind: "VALUE-SENTINEL" });
  }
  return hits;
}

export async function runHarness(o: HarnessOptions): Promise<{ code: number; hits: Hit[] }> {
  const out = o.out ?? ((s: string) => void process.stdout.write(s));
  const report = o.report ?? ((s: string) => void process.stderr.write(`${s}\n`));
  for (const f of o.extraLogs) await rm(f, { force: true });
  const proc = Bun.spawn(o.command, { ...(o.cwd ? { cwd: o.cwd } : {}), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  // One buffer per stream: interleaved chunks of the two streams must not split a sentinel in a shared buffer.
  const buffers = { stdout: "", stderr: "" };
  const pump = async (stream: ReadableStream<Uint8Array>, name: keyof typeof buffers) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const s = decoder.decode(chunk, { stream: true });
      buffers[name] += s;
      out(s);
    }
  };
  await Promise.all([pump(proc.stdout, "stdout"), pump(proc.stderr, "stderr")]);
  const exit = await proc.exited;
  const literals = await literalsOf(o.literalValuesFile);
  const hits = [
    ...findSentinels(buffers.stdout, "<command stdout>"),
    ...findSentinels(buffers.stderr, "<command stderr>"),
    ...literalHits(buffers.stdout, "<command stdout>", literals),
    ...literalHits(buffers.stderr, "<command stderr>", literals),
    ...(await scanFiles(o.extraLogs)),
  ];
  for (const f of o.extraLogs) {
    const text = await readFile(f, "utf8").catch(() => "");
    hits.push(...literalHits(text, f, literals));
  }
  for (const h of hits) report(formatHit(h));
  const code = exit !== 0 ? exit : hits.length > 0 ? 1 : 0;
  return { code, hits };
}

if (import.meta.main) {
  // The identity suite writes the derived secret and custom token here at run time; they cannot be static patterns.
  const valuesFile = join(tmpdir(), `dc-sentinel-values-${process.pid}.txt`);
  process.env["DC_SENTINEL_VALUES"] = valuesFile;
  let code = 1;
  try {
    const result = await runHarness({ command: ["bun", "run", "test:integration"], extraLogs: ["firebase-debug.log"], literalValuesFile: valuesFile });
    code = result.code;
    console.log(result.hits.length === 0 ? "log-sentinels: ok (integration output and firebase-debug.log hold no sentinel)" : `log-sentinels: FAILED (${result.hits.length} hit(s))`);
  } finally {
    await rm(valuesFile, { force: true });
    delete process.env["DC_SENTINEL_VALUES"];
  }
  process.exit(code);
}
