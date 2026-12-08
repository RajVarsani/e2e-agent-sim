#!/usr/bin/env bash
# Boots api, crm, admin, portal (TEST_MODE=1). COVERAGE=1 instruments the UIs. Logs to stack.log.
set -euo pipefail
nohup bun run start > stack.log 2>&1 &
for p in 5100 5101 5102 5103; do
  timeout 120 bash -c "until curl -s -o /dev/null http://127.0.0.1:$p/; do sleep 1; done" || { tail -50 stack.log; exit 1; }
done
# warm the Vite dev servers so the first test does not pay the transform cost
curl -s -o /dev/null http://admin.localhost:5101/src/main.tsx || true
curl -s -o /dev/null http://portal.localhost:5102/src/main.tsx || true
echo "stack up"
