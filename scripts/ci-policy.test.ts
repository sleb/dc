import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { E2E_BUDGET_SECONDS } from "./e2e-budget";

// Policy test for .github/workflows/ci.yml (LLD 0 section 8, issue #16). The workflow cannot run before it is on a
// branch, so every property the LLD states (P4, P7, P8, P15 to P18 and the job graph) is asserted here over the
// parsed YAML. A mutation of the workflow that breaks one of them must turn exactly that test red.

const ROOT = join(import.meta.dir, "..");
const WORKFLOW_PATH = join(ROOT, ".github/workflows/ci.yml");

type Step = { name?: string; uses?: string; run?: string; if?: string | boolean; env?: Record<string, string>; with?: Record<string, unknown> };
type Job = {
  if?: string | boolean;
  needs?: string | string[];
  environment?: string | { name?: string };
  permissions?: Record<string, string>;
  concurrency?: { group?: string; "cancel-in-progress"?: boolean | string };
  strategy?: { matrix?: Record<string, unknown>; "fail-fast"?: boolean };
  env?: Record<string, string>;
  steps?: Step[];
};
type Workflow = {
  on: { pull_request?: unknown; push?: { branches?: string[]; tags?: string[] }; workflow_dispatch?: { inputs?: Record<string, { required?: boolean; type?: string }> } };
  env?: Record<string, string>;
  concurrency?: { group?: string; "cancel-in-progress"?: boolean | string };
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
};

const raw = (() => {
  try {
    return readFileSync(WORKFLOW_PATH, "utf8");
  } catch {
    throw new Error(`${WORKFLOW_PATH} does not exist (issue #16 creates it)`);
  }
})();
const wf = Bun.YAML.parse(raw) as Workflow;
const jobs = wf.jobs;
const jobNames = Object.keys(jobs);
const job = (name: string): Job => {
  const j = jobs[name];
  if (!j) throw new Error(`job ${name} is missing`);
  return j;
};
const steps = (name: string): Step[] => job(name).steps ?? [];
const needs = (name: string): string[] => {
  const n = job(name).needs;
  return n === undefined ? [] : Array.isArray(n) ? n : [n];
};
const runs = (name: string): string[] => steps(name).flatMap((s) => (s.run ? [s.run] : []));
const envName = (name: string): string | undefined => {
  const e = job(name).environment;
  return typeof e === "string" ? e : e?.name;
};
const text = (name: string): string => JSON.stringify(job(name));
const indexOfRun = (name: string, needle: string): number => runs(name).findIndex((r) => r.includes(needle));
/** Every `firebase ...` deploy-like invocation, one per line of a run script (line continuations joined). */
const firebaseDeploys = (): string[] =>
  jobNames.flatMap((n) => runs(n).flatMap((r) => r.replace(/\\\n/g, " ").split("\n").filter((l) => /firebase\s+(deploy|hosting:channel:deploy)\b/.test(l))));

describe("C1 triggers and ref", () => {
  test("the four triggers", () => {
    expect(wf.on.pull_request).not.toBeUndefined();
    expect(wf.on.push?.branches).toEqual(["main"]);
    expect(wf.on.push?.tags).toEqual(["v*.*.*"]);
    const input = wf.on.workflow_dispatch?.inputs?.["ref"];
    expect(input?.required).toBe(true);
    expect(input?.type).toBe("string");
  });
  test("DEPLOY_REF is the dispatched tag or the event ref, and every checkout uses it", () => {
    const deployRef = wf.env?.["DEPLOY_REF"] ?? "";
    expect(deployRef).toContain("workflow_dispatch");
    expect(deployRef).toContain("inputs.ref");
    expect(deployRef).toContain("github.ref");
    // A branch push builds the pushed commit in every job, not whatever the branch points at when the job starts.
    expect(deployRef).toContain("github.sha");
    expect(deployRef).toContain("github.event_name == 'push'");
    expect(deployRef).toContain("startsWith(github.ref, 'refs/heads/')");
    const checkouts = jobNames.flatMap((n) => steps(n).filter((s) => s.uses?.startsWith("actions/checkout@")).map((s) => ({ n, s })));
    expect(checkouts.length).toBeGreaterThanOrEqual(5);
    for (const { n, s } of checkouts) expect([n, s.with?.["ref"]]).toEqual([n, "${{ env.DEPLOY_REF }}"]);
  });
  test("every job runs on a pinned runner image", () => {
    for (const n of jobNames) expect([n, (job(n) as { "runs-on"?: string })["runs-on"]]).toEqual([n, "ubuntu-24.04"]);
  });
  test("the job set is exactly the LLD 0 section 8 set", () => {
    expect([...jobNames].sort()).toEqual(["check-tag", "deploy-prod", "deploy-staging", "e2e", "emulator", "preview", "verify"]);
  });
});

describe("C2 permissions (P18)", () => {
  test("the default is contents: read and nothing else", () => {
    expect(wf.permissions).toEqual({ contents: "read" });
  });
  test("id-token: write only on preview and deploy-staging, and on both", () => {
    for (const n of jobNames) {
      const has = job(n).permissions?.["id-token"] === "write";
      expect([n, has]).toEqual([n, n === "preview" || n === "deploy-staging"]);
    }
  });
  test("no other job widens its token; only preview writes pull requests", () => {
    for (const n of jobNames) {
      const p = job(n).permissions ?? {};
      for (const [k, v] of Object.entries(p)) {
        if (k === "contents") expect([n, v]).toEqual([n, "read"]);
        else if (k === "id-token") expect(["preview", "deploy-staging"]).toContain(n);
        else if (k === "pull-requests") expect([n, v]).toEqual(["preview", "write"]);
        else throw new Error(`${n} grants ${k}: ${v}`);
      }
    }
  });
  test("secrets, the WIF variables and the staging environment appear only in preview and deploy-staging", () => {
    expect(JSON.stringify(wf.env ?? {})).not.toMatch(/\$\{\{\s*(secrets|vars)\./);
    for (const n of jobNames.filter((x) => x !== "preview" && x !== "deploy-staging")) {
      expect([n, /\$\{\{\s*(secrets\.(?!GITHUB_TOKEN)|vars\.)/.test(text(n))]).toEqual([n, false]);
      expect([n, envName(n) === "staging"]).toEqual([n, false]);
    }
  });
});

describe("C3 actions are pinned (P18)", () => {
  test("every third-party action is pinned to at least a major or a full sha", () => {
    const uses = jobNames.flatMap((n) => steps(n).flatMap((s) => (s.uses ? [s.uses] : [])));
    expect(uses.length).toBeGreaterThan(10);
    for (const u of uses) {
      if (u.startsWith("./")) continue;
      expect([u, /@(v\d+(\.\d+){0,2}|[0-9a-f]{40})$/.test(u)]).toEqual([u, true]);
    }
  });
  // The oldest major of each action that runs on Node 24 and is still maintained. A new action must be added here.
  test("every action is at or above its minimum major (no deprecated Node runtime)", () => {
    const minimum: Record<string, number> = {
      "actions/cache": 6,
      "actions/checkout": 7,
      "actions/setup-java": 6,
      "actions/setup-node": 7,
      "actions/upload-artifact": 7,
      "google-github-actions/auth": 3,
      "oven-sh/setup-bun": 2,
    };
    for (const u of jobNames.flatMap((n) => steps(n).flatMap((s) => (s.uses ? [s.uses] : [])))) {
      const [action = "", ref = ""] = u.split("@");
      const major = Number(/^v(\d+)/.exec(ref)?.[1]);
      expect([u, major >= (minimum[action] ?? Infinity)]).toEqual([u, true]);
    }
  });
});

describe("C4 deploy commands (P15)", () => {
  test("every firebase deploy is non-interactive, names its project, and only the functions deploy forces", () => {
    const lines = firebaseDeploys();
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (const l of lines) {
      expect([l, l.includes("--non-interactive")]).toEqual([l, true]);
      expect([l, /--project\s+deepcuts-staging\b/.test(l)]).toEqual([l, true]);
      // P15: `--force` is needed to accept a new retry failure policy non-interactively, so exactly the functions
      // deploy carries it; every other deploy must not, and the guard below keeps it from deleting a function.
      const functions = l.includes("--only functions");
      expect([l, /--force\b|\s-f\b/.test(l)]).toEqual([l, functions]);
    }
  });
  test("the functions deploy forces only behind the deletion guard (P15)", () => {
    const s = steps("deploy-staging");
    const fn = s.findIndex((x) => x.run?.includes("--only functions"));
    expect(fn).toBeGreaterThan(0);
    const guard = s[fn - 1];
    if (guard === undefined) throw new Error("the functions deploy has no preceding step");
    expect(guard.run).toContain("gcloud functions list");
    expect(guard.run).toContain("functions/exports.json");
    expect(guard.run).toContain("would delete");
  });
  test("no step runs firebase functions:delete or a bare deploy", () => {
    for (const n of jobNames) for (const r of runs(n)) expect(r).not.toMatch(/functions:delete|firebase\s+deploy\s*$/m);
  });
});

describe("C5 deploy-staging order (P16)", () => {
  const order = [
    "--only firestore",
    "scripts/wait-indexes.ts --project deepcuts-staging",
    "--only functions",
    "--only hosting",
    "scripts/ops-apply.ts --project deepcuts-staging",
    "scripts/smoke.ts --project deepcuts-staging",
  ];
  test("firestore, wait-indexes, functions, hosting, ops-apply, smoke, each in its own step and in that order", () => {
    const idx = order.map((o) => indexOfRun("deploy-staging", o));
    for (const [i, o] of order.entries()) expect([o, idx[i]]).not.toEqual([o, -1]);
    expect(idx).toEqual([...idx].sort((a, b) => a - b));
    expect(new Set(idx).size).toBe(order.length);
  });
  test("it triggers on a push to main only, after verify, emulator and e2e", () => {
    expect(job("deploy-staging").if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main'");
    expect(needs("deploy-staging").sort()).toEqual(["e2e", "emulator", "verify"]);
    expect(envName("deploy-staging")).toBe("staging");
  });
  test("wait-indexes needs no later step: smoke gets the debug token from the environment", () => {
    const smoke = steps("deploy-staging").find((s) => s.run?.includes("scripts/smoke.ts"));
    expect(smoke?.env?.["APPCHECK_DEBUG_TOKEN"]).toBe("${{ secrets.APPCHECK_DEBUG_TOKEN }}");
  });
  // #44: the identity probe is gated on a variable, not a secret, so a fork or preview can never enable it.
  test("the smoke's identity probe is gated on vars.SMOKE_IDENTITY_SIGNER_STAGING", () => {
    const smoke = steps("deploy-staging").find((s) => s.run?.includes("scripts/smoke.ts"));
    expect(smoke?.env?.["SMOKE_IDENTITY_SIGNER"]).toBe("${{ vars.SMOKE_IDENTITY_SIGNER_STAGING }}");
    expect(JSON.stringify(smoke?.env ?? {})).not.toContain("secrets.SMOKE_IDENTITY");
  });
  test("ops-apply is one step in deploy-staging, and no other job runs it", () => {
    const holders = jobNames.flatMap((n) => runs(n).filter((r) => r.includes("ops-apply")).map((r) => [n, r.trim()] as const));
    expect(holders).toEqual([["deploy-staging", "bun scripts/ops-apply.ts --project deepcuts-staging"]]);
    // It fails the deploy when something it declared is missing (P20), so it must not be smuggled into verify.
    expect(steps("deploy-staging").filter((s) => s.run?.includes("ops-apply")).length).toBe(1);
  });
  test("deploy-staging serialises with itself and never cancels", () => {
    const c = job("deploy-staging").concurrency;
    expect(c?.group).toBe("deploy-staging");
    expect(c?.["cancel-in-progress"]).toBe(false);
  });
});

describe("C6 preview and fork safety (P4)", () => {
  test("preview runs only for same-repo pull requests, in the staging environment, after verify, emulator and e2e", () => {
    const cond = String(job("preview").if);
    expect(cond).toContain("github.event_name == 'pull_request'");
    expect(cond).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(envName("preview")).toBe("staging");
    expect(needs("preview").sort()).toEqual(["e2e", "emulator", "verify"]);
  });
  test("WIF is reached through the environment, never through a claim the workflow computes", () => {
    expect(raw).not.toMatch(/assertion\./);
    const auth = steps("preview").find((s) => s.uses?.startsWith("google-github-actions/auth@"));
    expect(auth?.with?.["workload_identity_provider"]).toBe("${{ vars.WIF_PROVIDER_STAGING }}");
    expect(auth?.with?.["service_account"]).toBe("${{ vars.DEPLOYER_SA_STAGING }}");
    expect(JSON.stringify(auth)).not.toContain("event_name");
  });
  test("the provider condition the workflow relies on has no pull_request clause", () => {
    const provision = readFileSync(join(ROOT, "scripts/provision-staging.sh"), "utf8");
    const cond = provision.split("\n").find((l) => l.includes("assertion.repository =="));
    expect(cond).toContain("assertion.environment == '$ENV_NAME'");
    expect(cond).not.toContain("pull_request");
  });
  test("fork pull requests reach only verify, emulator and e2e: no credentials in any", () => {
    for (const n of ["verify", "emulator", "e2e"]) {
      expect([n, job(n).if]).toEqual([n, undefined]);
      expect([n, job(n).environment]).toEqual([n, undefined]);
      expect([n, /id-token|google-github-actions\/auth/.test(text(n))]).toEqual([n, false]);
    }
  });
  test("preview comments the channel URL with the workflow token, once per pull request", () => {
    const comment = steps("preview").find((s) => /issues\/.*comments/.test(s.run ?? ""));
    expect(comment).toBeDefined();
    expect(comment?.run).toContain("dc-preview");
    expect(comment?.env?.["GH_TOKEN"]).toBe("${{ github.token }}");
    expect(job("preview").permissions?.["pull-requests"]).toBe("write");
    expect(steps("preview").find((s) => s.run?.includes("hosting:channel:deploy"))?.run).toContain("pr-${{ github.event.number }}");
  });
});

describe("C7 the App Check debug token", () => {
  test("only the preview build sets VITE_APPCHECK_DEBUG_TOKEN, on the step, never at job or workflow level", () => {
    expect(raw.match(/VITE_APPCHECK_DEBUG_TOKEN/g)?.length).toBe(1);
    const holders = jobNames.filter((n) => text(n).includes("VITE_APPCHECK_DEBUG_TOKEN"));
    expect(holders).toEqual(["preview"]);
    const step = steps("preview").find((s) => s.env?.["VITE_APPCHECK_DEBUG_TOKEN"] !== undefined);
    expect(step?.env?.["VITE_APPCHECK_DEBUG_TOKEN"]).toBe("${{ secrets.APPCHECK_DEBUG_TOKEN }}");
    expect(step?.run).toContain("build:web");
    expect(job("preview").env ?? {}).toEqual({});
  });
  test("the live build in deploy-staging does not see the secret before smoke", () => {
    for (const s of steps("deploy-staging")) {
      if (s.run?.includes("smoke.ts")) continue;
      expect([s.run, JSON.stringify(s.env ?? {}).includes("APPCHECK_DEBUG_TOKEN")]).toEqual([s.run, false]);
    }
  });
});

describe("C8 verify (P7, P8, P13)", () => {
  const v = () => runs("verify");
  test("runs lint, typecheck, bun run test (not the sketch line), test:web, build:functions, build:web, check-web-size", () => {
    for (const cmd of ["bun run lint", "bun run typecheck", "bun run test", "bun run test:web", "bun run build:functions", "bun run build:web", "bun scripts/check-web-size.ts"]) {
      expect([cmd, v().some((r) => r.trim() === cmd)]).toEqual([cmd, true]);
    }
    expect(raw).not.toContain("bun test packages functions/src");
  });
  test("git diff --exit-code is the last check after the builds", () => {
    expect(v().at(-1)?.trim()).toBe("git diff --exit-code");
    expect(indexOfRun("verify", "git diff --exit-code")).toBeGreaterThan(indexOfRun("verify", "bun run build:web"));
  });
  // #31: the view fixtures are regenerated immediately before the drift check, so a golden change that is not re-exported fails CI.
  test("the view fixtures are regenerated in the step immediately before git diff --exit-code", () => {
    // Step indices, not run indices: a `uses:` step inserted between them must fail too.
    const fixtures = steps("verify").findIndex((s) => s.run?.includes("bun run fixtures:views"));
    const diff = steps("verify").findIndex((s) => s.run?.includes("git diff --exit-code"));
    expect(fixtures).toBeGreaterThanOrEqual(0);
    expect(diff).toBe(fixtures + 1);
  });
  test("installs with a frozen lockfile and uses the pinned Bun and Node", () => {
    expect(v().some((r) => r.trim() === "bun install --frozen-lockfile")).toBe(true);
    const bun = steps("verify").find((s) => s.uses?.startsWith("oven-sh/setup-bun@"));
    expect(bun?.with?.["bun-version-file"]).toBe(".bun-version");
    const node = steps("verify").find((s) => s.uses?.startsWith("actions/setup-node@"));
    expect(node?.with?.["node-version-file"]).toBe(".tool-versions");
    expect(node?.with?.["node-version"]).toBeUndefined();
  });
  test("every setup-node step reads the pinned Node version from .tool-versions", () => {
    expect(readFileSync(join(ROOT, ".tool-versions"), "utf8").trim()).toBe("nodejs 22");
    const nodeSteps = jobNames.flatMap((n) => steps(n)).filter((s) => s.uses?.startsWith("actions/setup-node@"));
    expect(nodeSteps.length).toBeGreaterThanOrEqual(4);
    for (const s of nodeSteps) {
      expect(s.with?.["node-version-file"]).toBe(".tool-versions");
      expect(s.with?.["node-version"]).toBeUndefined();
    }
  });
  test("the secret scan is the pinned, checksummed betterleaks over the source tree and runs before the web build", () => {
    const install = indexOfRun("verify", "scripts/install-betterleaks.sh");
    const scan = indexOfRun("verify", "scripts/scan-secrets.ts");
    expect(install).toBeGreaterThanOrEqual(0);
    expect(scan).toBeGreaterThan(install);
    expect(scan).toBeLessThan(indexOfRun("verify", "bun run build:web"));
    expect(raw).not.toMatch(/gitleaks/i);
  });
  test("the scan is not in any job that builds web output into the scanned tree, and no job scans apps/web/dist", () => {
    expect(raw).not.toMatch(/scan-secrets\.ts\s+\S*dist/);
  });
});

describe("C13 the client/server compat gate (#44)", () => {
  test("verify runs bun run test:compat once, before git diff --exit-code", () => {
    const compat = indexOfRun("verify", "bun run test:compat");
    expect(compat).toBeGreaterThanOrEqual(0);
    expect(compat).toBeLessThan(indexOfRun("verify", "git diff --exit-code"));
    expect(runs("verify").filter((r) => r.trim() === "bun run test:compat")).toHaveLength(1);
  });
  test("the compat gate adds no secret or variable to verify", () => {
    expect(text("verify")).not.toMatch(/\$\{\{\s*(secrets|vars)\./);
  });
});

describe("C9 Bun off PATH (P7)", () => {  test("after build:functions, a step loads the bundle under Node with no Bun on PATH, before the web build", () => {
    const build = indexOfRun("verify", "bun run build:functions");
    const check = indexOfRun("verify", "scripts/check-bundle-no-bun.sh");
    expect(check).toBeGreaterThan(build);
    expect(check).toBeLessThan(indexOfRun("verify", "bun run build:web"));
  });
});

describe("C10 emulator", () => {
  const e = () => runs("emulator");
  test("Java 21, the emulator cache, rules, integration with the log sentinels, and the hosting test", () => {
    const java = steps("emulator").find((s) => s.uses?.startsWith("actions/setup-java@"));
    expect(java?.with?.["java-version"]).toBe(21);
    expect(java?.with?.["distribution"]).toBe("temurin");
    const cache = steps("emulator").find((s) => s.uses?.startsWith("actions/cache@"));
    expect(cache?.with?.["path"]).toBe("~/.cache/firebase/emulators");
    for (const cmd of ["bun run test:rules", "bun run test:integration:logs", "bun run test:hosting"]) expect([cmd, e().some((r) => r.trim() === cmd)]).toEqual([cmd, true]);
    expect(e().some((r) => /test:integration(?!:logs)\b/.test(r))).toBe(false);
  });
  test("test:hosting overwrites apps/web/dist, so in any job that also runs build:web it comes first", () => {
    for (const n of jobNames) {
      const hosting = indexOfRun(n, "test:hosting");
      const build = indexOfRun(n, "build:web");
      if (hosting >= 0 && build >= 0) expect([n, hosting < build]).toEqual([n, true]);
    }
    expect(jobNames.filter((n) => indexOfRun(n, "test:hosting") >= 0)).toEqual(["emulator"]);
  });
});

describe("C10b e2e shards", () => {
  const e = () => steps("e2e");
  const manifest = (): { budgetSeconds: number; shards: { id: number }[] } =>
    JSON.parse(readFileSync(join(ROOT, "e2e/shards.json"), "utf8")) as { budgetSeconds: number; shards: { id: number }[] };
  test("a matrix of the manifest's three shards, each installing chromium alone and running test:e2e once through the budget wrapper", () => {
    const plan = manifest();
    const ids = plan.shards.map((s) => s.id);
    expect(ids).toEqual([1, 2, 3]);
    expect(plan.shards).toHaveLength(3);
    expect(plan.budgetSeconds).toBe(E2E_BUDGET_SECONDS);
    expect(E2E_BUDGET_SECONDS).toBe(480);
    const matrix = job("e2e").strategy?.matrix?.["shard"];
    expect(matrix).toEqual(ids);
    expect(job("e2e").strategy?.["fail-fast"]).toBe(false);
    const install = e().filter((s) => s.run?.includes("playwright install"));
    expect(install.map((s) => s.run?.trim())).toEqual(["bunx playwright install --with-deps chromium"]);
    const run = e().filter((s) => s.run?.trim() === "bun scripts/e2e-budget.ts -- bun run test:e2e");
    expect(run).toHaveLength(1);
    expect(run[0]?.env?.["E2E_SHARD"]).toBe("${{ matrix.shard }}/${{ strategy.job-total }}");
    expect(runs("e2e").filter((r) => r.includes("test:e2e"))).toHaveLength(1);
    expect(jobNames.filter((n) => text(n).includes("test:e2e"))).toEqual(["e2e"]);
    expect(jobNames.filter((n) => steps(n).some((s) => s.run?.includes("playwright install")))).toEqual(["e2e"]);
    expect(jobNames.filter((n) => steps(n).some((s) => s.run?.includes("test:integration:logs") || s.run?.includes("test:rules") || s.run?.includes("test:hosting")))).toEqual(["emulator"]);
    expect(raw).not.toMatch(/webkit|firefox/);
    expect(raw).not.toContain("--shard");
  });
  test("Java 21, the emulator cache, pinned Bun and Node, and a frozen lockfile", () => {
    const java = e().find((s) => s.uses?.startsWith("actions/setup-java@"));
    expect(java?.with?.["java-version"]).toBe(21);
    expect(java?.with?.["distribution"]).toBe("temurin");
    const cache = e().find((s) => s.uses?.startsWith("actions/cache@"));
    expect(cache?.with?.["path"]).toBe("~/.cache/firebase/emulators");
    expect(e().some((s) => s.run?.trim() === "bun install --frozen-lockfile")).toBe(true);
    const bun = e().find((s) => s.uses?.startsWith("oven-sh/setup-bun@"));
    expect(bun?.with?.["bun-version-file"]).toBe(".bun-version");
    const node = e().find((s) => s.uses?.startsWith("actions/setup-node@"));
    expect(node?.with?.["node-version-file"]).toBe(".tool-versions");
    expect(node?.with?.["node-version"]).toBeUndefined();
  });
  test("the Playwright report is uploaded only when a shard failed, under a per-shard name", () => {
    const upload = e().filter((s) => s.uses?.startsWith("actions/upload-artifact@"));
    expect(upload).toHaveLength(1);
    expect(upload[0]?.if).toBe("failure()");
    expect(String(upload[0]?.with?.["name"])).toContain("matrix.shard");
    expect(upload[0]?.with?.["path"]).toContain("playwright-report");
    expect(upload[0]?.with?.["path"]).toContain("test-results");
  });
  test("bun run test:e2e builds the functions and an emulator-mode web app, then runs the duration shard resolver inside the emulators", () => {
    const script = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts["test:e2e"] ?? "";
    const parts = script.split("&&").map((p) => p.trim());
    expect(parts.slice(0, 3)).toEqual(["bun run build:functions", "bun scripts/write-emulator-secrets.ts", "bun run --cwd apps/web build --mode emulator"]);
    expect(parts[3]).toBe("firebase emulators:exec --only auth,firestore,functions --project demo-deepcuts 'bun scripts/e2e-shards.ts'");
    expect(script).not.toContain("--shard");
  });
});

describe("C11 tags and prod stub (P17)", () => {
  test("check-tag needs verify, emulator and e2e, runs for a tag or a dispatch, and checks the tag shape and ancestry", () => {
    expect(needs("check-tag").sort()).toEqual(["e2e", "emulator", "verify"]);
    const cond = String(job("check-tag").if);
    expect(cond).toContain("refs/tags/v");
    expect(cond).toContain("workflow_dispatch");
    const r = runs("check-tag").join("\n");
    expect(r).toContain("^refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+$");
    expect(r).toContain("git merge-base --is-ancestor");
    expect(r).toContain("origin/main");
    expect(steps("check-tag").find((s) => s.uses?.startsWith("actions/checkout@"))?.with?.["fetch-depth"]).toBe(0);
  });
  test("deploy-prod is a guarded stub: if false, behind check-tag, and it touches nothing of production", () => {
    expect(String(job("deploy-prod").if)).toBe("false");
    expect(needs("deploy-prod")).toEqual(["check-tag"]);
    expect(job("deploy-prod").environment).toBeUndefined();
    expect(job("deploy-prod").permissions?.["id-token"]).toBeUndefined();
    expect(text("deploy-prod")).not.toMatch(/production|firebase|google-github-actions|secrets\./);
  });
  test("no job names the production environment before M9", () => {
    for (const n of jobNames) expect([n, envName(n) === "production"]).toEqual([n, false]);
    expect(raw).not.toMatch(/environment:\s*["']?production/);
  });
});

describe("C12 concurrency", () => {
  test("the workflow group follows the ref, and only a pull request cancels", () => {
    expect(wf.concurrency?.group).toContain("inputs.ref || github.ref");
    expect(wf.concurrency?.["cancel-in-progress"]).toBe("${{ github.event_name == 'pull_request' }}");
  });
  test("no job cancels in progress", () => {
    for (const n of jobNames) {
      const c = job(n).concurrency?.["cancel-in-progress"];
      expect([n, c === undefined || c === false]).toEqual([n, true]);
    }
  });
});
