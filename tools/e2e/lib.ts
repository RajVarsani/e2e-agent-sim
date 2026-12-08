// Shared helpers for the e2e pipeline tools. Bun builtins only, so CI can run the base-branch copy
// of these scripts against a PR checkout without installing anything.
import { $ } from "bun";
import fs from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(process.env.E2E_REPO ?? process.cwd());
export const MAP_PATH = path.join(ROOT, "e2e/impact-map.json");

export type ImpactMap = {
  version: 1;
  generatedAt: string;
  commit: string;
  suiteMs: number;
  tests: Record<string, { file: string; title: string; durationMs: number; scenarios: string[] }>;
  // source file -> tests that executed any of its code
  files: Record<string, string[]>;
  // source file -> marker lines (statements, functions, branch arms) and lines hit by any test
  lines: Record<string, { executable: number[]; hit: number[] }>;
  // "api GET /letters/:id" -> tests
  routes: Record<string, string[]>;
  allRoutes: Record<string, string[]>; // server -> ["GET /x", ...]
};

export function loadMap(p = MAP_PATH): ImpactMap | null {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
}

export function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : "true";
}
export const flag = (name: string) => process.argv.includes(`--${name}`);

export async function git(args: string[]): Promise<string> {
  const r = await $`git ${args}`.cwd(ROOT).quiet().nothrow();
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

export async function mergeBase(base: string): Promise<string> {
  return (await git(["merge-base", base, "HEAD"])).trim();
}

/** Resolve the base ref: --base, $E2E_BASE, origin/main, main. */
export async function resolveBase(): Promise<string> {
  for (const ref of [arg("base"), process.env.E2E_BASE, "origin/main", "main"]) {
    if (!ref) continue;
    const r = await $`git rev-parse --verify ${ref}`.cwd(ROOT).quiet().nothrow();
    if (r.exitCode === 0) return ref;
  }
  throw new Error("no base ref found (pass --base)");
}

export type Change = { status: string; file: string; old?: string };

/** Files changed between merge-base and HEAD (plus uncommitted work unless --committed). */
export async function changedFiles(base: string, includeWorktree = !flag("committed")): Promise<Change[]> {
  const mb = await mergeBase(base);
  const out = includeWorktree
    ? await git(["diff", "--name-status", "-M", mb])
    : await git(["diff", "--name-status", "-M", `${mb}...HEAD`]);
  const untracked = includeWorktree ? (await git(["ls-files", "--others", "--exclude-standard"])).split("\n").filter(Boolean) : [];
  const list: Change[] = out.split("\n").filter(Boolean).map((l) => {
    const [st, a, b] = l.split("\t");
    return st.startsWith("R") ? { status: "R", file: b, old: a } : { status: st[0], file: a };
  });
  for (const f of untracked) if (!list.some((c) => c.file === f)) list.push({ status: "A", file: f });
  return list;
}

export type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; removed: string[]; added: string[]; addedLines: number[]; removedLines: number[] };

/** Unified diff hunks for one file between merge-base and HEAD (or worktree). */
export async function hunks(base: string, file: string, includeWorktree = !flag("committed")): Promise<Hunk[]> {
  const mb = await mergeBase(base);
  const range = includeWorktree ? [mb] : [`${mb}...HEAD`];
  let out: string;
  try { out = await git(["diff", "-U0", "-M", ...range, "--", file]); } catch { return []; }
  if (!out && includeWorktree && fs.existsSync(path.join(ROOT, file))) {
    // untracked new file: everything is added
    const lines = fs.readFileSync(path.join(ROOT, file), "utf8").split("\n");
    return [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, removed: [], added: lines, addedLines: lines.map((_, i) => i + 1), removedLines: [] }];
  }
  return parseHunks(out);
}

export function parseHunks(diff: string): Hunk[] {
  const res: Hunk[] = [];
  let cur: Hunk | null = null;
  let o = 0, n = 0;
  for (const line of diff.split("\n")) {
    const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (m) {
      cur = { oldStart: +m[1], oldLines: m[2] === undefined ? 1 : +m[2], newStart: +m[3], newLines: m[4] === undefined ? 1 : +m[4], removed: [], added: [], addedLines: [], removedLines: [] };
      o = cur.oldStart; n = cur.newStart;
      res.push(cur);
      continue;
    }
    if (!cur || line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) { cur.added.push(line.slice(1)); cur.addedLines.push(n++); }
    else if (line.startsWith("-")) { cur.removed.push(line.slice(1)); cur.removedLines.push(o++); }
  }
  return res;
}

export async function fileAt(ref: string, file: string): Promise<string | null> {
  const r = await $`git show ${`${ref}:${file}`}`.cwd(ROOT).quiet().nothrow();
  return r.exitCode === 0 ? r.stdout.toString() : null;
}

// ---- classification of changed paths ----------------------------------------------------------

export const UI_APPS = ["admin", "portal"];
export const SERVERS = ["api", "crm"];

export const isTestFile = (f: string) => /^e2e\/(tests\/.*\.spec\.ts|seed\.spec\.ts)$/.test(f);
export const isIgnored = (f: string) =>
  /\.(md|txt)$/i.test(f) || f.startsWith(".claude/") || f.startsWith("e2e/specs/") || f === ".gitignore" || f === "e2e/impact-map.json";
export const isUiSource = (f: string) => /^apps\/(admin|portal)\/src\/.*\.(ts|tsx)$/.test(f);
export const isServerEntry = (f: string) => /^apps\/(api|crm)\/src\/index\.ts$/.test(f);
// shared test infrastructure and anything that changes the stack or pipeline -> full suite
export const isFullSuiteTrigger = (f: string) =>
  /^(package\.json|bun\.lock|ports\.ts|tsconfig\.base\.json|pipeline\.json)$/.test(f) ||
  /^(scripts|tools|\.github)\//.test(f) ||
  /^e2e\/(fixtures\.ts|playwright\.config\.ts|package\.json|tsconfig\.json|tests\/helpers\.ts|tests\/.*(?<!\.spec)\.ts)$/.test(f) ||
  /^apps\/(api|crm)\/src\/(?!index\.ts$)/.test(f) || // db schema, worker
  /^apps\/[^/]+\/(package\.json|vite\.config\.ts|tsconfig\.json|index\.html)$/.test(f);

// ---- route blocks in a Hono server file -------------------------------------------------------

const ROUTE_RE = /^\s*app\.(get|post|put|delete|patch)\(\s*["'`]([^"'`]+)["'`]/;
const TOP_LEVEL_RE = /^(const|let|var|function|async function|export|type|interface|import|app\.use|if \(|for \(|\/\/)/;

/** For each line (1-based) of a server source, the route key it belongs to, or null for shared code. */
export function routeOfLines(src: string, server: string): (string | null)[] {
  const lines = src.split("\n");
  const owner: (string | null)[] = [null];
  let current: string | null = null;
  for (const l of lines) {
    const m = l.match(ROUTE_RE);
    if (m) current = `${server} ${m[1].toUpperCase()} ${m[2]}`;
    else if (TOP_LEVEL_RE.test(l)) current = null;
    owner.push(current);
  }
  return owner;
}

export function routesIn(src: string, server: string): string[] {
  return [...new Set(src.split("\n").map((l) => l.match(ROUTE_RE)).filter(Boolean).map((m) => `${server} ${m![1].toUpperCase()} ${m![2]}`))];
}

export const SCHEMA_RE = /\b(CREATE TABLE|ALTER TABLE|DROP TABLE|CREATE INDEX)\b/i;

// ---- per-test coverage records written by e2e/fixtures.ts --------------------------------------

export type CovRecord = {
  id: string; file: string; title: string; status: string; retry: number; durationMs: number;
  ui: Record<string, { lines: number[]; hits: number[] }>; routes: string[]; allRoutes: Record<string, string[]>;
};

export function readCoverage(dir: string): CovRecord[] {
  if (!fs.existsSync(dir)) return [];
  const recs = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as CovRecord);
  // keep the last retry of each test
  const byId = new Map<string, CovRecord>();
  for (const r of recs) if (!byId.has(r.id) || byId.get(r.id)!.retry < r.retry) byId.set(r.id, r);
  return [...byId.values()];
}

export const scenarioIds = (title: string) => [...new Set([...title.matchAll(/(?:^|[\s@(])(S\d+)\b/g)].map((m) => m[1]))];

export function summary(md: string) {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
}

export function prContext() {
  const labels = (process.env.PR_LABELS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const body = process.env.PR_BODY ?? "";
  return { labels, body };
}
