# e2e-agent-sim for agents

Letters platform: four apps on four origins. api (Hono + sqlite, async render worker), admin and portal (Vite + React), crm (fake OAuth third party).

| Task | Command |
|---|---|
| Install | `bun install` (then `cd e2e && npx playwright install chromium` once) |
| Boot all four apps | `bun run start` (TEST_MODE=1). Use `PORT_OFFSET=<n>` if ports 5100-5103 are taken; every URL follows it |
| Reset data | `bun run reset` |
| Typecheck | `bun run typecheck` |
| Run all e2e tests | `PORT_OFFSET=<n> bun run e2e` (stack must be running with the same offset) |

Logins: admin `admin@example.test` / `admin-pass-1`; portal `alice@example.test` / `alice-pass-1`, `bob@example.test` / `bob-pass-1`; crm `crm.user@example.test` / `crm-pass-1`. Test hooks: `POST /test/reset`, `POST /test/seed`, `?forceFail=1` on the admin URL.

Work on a branch, one PR per ticket, into `main`. The required check is `e2e / verdict`.

## e2e tests (read before you push)

CI runs only the e2e tests your change can affect, then two gates. Load the `e2e-update` skill (`.claude/skills/e2e-update/SKILL.md`) for the exact steps.

| Gate | Fails when | Fix |
|---|---|---|
| impacted e2e | a selected test fails | fix the app, or update the test to the new intended behaviour |
| coverage gap | lines you added in admin/portal, or API routes you added/changed, are not executed by any e2e test | add or extend a test that exercises them |
| integrity | tests deleted, `.skip`/`.fixme`/`.only`, expects removed or softened, regexes widened, timeouts above 20s, `expectedErrors` added to an existing spec, protected files edited | undo the weakening; a human may approve with a label |

Before pushing: `PORT_OFFSET=<n> COVERAGE=1 bun run e2e:impacted --run`, then `bun run e2e:gap` and `bun run e2e:integrity`. A sticky PR comment shows the impact report. After the gates, an AI reviewer checks that new behaviour is asserted, not only executed. If impacted tests fail, an AI healer may push a test fix as `[e2e-bot]`: run `git pull --rebase` before you push again.
