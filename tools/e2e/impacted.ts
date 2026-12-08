// Changed files (vs merge-base with the base branch) -> impacted e2e tests.
// Usage: bun run e2e:impacted [--base origin/main] [--committed] [--json] [--run] [--map path]
//   --run executes the selection with Playwright (extra args after `--` go to playwright).
// Rules: tests/specs changed -> those specs; UI source -> tests that executed that file; api/crm index.ts ->
// tests that hit the changed routes (shared code -> tests that hit any route of that server); schema,
// shared test infra, deps, pipeline, unmapped or unknown files -> full suite; docs -> nothing.
import fs from "node:fs";
import path from "node:path";
import { $ } from "bun";
import {
  ROOT, arg, flag, loadMap, resolveBase, changedFiles, hunks, fileAt, mergeBase, isTestFile, isIgnored, isUiSource,
  isServerEntry, isFullSuiteTrigger, routeOfLines, SCHEMA_RE, type ImpactMap,
} from "./lib";

export type Selection = {
  mode: "full" | "impacted" | "none";
  base: string;
  reasons: string[];
  changes: { file: string; status: string; via: string; tests: string[]; routes?: string[] }[];
  tests: string[]; // test ids
  files: string[]; // spec files to pass to playwright (repo-relative)
};

export async function select(opts: { base?: string; map?: ImpactMap | null; committed?: boolean } = {}): Promise<Selection> {
  const base = opts.base ?? (await resolveBase());
  const map = opts.map === undefined ? loadMap(arg("map") ? path.resolve(ROOT, arg("map")!) : undefined) : opts.map;
  const committed = opts.committed ?? flag("committed");
  const changes = await changedFiles(base, !committed);
  const sel: Selection = { mode: "none", base, reasons: [], changes: [], tests: [], files: [] };
  const full = (why: string) => { sel.mode = "full"; sel.reasons.push(why); };
  const tests = new Set<string>();
  const specFiles = new Set<string>();

  if (!map) full("no impact map (e2e/impact-map.json missing)");
  const mb = await mergeBase(base);

  for (const c of changes) {
    const entry = { file: c.file, status: c.status, via: "", tests: [] as string[], routes: undefined as string[] | undefined };
    sel.changes.push(entry);
    if (isTestFile(c.file)) {
      entry.via = c.status === "D" ? "spec deleted" : "spec changed";
      if (c.status !== "D") specFiles.add(c.file);
      continue;
    }
    if (isIgnored(c.file)) { entry.via = "ignored (docs/agent files)"; continue; }
    if (isFullSuiteTrigger(c.file)) { entry.via = "full suite trigger"; full(`${c.file}: shared infrastructure, schema, deps or pipeline`); continue; }
    if (!map) { entry.via = "no map"; continue; }

    if (isUiSource(c.file)) {
      const t = map.files[c.old ?? c.file] ?? map.files[c.file];
      if (!t?.length) { entry.via = "unmapped UI file"; full(`${c.file}: not executed by any test in the impact map`); continue; }
      entry.via = "UI coverage"; entry.tests = t; t.forEach((x) => tests.add(x));
      continue;
    }
    if (/^apps\/(admin|portal)\//.test(c.file)) {
      // css, assets: every test that touched the app
      const app = c.file.split("/")[1];
      const t = [...new Set(Object.entries(map.files).filter(([f]) => f.startsWith(`apps/${app}/`)).flatMap(([, v]) => v))];
      entry.via = `${app} app asset`; entry.tests = t; t.forEach((x) => tests.add(x));
      continue;
    }
    if (isServerEntry(c.file)) {
      const server = c.file.split("/")[1];
      if (c.status === "A" || c.status === "D") { entry.via = "server entry added/removed"; full(`${c.file} ${c.status}`); continue; }
      const hs = await hunks(base, c.file, !committed);
      if (hs.some((h) => [...h.added, ...h.removed].some((l) => SCHEMA_RE.test(l)))) { entry.via = "schema change"; full(`${c.file}: schema change`); continue; }
      const oldSrc = (await fileAt(mb, c.file)) ?? "";
      const newSrc = committed ? (await fileAt("HEAD", c.file)) ?? "" : fs.readFileSync(path.join(ROOT, c.file), "utf8");
      const oldOwner = routeOfLines(oldSrc, server), newOwner = routeOfLines(newSrc, server);
      const routes = new Set<string>();
      let shared = false;
      for (const h of hs) {
        const owners = [
          ...h.removedLines.map((l) => oldOwner[l]),
          ...h.addedLines.map((l) => newOwner[l]),
          // pure deletion/insertion: attribute to the route around the insertion point
          ...(h.oldLines === 0 ? [oldOwner[h.oldStart] ?? null] : []),
        ];
        for (const o of owners) o ? routes.add(o) : (shared = true);
      }
      entry.routes = [...routes];
      if (shared) {
        const t = [...new Set(Object.entries(map.routes).filter(([r]) => r.startsWith(`${server} `)).flatMap(([, v]) => v))];
        entry.via = `${server} shared code (outside a route handler)`; entry.tests = t; t.forEach((x) => tests.add(x));
      } else {
        const t = [...new Set([...routes].flatMap((r) => map.routes[r] ?? []))];
        entry.via = `${server} routes`; entry.tests = t; t.forEach((x) => tests.add(x));
      }
      continue;
    }
    entry.via = "unknown path"; full(`${c.file}: no rule maps it to tests`);
  }

  if (sel.mode === "full") {
    sel.tests = map ? Object.keys(map.tests) : [];
    sel.files = [];
  } else {
    if (tests.size || specFiles.size) sel.mode = "impacted";
    sel.tests = [...tests].sort();
    const files = new Set([...specFiles, ...sel.tests.map((id) => map!.tests[id]?.file ?? id.split("::")[0])]);
    // a mapped test whose spec file no longer exists was deleted in this change
    sel.files = [...files].filter((f) => fs.existsSync(path.join(ROOT, f))).sort();
  }
  return sel;
}

if (import.meta.main) {
  const sel = await select();
  if (flag("json")) console.log(JSON.stringify(sel, null, 2));
  else {
    console.log(`base: ${sel.base}  selection: ${sel.mode}${sel.mode === "full" ? ` (${sel.reasons.join("; ")})` : ""}`);
    for (const c of sel.changes) console.log(`  ${c.status} ${c.file}  -> ${c.via}${c.routes?.length ? ` [${c.routes.join(", ")}]` : ""}${c.tests.length ? ` (${c.tests.length} tests)` : ""}`);
    if (sel.mode === "impacted") console.log(`run: ${sel.files.join(" ")}`);
    if (sel.mode === "none") console.log("no e2e tests impacted");
  }
  if (arg("out")) fs.writeFileSync(path.resolve(ROOT, arg("out")!), JSON.stringify(sel, null, 2));
  if (flag("run") && sel.mode !== "none") {
    const extra = process.argv.includes("--") ? process.argv.slice(process.argv.indexOf("--") + 1) : [];
    const files = sel.mode === "full" ? [] : sel.files.map((f) => path.relative("e2e", f));
    const r = await $`npx playwright test ${files} ${extra}`.cwd(path.join(ROOT, "e2e")).nothrow();
    process.exit(r.exitCode);
  }
}
