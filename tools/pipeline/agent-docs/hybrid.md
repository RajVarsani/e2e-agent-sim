
## e2e tests (read before you push)

CI runs only the e2e tests your change can affect, then two gates. Load the `e2e-update` skill (`.claude/skills/e2e-update/SKILL.md`) for the exact steps.

| Gate | Fails when | Fix |
|---|---|---|
| impacted e2e | a selected test fails | fix the app, or update the test to the new intended behaviour |
| coverage gap | lines you added in admin/portal, or API routes you added/changed, are not executed by any e2e test | add or extend a test that exercises them |
| integrity | tests deleted, `.skip`/`.fixme`/`.only`, expects removed or softened, regexes widened, timeouts above 20s, `expectedErrors` added to an existing spec, protected files edited | undo the weakening; a human may approve with a label |

Before pushing: `PORT_OFFSET=<n> COVERAGE=1 bun run e2e:impacted --run`, then `bun run e2e:gap` and `bun run e2e:integrity`. A sticky PR comment shows the impact report. After the gates, an AI reviewer checks that new behaviour is asserted, not only executed. If impacted tests fail, an AI healer may push a test fix as `[e2e-bot]`: run `git pull --rebase` before you push again.
