// Build e2e/impact-map.json from a full COVERAGE=1 run (e2e/.coverage/*.json).
// Usage: bun tools/e2e/build-impact-map.ts [--coverage e2e/.coverage] [--out e2e/impact-map.json]
import fs from "node:fs";
import path from "node:path";
import { ROOT, MAP_PATH, arg, git, readCoverage, scenarioIds, type ImpactMap } from "./lib";

const covDir = path.resolve(ROOT, arg("coverage", "e2e/.coverage")!);
const out = path.resolve(ROOT, arg("out", MAP_PATH)!);
const recs = readCoverage(covDir);
if (!recs.length) { console.error(`no coverage records in ${covDir}; run the suite with COVERAGE=1 first`); process.exit(1); }

const map: ImpactMap = {
  version: 1,
  generatedAt: new Date().toISOString(),
  commit: (await git(["rev-parse", "HEAD"])).trim(),
  suiteMs: 0,
  tests: {}, files: {}, lines: {}, routes: {}, allRoutes: {},
};
const add = (o: Record<string, string[]>, k: string, v: string) => { (o[k] ??= []).includes(v) || o[k].push(v); };

for (const r of recs.sort((a, b) => a.id.localeCompare(b.id))) {
  map.tests[r.id] = { file: r.file, title: r.title, durationMs: r.durationMs, scenarios: scenarioIds(r.title) };
  map.suiteMs += r.durationMs;
  for (const [file, c] of Object.entries(r.ui)) {
    if (c.hits.length) add(map.files, file, r.id);
  }
  for (const route of r.routes) add(map.routes, route, r.id);
  for (const [srv, list] of Object.entries(r.allRoutes)) map.allRoutes[srv] = [...new Set([...(map.allRoutes[srv] ?? []), ...list])].sort();
}

// merge marker hits across tests (same source => same marker order); a line is hit only if every marker on it was hit
const markerHits: Record<string, { lines: number[]; hit: Set<number> }> = {};
for (const r of recs) for (const [file, c] of Object.entries(r.ui)) {
  const m = (markerHits[file] ??= { lines: c.lines, hit: new Set() });
  for (const i of c.hits) m.hit.add(i);
}
for (const [file, m] of Object.entries(markerHits)) {
  const all = new Map<number, boolean>();
  m.lines.forEach((l, i) => all.set(l, (all.get(l) ?? true) && m.hit.has(i)));
  map.lines[file] = {
    executable: [...all.keys()].sort((a, b) => a - b),
    hit: [...all].filter(([, v]) => v).map(([l]) => l).sort((a, b) => a - b),
  };
}
for (const k of Object.keys(map.files)) map.files[k].sort();
for (const k of Object.keys(map.routes)) map.routes[k].sort();

const sorted = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
map.files = sorted(map.files) as ImpactMap["files"];
map.lines = sorted(map.lines) as ImpactMap["lines"];
map.routes = sorted(map.routes) as ImpactMap["routes"];

fs.writeFileSync(out, JSON.stringify(map, null, 1) + "\n");
console.log(`impact map: ${recs.length} tests, ${Object.keys(map.files).length} UI files, ${Object.keys(map.routes).length} routes hit of ${Object.values(map.allRoutes).flat().length} -> ${path.relative(ROOT, out)}`);
