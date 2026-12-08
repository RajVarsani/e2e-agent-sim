// Coverage-gap gate: added/changed UI lines and new or changed API routes must be exercised by the e2e
// tests that ran on this PR (COVERAGE=1 run). Escape hatch: label `e2e-not-needed` plus a PR body line
// `e2e-not-needed: <reason>`.
// Usage: bun tools/e2e/coverage-gap.ts --coverage e2e/.coverage [--base origin/main] [--map base-map.json] [--committed] [--out f]
import fs from "node:fs";
import path from "node:path";
import {
  ROOT, arg, flag, loadMap, resolveBase, changedFiles, hunks, fileAt, isUiSource, isServerEntry, routeOfLines, routesIn,
  readCoverage, summary, prContext,
} from "./lib";

export type GapResult = {
  ok: boolean; exempt: boolean; evaluated: boolean; reason?: string;
  ui: { file: string; uncovered: number[]; changedExecutable: number; neverLoaded?: boolean }[];
  routes: { route: string; kind: "new" | "changed" }[];
  // changed lines/routes that WERE exercised, and by which tests (input for the AI reviewer: executed is not asserted)
  covered: { file: string; lines: number[]; tests: string[] }[];
  coveredRoutes: { route: string; tests: string[] }[];
  errorPaths: { file: string; lines: number[] }[]; // uncovered lines in catch handlers: reported, not failing
};

const looksLikeCode = (l: string) => {
  const t = l.trim();
  return t && !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*") && !/^import\b/.test(t) && !/^(export\s+)?(type|interface)\b/.test(t) && !/^[)}\]>;,]*$/.test(t);
};

/** Lines inside `catch` blocks or `.catch(...)` handlers: error paths are reported, not required. */
export function errorPathLines(src: string): Set<number> {
  const out = new Set<number>();
  const stack: boolean[] = []; // per open brace/paren: inside an error handler?
  let line = 1, pending = false;
  const text = src.replace(/\/\/.*$/gm, "").replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, (m) => m.replace(/[{}()]/g, " "));
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") { line++; continue; }
    if (text.startsWith("catch", i) && !/\w/.test(text[i - 1] ?? "") && !/\w/.test(text[i + 5] ?? "")) pending = true;
    if (ch === "{" || ch === "(") { stack.push(pending || stack.some(Boolean)); if (ch === "{" || text[i - 1] === "h") pending = ch === "(" ? pending : false; }
    else if (ch === "}" || ch === ")") stack.pop();
    if (stack.some(Boolean) || pending) out.add(line);
  }
  // a line where the handler only starts (e.g. `x().then(ok).catch(...)`) also holds main-path code: keep it
  const src2 = src.split("\n");
  const orig = new Set(out);
  for (const l of orig) if (!orig.has(l - 1) && !/^\s*(\}\s*)?catch\b/.test(src2[l - 1] ?? "")) out.delete(l);
  return out;
}

export async function coverageGap(base: string, covDir: string, committed: boolean): Promise<GapResult> {
  const recs = readCoverage(covDir);
  const baseMap = arg("map") ? loadMap(path.resolve(ROOT, arg("map")!)) : loadMap();
  const res: GapResult = { ok: true, exempt: false, evaluated: true, ui: [], routes: [], covered: [], coveredRoutes: [], errorPaths: [] };
  const changes = (await changedFiles(base, !committed)).filter((c) => c.status !== "D");

  // merged marker coverage of the PR run
  const cov: Record<string, Map<number, boolean>> = {};
  const markers: Record<string, { lines: number[]; hit: Set<number> }> = {};
  for (const r of recs) for (const [f, c] of Object.entries(r.ui)) {
    const m = (markers[f] ??= { lines: c.lines, hit: new Set() });
    c.hits.forEach((i) => m.hit.add(i));
  }
  for (const [f, m] of Object.entries(markers)) {
    const lines = new Map<number, boolean>();
    m.lines.forEach((l, i) => lines.set(l, (lines.get(l) ?? true) && m.hit.has(i)));
    cov[f] = lines;
  }
  const hitRoutes = new Set(recs.flatMap((r) => r.routes));
  const needsRun = changes.some((c) => isUiSource(c.file) || isServerEntry(c.file));
  if (needsRun && !recs.length) { res.evaluated = false; res.reason = "no coverage records from the PR test run"; }

  for (const c of changes) {
    if (isUiSource(c.file)) {
      const src = committed ? (await fileAt("HEAD", c.file)) ?? "" : fs.readFileSync(path.join(ROOT, c.file), "utf8");
      const srcLines = src.split("\n");
      const added = (await hunks(base, c.file, committed ? false : true)).flatMap((h) => h.addedLines);
      const lines = cov[c.file];
      if (!lines) {
        const code = added.filter((l) => looksLikeCode(srcLines[l - 1] ?? ""));
        if (code.length) res.ui.push({ file: c.file, uncovered: code, changedExecutable: code.length, neverLoaded: true });
        continue;
      }
      const exec = added.filter((l) => lines.has(l));
      const errPath = errorPathLines(src);
      const unc = exec.filter((l) => !lines.get(l) && !errPath.has(l));
      const errUnc = exec.filter((l) => !lines.get(l) && errPath.has(l));
      if (unc.length) res.ui.push({ file: c.file, uncovered: unc, changedExecutable: exec.length });
      if (errUnc.length) res.errorPaths.push({ file: c.file, lines: errUnc });
      const hitLines = exec.filter((l) => lines.get(l));
      const by = recs.filter((r) => { const u = r.ui[c.file]; return u && u.hits.some((i) => hitLines.includes(u.lines[i])); }).map((r) => r.id);
      if (hitLines.length) res.covered.push({ file: c.file, lines: hitLines, tests: by });
    }
    if (isServerEntry(c.file)) {
      const server = c.file.split("/")[1];
      const src = committed ? (await fileAt("HEAD", c.file)) ?? "" : fs.readFileSync(path.join(ROOT, c.file), "utf8");
      const owner = routeOfLines(src, server);
      const baseRoutes = new Set((baseMap?.allRoutes[server] ?? []).map((r) => `${server} ${r}`));
      const changedRoutes = new Set((await hunks(base, c.file, !committed)).flatMap((h) => h.addedLines.map((l) => owner[l]).filter(Boolean) as string[]));
      for (const r of routesIn(src, server)) {
        if (r.includes(" /test/")) continue;
        const kind = !baseRoutes.has(r) && baseMap ? "new" : changedRoutes.has(r) ? "changed" : null;
        if (kind && !hitRoutes.has(r)) res.routes.push({ route: r, kind });
        else if (kind) res.coveredRoutes.push({ route: r, tests: recs.filter((x) => x.routes.includes(r)).map((x) => x.id) });
      }
    }
  }

  const { labels, body } = prContext();
  const reasonLine = body.match(/^\s*e2e-not-needed:\s*(.{10,})$/im);
  res.exempt = labels.includes("e2e-not-needed") && !!reasonLine;
  const gaps = res.ui.length + res.routes.length;
  res.ok = res.exempt || (gaps === 0 && res.evaluated);
  if (labels.includes("e2e-not-needed") && !reasonLine) res.reason = "label e2e-not-needed needs a PR body line 'e2e-not-needed: <reason, 10+ chars>'";
  return res;
}

if (import.meta.main) {
  const base = await resolveBase();
  const res = await coverageGap(base, path.resolve(ROOT, arg("coverage", "e2e/.coverage")!), flag("committed"));
  if (arg("out")) fs.writeFileSync(path.resolve(ROOT, arg("out")!), JSON.stringify(res, null, 2));
  if (flag("json")) console.log(JSON.stringify(res, null, 2));
  else {
    for (const u of res.ui) {
      console.log(`GAP ${u.file}: ${u.neverLoaded ? "never executed by any e2e test; " : ""}uncovered changed lines ${u.uncovered.join(", ")} (${u.uncovered.length}/${u.changedExecutable})`);
      if (process.env.GITHUB_ACTIONS) console.log(`::error file=${u.file},line=${u.uncovered[0]},title=e2e coverage gap::changed lines ${u.uncovered.join(", ")} not executed by any e2e test`);
    }
    for (const r of res.routes) console.log(`GAP ${r.kind} route not hit by any e2e test: ${r.route}`);
    for (const e of res.errorPaths) console.log(`note ${e.file}: error-handler lines ${e.lines.join(", ")} not executed (not required)`);
    if (res.reason) console.log(res.reason);
    console.log(res.ok ? (res.exempt && (res.ui.length || res.routes.length) ? "coverage gap: exempt via e2e-not-needed" : "coverage gap: ok") : "coverage gap: FAIL. Add or extend an e2e test that exercises these lines/routes, or (only if e2e truly cannot cover it) add label e2e-not-needed and a PR body line 'e2e-not-needed: <reason>'");
  }
  summary(`### e2e coverage gap\n${res.ui.map((u) => `- \`${u.file}\` lines ${u.uncovered.join(", ")}${u.neverLoaded ? " (file never executed)" : ""}`).join("\n")}${res.routes.map((r) => `\n- ${r.kind} route \`${r.route}\``).join("")}${!res.ui.length && !res.routes.length ? "no gaps" : ""}${res.exempt ? "\n\nexempt via e2e-not-needed" : ""}\n`);
  process.exit(res.ok ? 0 : 1);
}
