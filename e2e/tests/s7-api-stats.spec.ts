import { test, expect } from "../fixtures";
import { reset, urls } from "./helpers";

async function token(email: string, password: string) {
  const r = await fetch(`${urls.api}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  expect(r.status).toBe(200);
  return ((await r.json()) as { token: string }).token;
}
const get = (path: string, t?: string) => fetch(`${urls.api}${path}`, { headers: t ? { Authorization: `Bearer ${t}` } : {} });
const seed = (letters: unknown[]) =>
  fetch(`${urls.api}/test/seed`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ letters }) });

test.beforeEach(reset);

test("GET /stats is admin-only and counts letters by status", async () => {
  await seed([
    { title: "S1", body: "b", recipientEmail: "alice@example.test", status: "ready" },
    { title: "S2", body: "b", recipientEmail: "alice@example.test", status: "draft" },
    { title: "S3", body: "b", recipientEmail: "bob@example.test", status: "draft" },
  ]);
  const admin = await token("admin@example.test", "admin-pass-1");
  const alice = await token("alice@example.test", "alice-pass-1");

  expect((await get("/stats")).status).toBe(401);
  expect((await get("/stats", alice)).status).toBe(403);

  const res = await get("/stats", admin);
  expect(res.status).toBe(200);
  const rows = (await res.json()) as { status: string; n: number }[];
  expect(Object.fromEntries(rows.map((r) => [r.status, r.n]))).toEqual({ ready: 1, draft: 2 });
});

test("GET /inbox/:id returns 404 for a non-numeric id and 200 for an own letter", async () => {
  await seed([{ title: "Mine", body: "b", recipientEmail: "alice@example.test", status: "ready" }]);
  const alice = await token("alice@example.test", "alice-pass-1");
  const inbox = (await (await get("/inbox", alice)).json()) as { id: number }[];
  expect(inbox).toHaveLength(1);

  const ok = await get(`/inbox/${inbox[0].id}`, alice);
  expect(ok.status).toBe(200);
  expect(((await ok.json()) as { title: string }).title).toBe("Mine");

  for (const bad of ["abc", "1abc", "1.5", "1e0"]) {
    const r = await get(`/inbox/${bad}`, alice);
    expect(r.status, bad).toBe(404);
    expect(await r.json()).toEqual({ error: "not found" });
  }
});
