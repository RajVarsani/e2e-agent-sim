// Shared test fixture. Every spec imports { test, expect } from here, never from @playwright/test.
// 1. Guard: any role=alert/alertdialog text, native dialog or uncaught page error fails the test,
//    unless the test lists it in `expectedErrors` (test.use({ expectedErrors: [...] })).
// 2. COVERAGE=1: per-test UI coverage (istanbul counters, also across navigations via sendBeacon)
//    and API/CRM routes hit, written to e2e/.coverage/<test>.json for tools/e2e.
import { test as base, expect, type Browser, type BrowserContext } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const COVERAGE = process.env.COVERAGE === "1";
const OUT = process.env.E2E_COVERAGE_DIR ?? path.join(here, ".coverage");
const off = Number(process.env.PORT_OFFSET ?? 0);
const servers = { api: `http://127.0.0.1:${5100 + off}`, crm: `http://127.0.0.1:${5103 + off}` };

type GuardEvent = { kind: "alert" | "dialog" | "pageerror"; text: string; url?: string };
// per file: markers[i] = source line of statement/function/branch-arm i; hits = indices with count > 0
type FileCov = { lines: number[]; hits: number[] };
type CovPayload = Record<string, FileCov>;

// Runs in the page. Compacts window.__coverage__ to marker lines + hit indices. Istanbul positions are
// in Vite's transformed code, so each marker is remapped to the original source line via inputSourceMap.
const compactSrc = `() => {
  const c = window.__coverage__; if (!c) return {};
  const B = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const decode = (m) => { const out = []; let sl = 0, s = 0, sc = 0;
    for (const ls of m.split(";")) { const segs = []; let gc = 0;
      if (ls) for (const seg of ls.split(",")) { const v = []; let sh = 0, val = 0;
        for (const ch of seg) { let d = B.indexOf(ch); const cont = d & 32; d &= 31; val += d << sh;
          if (cont) sh += 5; else { const neg = val & 1; val >>>= 1; v.push(neg ? -val : val); val = 0; sh = 0; } }
        gc += v[0]; if (v.length >= 4) { s += v[1]; sl += v[2]; sc += v[3]; segs.push([gc, sl + 1]); } }
      out.push(segs); }
    return out; };
  const cache = (window.__e2eMaps = window.__e2eMaps || {});
  const out = {};
  for (const [p, f] of Object.entries(c)) {
    const sm = f.inputSourceMap && f.inputSourceMap.mappings;
    const segs = sm ? (cache[p] = cache[p] || decode(sm)) : null;
    const orig = (pos) => { if (!segs) return pos.line; const row = segs[pos.line - 1] || [];
      let best = null; for (const sg of row) { if (sg[0] <= pos.column) best = sg; else break; }
      if (!best && row.length) best = row[0]; return best ? best[1] : null; };
    const lines = [], hits = [];
    const add = (pos, n) => { const l = orig(pos); if (l == null) return; if (n > 0) hits.push(lines.length); lines.push(l); };
    for (const [id, loc] of Object.entries(f.statementMap)) add(loc.start, f.s[id]);
    for (const [id, fn] of Object.entries(f.fnMap)) add((fn.decl || fn.loc).start, f.f[id]);
    for (const [id, br] of Object.entries(f.branchMap)) br.locations.forEach((loc, i) => { if (loc && loc.start && loc.start.line) add(loc.start, f.b[id][i]); });
    out[p] = { lines, hits };
  }
  return out;
}`;

const initScript = (beaconUrl: string | null) => `(() => {
  const seen = new Set();
  const scan = () => {
    for (const el of document.querySelectorAll('[role="alert"],[role="alertdialog"]')) {
      const t = (el.textContent || "").trim();
      if (t && !seen.has(t)) { seen.add(t); window.__e2eReport && window.__e2eReport({ kind: "alert", text: t, url: location.href }); }
    }
  };
  const start = () => { scan(); new MutationObserver(scan).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["role"] }); };
  if (document.documentElement) start(); else document.addEventListener("DOMContentLoaded", start);
  ${beaconUrl ? `addEventListener("pagehide", () => { try { const d = (${compactSrc})(); if (Object.keys(d).length) navigator.sendBeacon(${JSON.stringify(beaconUrl)}, JSON.stringify(d)); } catch {} });` : ""}
})();`;

function mergeCov(into: CovPayload, add: CovPayload) {
  for (const [abs, f] of Object.entries(add)) {
    const rel = path.relative(repoRoot, abs);
    const cur = into[rel];
    if (!cur) into[rel] = { lines: f.lines, hits: [...f.hits] };
    else cur.hits = [...new Set([...cur.hits, ...f.hits])].sort((a, b) => a - b);
  }
}

type Collector = { url: string; take: (key: string) => CovPayload[] };

export const test = base.extend<
  { expectedErrors: (string | RegExp)[]; _e2e: { track: (c: BrowserContext) => Promise<void>; collect: (c: BrowserContext) => Promise<void> } },
  { _collector: Collector | null }
>({
  expectedErrors: [[], { option: true }],

  _collector: [async ({}, use) => {
    if (!COVERAGE) return use(null);
    const store = new Map<string, CovPayload[]>();
    const server = http.createServer((req, res) => {
      const key = new URL(req.url ?? "/", "http://x").searchParams.get("k") ?? "";
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        try { (store.get(key) ?? store.set(key, []).get(key)!).push(JSON.parse(body)); } catch {}
        res.writeHead(204, { "Access-Control-Allow-Origin": "*" }).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    await use({ url: `http://127.0.0.1:${port}/cov`, take: (k) => { const v = store.get(k) ?? []; store.delete(k); return v; } });
    server.close();
  }, { scope: "worker" }],

  _e2e: [async ({ browser, _collector, expectedErrors }, use, testInfo) => {
    const events: GuardEvent[] = [];
    const cov: CovPayload = {};
    const contexts = new Set<BrowserContext>();
    const key = testInfo.testId;
    const beacon = _collector ? `${_collector.url}?k=${encodeURIComponent(key)}` : null;
    if (COVERAGE) for (const b of Object.values(servers)) await fetch(`${b}/test/routes?drain=1`).catch(() => {});

    const collect = async (ctx: BrowserContext) => {
      if (!COVERAGE) return;
      for (const p of ctx.pages()) {
        if (p.isClosed()) continue;
        try { mergeCov(cov, await p.evaluate(`(${compactSrc})()`) as CovPayload); } catch {}
      }
    };
    const track = async (ctx: BrowserContext) => {
      if (contexts.has(ctx)) return;
      contexts.add(ctx);
      await ctx.exposeBinding("__e2eReport", (_src, ev: GuardEvent) => { events.push(ev); });
      await ctx.addInitScript({ content: initScript(beacon) });
      ctx.on("dialog", (d) => { events.push({ kind: "dialog", text: `${d.type()}: ${d.message()}` }); d.dismiss().catch(() => {}); });
      ctx.on("weberror", (e) => events.push({ kind: "pageerror", text: e.error().message }));
      const close = ctx.close.bind(ctx);
      ctx.close = async (...a: Parameters<BrowserContext["close"]>) => { await collect(ctx); return close(...a); };
    };

    // contexts opened by the test itself (second sessions) get the same guard and coverage
    const origNewContext = browser.newContext.bind(browser);
    (browser as Browser).newContext = async (...a: Parameters<Browser["newContext"]>) => {
      const ctx = await origNewContext(...a);
      await track(ctx);
      return ctx;
    };

    await use({ track, collect });

    browser.newContext = origNewContext;
    for (const ctx of contexts) await collect(ctx).catch(() => {});

    if (COVERAGE) {
      await new Promise((r) => setTimeout(r, 300)); // let pagehide beacons land
      for (const p of _collector!.take(key)) mergeCov(cov, p);
      const routes: string[] = [];
      const allRoutes: Record<string, string[]> = {};
      for (const [name, base] of Object.entries(servers)) {
        try {
          const r = (await (await fetch(`${base}/test/routes?drain=1`)).json()) as { all: string[]; hit: string[] };
          routes.push(...r.hit.map((h) => `${name} ${h}`));
          allRoutes[name] = r.all;
        } catch {}
      }
      fs.mkdirSync(OUT, { recursive: true });
      const file = path.relative(repoRoot, testInfo.file);
      const record = {
        id: `${file}::${testInfo.titlePath.slice(1).join(" > ")}`,
        file, title: testInfo.title, status: testInfo.status, retry: testInfo.retry,
        durationMs: testInfo.duration, ui: cov, routes: [...new Set(routes)].sort(), allRoutes,
      };
      fs.writeFileSync(path.join(OUT, `${key}-r${testInfo.retry}.json`), JSON.stringify(record));
    }

    const allowed = (t: string) => expectedErrors.some((e) => (typeof e === "string" ? t.includes(e) : e.test(t)));
    const unexpected = events.filter((e) => !allowed(e.text));
    if (unexpected.length) {
      const msg = unexpected.map((e) => `  [${e.kind}] ${e.text}${e.url ? ` (${e.url})` : ""}`).join("\n");
      if (testInfo.status === testInfo.expectedStatus) throw new Error(`Unexpected error UI during test (e2e guard):\n${msg}`);
      testInfo.annotations.push({ type: "e2e-guard", description: msg });
    }
  }, { auto: true }],

  context: async ({ context, _e2e }, use) => {
    await _e2e.track(context);
    await use(context);
    await _e2e.collect(context);
  },
});

export { expect };
