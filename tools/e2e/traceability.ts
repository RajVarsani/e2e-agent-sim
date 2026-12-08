// Spec <-> test traceability (spec-driven arm). SCENARIOS.md is the source of truth.
// Every scenario id (S1, S2, ...) needs at least one test; every test must name a scenario id in its title
// (e.g. "S7 Admin deletes a letter") or tag (`{ tag: "@S7" }`).
// Usage: bun tools/e2e/traceability.ts [--base origin/main] [--json] [--out f]
//   Also lists scenario rows added/changed vs base (input for the generator job).
import fs from "node:fs";
import path from "node:path";
import { ROOT, arg, flag, resolveBase, mergeBase, fileAt, summary } from "./lib";

type Row = { id: string; text: string };
const rows = (md: string): Row[] => [...md.matchAll(/^\|\s*(S\d+)\s*\|(.*)$/gm)].map((m) => ({ id: m[1], text: m[2].trim() }));

function specFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && e.name !== "node_modules") out.push(...specFiles(p));
    else if (e.name.endsWith(".spec.ts") && e.name !== "seed.spec.ts") out.push(p);
  }
  return out;
}

export async function traceability(base?: string) {
  const scen = rows(fs.readFileSync(path.join(ROOT, "SCENARIOS.md"), "utf8"));
  const ids = new Set(scen.map((r) => r.id));
  const tests: { file: string; title: string; ids: string[] }[] = [];
  for (const f of specFiles(path.join(ROOT, "e2e"))) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(/\btest(?:\.(?:only|skip|fixme|fail))?\(\s*(["'`])(.+?)\1([^)]{0,200})/g)) {
      const found = [...`${m[2]} ${m[3]}`.matchAll(/(?:^|[\s@("'])(S\d+)\b/g)].map((x) => x[1]);
      tests.push({ file: path.relative(ROOT, f), title: m[2], ids: [...new Set(found)] });
    }
  }
  const untagged = tests.filter((t) => !t.ids.length);
  const unknownIds = tests.flatMap((t) => t.ids.filter((i) => !ids.has(i)).map((i) => ({ ...t, id: i })));
  const uncovered = scen.filter((r) => !tests.some((t) => t.ids.includes(r.id))).map((r) => r.id);
  let changed: string[] = [];
  if (base) {
    const before = rows((await fileAt(await mergeBase(base), "SCENARIOS.md")) ?? "");
    changed = scen.filter((r) => before.find((b) => b.id === r.id)?.text !== r.text).map((r) => r.id);
  }
  return { ok: !untagged.length && !unknownIds.length && !uncovered.length, scenarios: scen.length, tests: tests.length, untagged, unknownIds, uncovered, changed };
}

if (import.meta.main) {
  const res = await traceability(await resolveBase().catch(() => undefined));
  if (arg("out")) fs.writeFileSync(path.resolve(ROOT, arg("out")!), JSON.stringify(res, null, 2));
  if (flag("json")) console.log(JSON.stringify(res, null, 2));
  else {
    for (const t of res.untagged) console.log(`UNTAGGED ${t.file}: "${t.title}" names no scenario id`);
    for (const t of res.unknownIds) console.log(`UNKNOWN ${t.file}: "${t.title}" references ${t.id}, not in SCENARIOS.md`);
    for (const id of res.uncovered) console.log(`UNCOVERED ${id}: no test references it`);
    if (res.changed.length) console.log(`scenarios added/changed vs base: ${res.changed.join(", ")}`);
    console.log(res.ok ? `traceability: ok (${res.scenarios} scenarios, ${res.tests} tests)` : "traceability: FAIL");
  }
  summary(`### spec traceability\n${res.ok ? "ok" : "FAIL"}: ${res.uncovered.length} uncovered scenarios, ${res.untagged.length} untagged tests, ${res.unknownIds.length} unknown ids. Changed scenarios: ${res.changed.join(", ") || "none"}\n`);
  process.exit(res.ok ? 0 : 1);
}
