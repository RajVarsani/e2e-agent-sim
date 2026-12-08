---
name: e2e-update
description: How to keep SCENARIOS.md and the e2e tests in sync before pushing any change to apps/ in this repo. Use whenever you change admin, portal, api or crm behaviour, rename UI copy, add or remove a feature, or see the e2e / verdict check fail.
---

# Spec-driven e2e

`SCENARIOS.md` is the source of truth. CI (`e2e / verdict`) runs the full suite plus a traceability gate: each scenario id has a test, each test title names an existing id.

1. Update `SCENARIOS.md` in the same PR as the behaviour change: edit the affected row (steps and assertion) or add a row with the next free id. Keep the table format `| id | name | steps | assertion |`.
2. Write or update the tests: test title starts with the id (`test("S7 Admin bulk-publishes drafts", ...)`), `import { test, expect } from "../fixtures"`, helpers from `./helpers`, role/label/text locators, web-first assertions, `reset()` in `beforeEach`. Assert the outcome named in the scenario's assertion column.
3. Run locally: `PORT_OFFSET=<n> bun run start &`, then `PORT_OFFSET=<n> bun run e2e` and `bun run e2e:trace`.
4. If you skip step 2, a generator agent writes tests for the changed scenarios in CI and pushes them as `[e2e-bot]` (`git pull --rebase` afterwards). It is slower and costs more.

Playwright agents (`.claude/agents/playwright-test-{planner,generator,healer}.md`, MCP in `.mcp.json`) can draft plans and tests from a scenario row; export `PORT_OFFSET` first.

Never delete tests or scenario rows for behaviour that still exists, add `.skip`/`.fixme`/`.only`, remove or soften expects, or raise timeouts. Removing a feature's scenario needs human approval (label `e2e-weaken-approved`, never applied by you).
