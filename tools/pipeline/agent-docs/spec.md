
## e2e tests (spec-driven)

`SCENARIOS.md` is the source of truth for user-visible behaviour. Load the `e2e-update` skill (`.claude/skills/e2e-update/SKILL.md`) for the exact steps.

- Any change to user-visible behaviour updates `SCENARIOS.md`: edit the row it changes or add a new row with the next id (`S7`, `S8`, ...). Never remove a row unless the behaviour is removed; that needs human approval.
- Every test title starts with the scenario id it covers (`"S7 Admin deletes a letter"`), and every scenario has at least one test. CI fails otherwise (traceability gate).
- CI runs the full suite. A generator agent writes or updates tests for scenarios you add or change and pushes them as `[e2e-bot]`: run `git pull --rebase` before you push again. Writing the tests yourself is faster and cheaper.
