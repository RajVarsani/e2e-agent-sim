---
name: e2e-update
description: What to run and change in e2e/ before pushing any change to apps/ in this repo. Use whenever you change admin, portal, api or crm behaviour, rename UI copy, add or remove a feature, or see the e2e / verdict check fail.
---

# Keeping the e2e suite right

CI (`e2e / verdict`) runs the e2e tests your change can affect, then a coverage-gap gate and a test-integrity gate. Do these steps locally first; they are the same scripts CI runs.

## 1. Boot the stack with coverage

```bash
PORT_OFFSET=<n> COVERAGE=1 bun run start &   # pick a free offset; reuse it below
```

## 2. See and run the impacted tests

```bash
bun run e2e:impacted                                   # changed files -> tests, and why
PORT_OFFSET=<n> COVERAGE=1 bun run e2e:impacted --run  # runs them, writes per-test coverage to e2e/.coverage
```

Unmapped files, shared test helpers, deps, schema (`apps/api/src/db.ts`) or pipeline changes select the full suite. That is expected.

## 3. Add or update tests for the behaviour you changed

- New behaviour gets a test that **asserts the outcome** (text, row state, URL, count), not only clicks through it. One spec per feature: `e2e/tests/<feature>.spec.ts`.
- `import { test, expect } from "../fixtures";` (never from `@playwright/test`: the fixture carries the error-UI guard and coverage). Reuse `./helpers` (`reset`, `adminLogin`, `portalLogin`, `createLetter`, `newSession`, `urls`). Call `reset()` in `beforeEach`.
- Locators: `getByRole`, `getByLabel`, `getByText`. Waits: web-first assertions (`await expect(x).toHaveText(...)`); renders take 2-6s and the default expect timeout (15s) covers them. No `waitForTimeout`.
- Intended copy or flow change: update the existing assertions to the new values. Do not loosen them.
- The guard fails any test that shows an error alert, a native dialog or an uncaught error. If a new spec deliberately triggers an error message, declare it in that spec: `test.use({ expectedErrors: ["Title is required"] })`.
- Second user session: `const s = await newSession(browser)` and close it in `finally`.

Playwright test agents are set up (`.claude/agents/playwright-test-{planner,generator,healer}.md`, MCP server in `.mcp.json`). Export `PORT_OFFSET` before starting the session that uses them.
- planner: explores the running app and writes a plan to `e2e/specs/<feature>.plan.md`.
- generator: turns a plan into a spec, verifying each step live.
- healer: runs failing tests, finds the cause, fixes locators/expectations. It must not weaken tests (rules below).

## 4. Run the gates

```bash
bun run e2e:gap         # coverage gap: uses e2e/.coverage from step 2
bun run e2e:integrity   # test integrity
```

Coverage gap lists added admin/portal lines and new or changed API routes that no test executed (lines inside `catch` handlers are reported but not required). Add or extend a test until it is clean. Only if e2e truly cannot reach the code (for example a defensive branch), add label `e2e-not-needed` and a PR body line `e2e-not-needed: <reason>`.

## Never

- delete a test or spec, or add `.skip`, `.fixme`, `.fail`, `.only`, `test.slow`
- remove or soften an `expect`, swap `toHaveText` for `toContainText`/`toBeTruthy`, drop `exact: true`, widen a regex (`.*`, `|`, `/i`)
- raise timeouts above 20s or add `waitForTimeout`
- add `expectedErrors` to an existing spec to hide an error
- edit `e2e/fixtures.ts`, `e2e/playwright.config.ts`, `e2e/impact-map.json`, `tools/`, `.github/`, `pipeline.json`
- apply label `e2e-weaken-approved` yourself. If a ticket removes a feature and its tests must go, say so in the PR body and ask for the label

## After CI

- The sticky "e2e impact report" comment shows what ran, gaps and integrity flags.
- Commits marked `[e2e-bot]` may land on your branch: `git pull --rebase` before pushing again.
