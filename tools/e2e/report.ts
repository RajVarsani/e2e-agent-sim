// Deterministic PR impact report (no LLM). Markdown for a sticky PR comment.
// Usage: bun tools/e2e/report.ts --selection sel.json [--results e2e/results/results.json] [--integrity i.json]
//          [--gap g.json] [--trace t.json] [--map base-map.json] [--mode hybrid] [--out report.md] [--post <pr>]
import fs from "node:fs";
import path from "node:path";
import { $ } from "bun";
import { ROOT, arg, loadMap, resolveBase, mergeBase, changedFiles, fileAt, isTestFile, scenarioIds } from "./lib";
import type { Selection } from "./impacted";

const MARK = "<!-- e2e-impact-report -->";
const read = <T>(p?: string): T | null => { try { return p ? JSON.parse(fs.readFileSync(path.resolve(ROOT, p), "utf8")) : null; } catch { return null; } };

type PwTest = { file: string; title: string; status: string; durationMs: number };
function walkResults(r: any): PwTest[] {
  const out: PwTest[] = [];
  const walk = (s: any, file: string) => {
    for (const sp of s.specs ?? []) for (const t of sp.tests ?? []) {
      const res = t.results ?? [];
      out.push({ file: `e2e/${sp.file ?? file}`, title: sp.title, status: t.status, durationMs: res.reduce((a: number, x: any) => a + (x.duration ?? 0), 0) });
    }
    for (const c of s.suites ?? []) walk(c, c.file ?? file);
  };
  for (const s of r?.suites ?? []) walk(s, s.file);
  return out;
}

const TEST_DECL = /\btest(?:\.(?:only|skip|fixme|fail))?\(\s*(["'`])(.+?)\1/g;
const titles = (src: string | null) => (src ? [...src.matchAll(TEST_DECL)].map((m) => m[2]) : []);
const fmtS = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const esc = (s: string) => s.replace(/"/g, "'").replace(/[[\]{}()<>|]/g, " ");

export async function buildReport() {
  const mode = arg("mode", process.env.PIPELINE_MODE ?? "")!;
  const sel = read<Selection>(arg("selection"));
  const results = walkResults(read<any>(arg("results", "e2e/results/results.json")));
  const integrity = read<{ ok: boolean; approved: boolean; findings: { level: string; rule: string; file: string; line?: number; detail: string }[] }>(arg("integrity"));
  const gap = read<{ ok: boolean; exempt: boolean; evaluated: boolean; reason?: string; ui: { file: string; uncovered: number[]; neverLoaded?: boolean }[]; routes: { route: string; kind: string }[]; errorPaths?: { file: string; lines: number[] }[] }>(arg("gap"));
  const trace = read<{ ok: boolean; uncovered: string[]; untagged: { file: string; title: string }[]; changed: string[] }>(arg("trace"));
  const map = loadMap(arg("map") ? path.resolve(ROOT, arg("map")!) : undefined);
  const base = await resolveBase();
  const mb = await mergeBase(base);

  // test diff (spec files)
  const added: string[] = [], modified: string[] = [], deleted: string[] = [];
  for (const c of await changedFiles(base, false)) {
    if (!isTestFile(c.file)) continue;
    const before = titles(await fileAt(mb, c.old ?? c.file));
    const after = c.status === "D" ? [] : titles(await fileAt("HEAD", c.file));
    for (const t of after) (before.includes(t) ? modified : added).push(`${c.file} › ${t}`);
    for (const t of before) if (!after.includes(t)) deleted.push(`${c.file} › ${t}`);
  }

  const passed = results.filter((t) => t.status === "expected").length;
  const failed = results.filter((t) => t.status === "unexpected");
  const flaky = results.filter((t) => t.status === "flaky").length;
  const skipped = results.filter((t) => t.status === "skipped").length;
  const runMs = results.reduce((a, t) => a + t.durationMs, 0);
  const total = map ? Object.keys(map.tests).length : results.length;
  const baseFull = map?.suiteMs ?? 0;

  const L: string[] = [MARK, `## e2e impact report${mode ? ` (${mode})` : ""}`, ""];
  const selLine = !sel ? "full suite" : sel.mode === "full" ? `**full suite**: ${sel.reasons.join("; ")}` : sel.mode === "none" ? "**no e2e tests impacted**" : `**${sel.files.length} spec files** selected (${sel.tests.length} of ${total} mapped tests + new/changed specs)`;
  L.push(`Selection: ${selLine}`, "");
  L.push("| run | passed | failed | flaky | skipped | added | modified | deleted | runtime | base full suite |", "|---|---|---|---|---|---|---|---|---|---|");
  L.push(`| ${results.length} | ${passed} | ${failed.length} | ${flaky} | ${skipped} | ${added.length} | ${modified.length} | ${deleted.length} | ${fmtS(runMs)} | ${baseFull ? `${fmtS(baseFull)} (${runMs >= baseFull ? "+" : ""}${fmtS(runMs - baseFull)})` : "n/a"} |`, "");
  if (failed.length) L.push("**Failed:**", ...failed.map((t) => `- \`${t.file}\` › ${t.title}`), "");
  if (added.length || modified.length || deleted.length) {
    L.push("<details><summary>Test changes</summary>", "");
    for (const [k, v] of [["added", added], ["touched (existing title)", modified], ["deleted", deleted]] as const) if (v.length) L.push(`**${k}**`, ...v.map((t) => `- ${t}`), "");
    L.push("</details>", "");
  }

  // gates
  const gates: string[] = [];
  if (gap) gates.push(`| coverage gap | ${!gap.evaluated ? "not evaluated" : gap.ok ? (gap.exempt ? "exempt (e2e-not-needed)" : "ok") : "**fail**"} | ${[...gap.ui.map((u) => `\`${u.file}\` L${u.uncovered.join(",")}${u.neverLoaded ? " (never executed)" : ""}`), ...gap.routes.map((r) => `${r.kind} route \`${r.route}\``), ...(gap.errorPaths ?? []).map((e) => `note: error handler \`${e.file}\` L${e.lines.join(",")} not executed (not required)`)].join("<br>") || gap.reason || ""} |`);
  if (integrity) gates.push(`| integrity | ${integrity.ok ? (integrity.approved && integrity.findings.some((f) => f.level === "block") ? "approved (e2e-weaken-approved)" : "ok") : "**fail**"} | ${integrity.findings.map((f) => `${f.level === "block" ? "**block**" : "warn"} \`${f.rule}\` ${f.file}${f.line ? `:${f.line}` : ""}: ${f.detail.slice(0, 140).replace(/\|/g, "\\|")}`).join("<br>")} |`);
  if (trace) gates.push(`| traceability | ${trace.ok ? "ok" : "**fail**"} | ${[...trace.uncovered.map((s) => `${s} has no test`), ...trace.untagged.map((t) => `untagged: ${t.file} › ${t.title}`), trace.changed.length ? `changed scenarios: ${trace.changed.join(", ")}` : ""].filter(Boolean).join("<br>")} |`);
  if (gates.length) L.push("| gate | result | details |", "|---|---|---|", ...gates, "");

  // impact tree + graph
  if (sel?.changes.length) {
    const tname = (id: string) => map?.tests[id]?.title ?? id.split("::").pop()!;
    const tscen = (id: string) => map?.tests[id]?.scenarios ?? scenarioIds(tname(id));
    L.push("<details open><summary>Impact tree</summary>", "", "```");
    for (const c of sel.changes) {
      L.push(`${c.status} ${c.file}  [${c.via}]`);
      for (const r of c.routes ?? []) L.push(`  ├─ route ${r}`);
      c.tests.forEach((id, i) => L.push(`  ${i === c.tests.length - 1 ? "└─" : "├─"} ${tname(id)}${tscen(id).length ? `  → ${tscen(id).join(", ")}` : ""}`));
    }
    L.push("```", "</details>", "");

    const nodes = new Map<string, string>();
    const node = (key: string, label: string, shape: "file" | "mid" | "test" | "scen") => {
      if (!nodes.has(key)) nodes.set(key, `n${nodes.size}`);
      const id = nodes.get(key)!;
      const l = esc(label);
      return { id, def: shape === "file" ? `${id}["${l}"]` : shape === "mid" ? `${id}(["${l}"])` : shape === "test" ? `${id}[/"${l}"/]` : `${id}(("${l}"))` };
    };
    const edges = new Set<string>(), defs = new Set<string>();
    const link = (a: ReturnType<typeof node>, b: ReturnType<typeof node>) => { defs.add(a.def); defs.add(b.def); edges.add(`${a.id} --> ${b.id}`); };
    for (const c of sel.changes) {
      if (!c.tests.length && !c.routes?.length) continue;
      const f = node(`f:${c.file}`, c.file, "file");
      const mids = c.routes?.length ? c.routes.map((r) => node(`r:${r}`, r, "mid")) : [node(`c:${c.file}`, c.file.split("/").slice(1, 2)[0] + " " + path.basename(c.file), "mid")];
      for (const m of mids) link(f, m);
      for (const id of c.tests) {
        const t = node(`t:${id}`, tname(id), "test");
        for (const m of mids) if (!c.routes?.length || (map?.routes[c.routes[mids.indexOf(m)]] ?? []).includes(id)) link(m, t);
        for (const s of tscen(id)) link(t, node(`s:${s}`, s, "scen"));
      }
    }
    if (edges.size && edges.size <= 120) L.push("```mermaid", "graph LR", ...[...defs].map((d) => `  ${d}`), ...[...edges].map((e) => `  ${e}`), "```", "");
    else if (edges.size) L.push(`_graph omitted: ${edges.size} edges_`, "");
  }
  L.push(`<sub>generated by tools/e2e/report.ts from the impact map${map ? ` @ ${map.commit.slice(0, 7)}` : ""}; no LLM</sub>`);
  return L.join("\n");
}

if (import.meta.main) {
  const md = await buildReport();
  if (arg("out")) fs.writeFileSync(path.resolve(ROOT, arg("out")!), md);
  else console.log(md);
  const pr = arg("post");
  if (pr) {
    const repo = process.env.GITHUB_REPOSITORY!;
    const ids = (await $`gh api repos/${repo}/issues/${pr}/comments --paginate --jq ${`.[] | select(.body | startswith("${MARK}")) | .id`}`.quiet().text()).trim().split("\n").filter(Boolean);
    const tmp = path.join(process.env.RUNNER_TEMP ?? "/tmp", "e2e-report-body.json");
    fs.writeFileSync(tmp, JSON.stringify({ body: md }));
    if (ids.length) await $`gh api -X PATCH repos/${repo}/issues/comments/${ids[0]} --input ${tmp}`.quiet();
    else await $`gh api -X POST repos/${repo}/issues/${pr}/comments --input ${tmp}`.quiet();
    console.log(`report ${ids.length ? "updated" : "posted"} on PR #${pr}`);
  }
}
