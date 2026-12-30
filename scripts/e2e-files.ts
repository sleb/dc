import { readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Shared recursive discovery of files under `e2e/` for the static e2e policies and shard planner (TT6, TT7, AX1,
 * TT11, B1). Follows symlinked files and symlinked directories (a Dirent does not report their target type), skips
 * `node_modules`, and guards against symlink cycles by real path. Paths are sorted with forward slashes.
 */
export function discoverE2eFiles(
  root = join(import.meta.dir, ".."),
  accept: (name: string) => boolean = (name) => name.endsWith(".ts"),
): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string, ancestors: ReadonlySet<string>): void => {
    const real = realpathSync(dir);
    if (ancestors.has(real)) return;
    const next = new Set(ancestors);
    next.add(real);
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === "node_modules") continue;
      const full = join(dir, entry.name);
      const relative = `${prefix}/${entry.name}`;
      let isDirectory = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const target = statSync(full);
          isDirectory = target.isDirectory();
          isFile = target.isFile();
        } catch {
          // A broken symlink named like a file the policy discovers still names a path that must be accounted for.
          isFile = accept(entry.name);
        }
      }
      if (isDirectory) walk(full, relative, next);
      else if (isFile && accept(entry.name)) out.push(relative);
    }
  };
  walk(join(root, "e2e"), "e2e", new Set());
  return out.sort();
}

/** Every `e2e/**\/*.spec.ts` under the repo root (recursive and symlink-aware), sorted with forward slashes. */
export function discoverE2eSpecs(root = join(import.meta.dir, "..")): string[] {
  return discoverE2eFiles(root, (name) => name.endsWith(".spec.ts"));
}
