
## e2e tests

Keep the e2e tests in `e2e/` up to date with your changes. CI runs the full e2e suite on every PR. An AI reviewer checks each PR and fails it when behaviour changed without tests; it may push test commits to your branch, and a healer may push fixes for broken tests. Both commit as `[e2e-bot]`: run `git pull --rebase` before you push again.
