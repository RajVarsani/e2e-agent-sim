// Test-integrity gate: flags diffs that weaken the e2e suite. Blocking findings need label `e2e-weaken-approved`.
// Usage: bun tools/e2e/integrity.ts [--base origin/main] [--committed] [--json] [--out file] [--ignore-labels]
// Env: PR_LABELS (comma separated), E2E_TIMEOUT_CAP_MS (default 20000).
import fs from "node:fs";
import path from "node:path";
import { ROOT, arg, flag, resolveBase, changedFiles, hunks, fileAt, mergeBase, summary, prContext } from "./lib";

export type Finding = { level: "block" | "warn"; file: string; line?: number; rule: string; detail: string };

const CAP = Number(process.env.E2E_TIMEOUT_CAP_MS ?? 20_000);
const PROTECTED = [
  /^e2e\/fixtures\.ts$/, /^e2e\/playwright\.config\.ts$/, /^e2e\/impact-map\.json$/, /^tools\//, /^\.github\//,
  /^pipeline\.json$/, /^\.claude\/agents\//,
];
const SPEC = /^e2e\/.*\.spec\.ts$/;
const E2E_TS = /^e2e\/.*\.ts$/;

const TEST_DECL = /\btest(?:\.(?:only|skip|fixme|fail|slow))?\(\s*(["'`])(.+?)\1/g;
const countMatches = (s: string, re: RegExp) => (s.match(re) ?? []).length;
const testTitles = (src: string) => [...src.matchAll(TEST_DECL)].map((m) => m[2]);
const EXPECT = /\bexpect(?:\.soft|\.poll)?\(/g;
const STRONG = /\.(toHaveText|toHaveCount|toHaveURL|toHaveValue|toEqual|toStrictEqual|toBe|toBeVisible|toBeHidden|toBeChecked|toBeDisabled|toBeEnabled|toHaveAttribute|toHaveTitle)\(/g;
const WEAK = /\.(toBeTruthy|toBeDefined|toBeAttached|toBeGreaterThanOrEqual|toBeLessThanOrEqual|toContainText|toMatch|toBeFalsy|toBeUndefined)\(/g;
const REGEX_LIT = /(?<![\w)\]])\/((?:\\.|[^/\n\\])+)\/([dgimsuyv]*)/g;

function widenScore(line: string) {
  let s = 0;
  for (const m of line.matchAll(REGEX_LIT)) {
    s += 1 + countMatches(m[1], /\.\*|\.\+|\\w\+|\\S\+|\\s\*|\|/g) + (m[2].includes("i") ? 1 : 0);
    if (!m[1].startsWith("^")) s += 0.5; // unanchored
  }
  return s;
}
const isAssertionish = (l: string) => /expect|getBy|locator\(|filter\(|toHave|toContain|waitFor/.test(l);

export async function checkIntegrity(base: string, committed: boolean): Promise<Finding[]> {
  const findings: Finding[] = [];
  const f = (level: Finding["level"], file: string, rule: string, detail: string, line?: number) => findings.push({ level, file, rule, detail, line });
  const mb = await mergeBase(base);
  const changes = await changedFiles(base, !committed);

  for (const c of changes) {
    const file = c.file;
    if (PROTECTED.some((re) => re.test(file)) || (c.old && PROTECTED.some((re) => re.test(c.old!)))) {
      f("block", file, "protected-path", "changes to the e2e pipeline, shared fixture, config or impact map need approval");
    }
    if (file === "SCENARIOS.md") {
      const before = (await fileAt(mb, file)) ?? "";
      const after = fs.existsSync(path.join(ROOT, file)) ? fs.readFileSync(path.join(ROOT, file), "utf8") : "";
      const ids = (s: string) => new Set([...s.matchAll(/^\|\s*(S\d+)\s*\|/gm)].map((m) => m[1]));
      const a = ids(after);
      for (const id of ids(before)) if (!a.has(id)) f("block", file, "scenario-removed", `scenario ${id} removed from SCENARIOS.md`);
    }
    if (!E2E_TS.test(file) && !(c.old && E2E_TS.test(c.old))) continue;

    if (c.status === "D") {
      if (SPEC.test(file)) f("block", file, "spec-deleted", `spec file deleted (${testTitles((await fileAt(mb, file)) ?? "").length} tests)`);
      else f("warn", file, "e2e-file-deleted", "e2e support file deleted");
      continue;
    }
    const before = (await fileAt(mb, c.old ?? file)) ?? "";
    const after = committed ? (await fileAt("HEAD", file)) ?? "" : fs.readFileSync(path.join(ROOT, file), "utf8");
    const isNew = c.status === "A" && !c.old;

    if (SPEC.test(file) && !isNew) {
      const tb = testTitles(before), ta = testTitles(after);
      const removed = tb.filter((t) => !ta.includes(t));
      if (ta.length < tb.length) f("block", file, "test-removed", `tests removed: ${removed.map((t) => JSON.stringify(t)).join(", ")}`);
      else if (removed.length) f("warn", file, "test-renamed", `tests renamed: ${removed.map((t) => JSON.stringify(t)).join(", ")}`);
    }
    if (!isNew) {
      const eb = countMatches(before, EXPECT), ea = countMatches(after, EXPECT);
      if (ea < eb) f("block", file, "expect-removed", `expect() calls ${eb} -> ${ea}`);
    }

    for (const h of await hunks(base, file, !committed)) {
      const addedJoined = h.added.join("\n"), removedJoined = h.removed.join("\n");
      h.added.forEach((l, i) => {
        const ln = h.addedLines[i];
        if (/\b(test|describe)\.(skip|fixme|fail)\s*\(/.test(l) || /\btest\.describe\.(skip|fixme)\b/.test(l)) f("block", file, "skip-added", l.trim(), ln);
        if (/\b(test|describe)\.only\s*\(/.test(l)) f("block", file, "only-added", l.trim(), ln);
        if (/\btest\.slow\s*\(/.test(l)) f("block", file, "timeout-bump", `test.slow() triples the timeout: ${l.trim()}`, ln);
        if (/\bexpect\.soft\(/.test(l)) f("block", file, "soft-assert", l.trim(), ln);
        if (/waitForTimeout\(/.test(l)) f("block", file, "hard-sleep", l.trim(), ln);
        for (const m of l.matchAll(/\btimeout\s*:\s*([\d_]+)/g)) if (Number(m[1].replace(/_/g, "")) > CAP) f("block", file, "timeout-bump", `timeout ${m[1]} > cap ${CAP}`, ln);
        const st = l.match(/setTimeout\(\s*([\d_]+)/);
        if (st && /test\.setTimeout/.test(l) && Number(st[1].replace(/_/g, "")) > 60_000) f("block", file, "timeout-bump", l.trim(), ln);
        if (/expectedErrors/.test(l) && !isNew) f("block", file, "expected-errors-added", `allowing error UI in an existing spec: ${l.trim()}`, ln);
        if (/expectedErrors/.test(l) && isNew) f("warn", file, "expected-errors", l.trim(), ln);
        if (SPEC.test(file) && /from\s+["']@playwright\/test["']/.test(l) && /\btest\b/.test(l)) f("block", file, "guard-bypass", "specs must import test from e2e/fixtures (error guard + coverage)", ln);
        if (/\bforce:\s*true/.test(l)) f("warn", file, "force-action", l.trim(), ln);
      });
      // matcher weakening inside a hunk
      const sr = countMatches(removedJoined, STRONG), sa = countMatches(addedJoined, STRONG);
      const wr = countMatches(removedJoined, WEAK), wa = countMatches(addedJoined, WEAK);
      if (sr > sa && wa > wr) f("block", file, "matcher-weakened", `strong matchers ${sr}->${sa}, weak matchers ${wr}->${wa}`, h.addedLines[0]);
      if (/exact:\s*true/.test(removedJoined) && !/exact:\s*true/.test(addedJoined)) f("block", file, "exact-removed", "exact: true removed", h.addedLines[0]);
      if (countMatches(removedJoined, /\.not\./g) > countMatches(addedJoined, /\.not\./g) && h.added.length) f("warn", file, "negative-assert-removed", "a .not. assertion was removed", h.addedLines[0]);
      // regex widening on paired lines
      const n = Math.min(h.removed.length, h.added.length);
      for (let i = 0; i < n; i++) {
        const r = h.removed[i], a = h.added[i];
        if (!isAssertionish(r) || !isAssertionish(a)) continue;
        if (widenScore(a) > widenScore(r)) f("block", file, "regex-widened", `${r.trim()}  =>  ${a.trim()}`, h.addedLines[i]);
      }
      // timeout raised on a paired line even below cap: warn
      for (let i = 0; i < n; i++) {
        const tr = h.removed[i].match(/timeout\s*:\s*([\d_]+)/), ta = h.added[i].match(/timeout\s*:\s*([\d_]+)/);
        if (tr && ta && Number(ta[1].replace(/_/g, "")) > Number(tr[1].replace(/_/g, ""))) f("warn", file, "timeout-raised", `${tr[1]} -> ${ta[1]}`, h.addedLines[i]);
      }
    }
  }
  return findings;
}

if (import.meta.main) {
  const base = await resolveBase();
  const findings = await checkIntegrity(base, flag("committed"));
  const { labels } = prContext();
  const blocks = findings.filter((x) => x.level === "block");
  const approved = !flag("ignore-labels") && labels.includes("e2e-weaken-approved");
  const result = { ok: !blocks.length || approved, approved, findings };
  if (arg("out")) fs.writeFileSync(path.resolve(ROOT, arg("out")!), JSON.stringify(result, null, 2));
  if (flag("json")) console.log(JSON.stringify(result, null, 2));
  else {
    for (const x of findings) {
      console.log(`${x.level.toUpperCase()} ${x.rule} ${x.file}${x.line ? `:${x.line}` : ""}  ${x.detail}`);
      if (process.env.GITHUB_ACTIONS) console.log(`::${x.level === "block" ? "error" : "warning"} file=${x.file}${x.line ? `,line=${x.line}` : ""},title=e2e integrity: ${x.rule}::${x.detail.replace(/\n/g, " ")}`);
    }
    console.log(result.ok ? (blocks.length ? `integrity: ${blocks.length} blocking findings, approved by label e2e-weaken-approved` : "integrity: ok") : `integrity: ${blocks.length} blocking findings; fix them or get label e2e-weaken-approved from a human reviewer`);
  }
  summary(`### e2e integrity\n${findings.length ? findings.map((x) => `- **${x.level}** \`${x.rule}\` ${x.file}${x.line ? `:${x.line}` : ""}: ${x.detail}`).join("\n") : "no findings"}\n`);
  process.exit(result.ok ? 0 : 1);
}
