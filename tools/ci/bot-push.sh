#!/usr/bin/env bash
# Validates and pushes test edits made by an AI job (heal | review | generate).
# Only e2e/tests/** and e2e/specs/** may change; the integrity gate (no label override) must pass;
# the changed specs (plus RERUN specs) must pass against the running stack. Then commit, push and
# get CI to run on the new head (approve the held pull_request run, else dispatch e2e.yml).
# Env: KIND, PR, HEAD_REF, REPO, GH_TOKEN, BASE_TOOLS (dir with base-branch tools/e2e), RERUN (spec files)
set -uo pipefail
say() { echo "$1" | tee -a bot-push.log; }
# tracked edits anywhere + new files under e2e/ (other untracked files are workflow artefacts)
changed=$( (git diff --name-only HEAD; git ls-files --others --exclude-standard e2e) | sort -u)
if [ -z "$changed" ]; then say "no file changes"; echo "pushed=false" >> "$GITHUB_OUTPUT"; exit 0; fi
discard() { say "discarded: $1"; git checkout -q -- . ; git clean -qfd e2e/tests e2e/specs; echo "pushed=false" >> "$GITHUB_OUTPUT"; echo "reason=$1" >> "$GITHUB_OUTPUT"; exit 0; }
# only e2e/tests and e2e/specs are ever committed. Anything else (claude-code-action restores .claude/
# from the base branch; an agent may touch apps/) is reverted and logged, never pushed.
other=$(grep -Ev '^e2e/(tests|specs)/' <<<"$changed" || true)
if [ -n "$other" ]; then
  say "reverted edits outside e2e/tests and e2e/specs: $(tr '\n' ' ' <<<"$other")"
  while read -r f; do [ -n "$f" ] && { git checkout -q HEAD -- "$f" 2>/dev/null || rm -f "$f"; }; done <<<"$other"
  changed=$(grep -E '^e2e/(tests|specs)/' <<<"$changed" || true)
  [ -z "$changed" ] && { say "no e2e test changes"; echo "pushed=false" >> "$GITHUB_OUTPUT"; echo "reason=no e2e test changes" >> "$GITHUB_OUTPUT"; exit 0; }
fi
if ! E2E_REPO="$PWD" bun "$BASE_TOOLS/integrity.ts" --base HEAD --ignore-labels > integrity-bot.txt 2>&1; then
  cat integrity-bot.txt | tee -a bot-push.log; discard "integrity gate rejected the $KIND edit"
fi
specs=$( (grep -E '\.spec\.ts$' <<<"$changed"; tr ' ' '\n' <<<"${RERUN:-}") | grep -v '^$' | sed 's#^e2e/##' | sort -u | tr '\n' ' ')
if [ -n "$specs" ]; then
  (cd e2e && npx playwright test $specs --reporter=line) >> bot-push.log 2>&1 || discard "edited specs still fail: $specs"
fi
git config user.name "github-actions[bot]"; git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git add e2e/tests e2e/specs
git commit -q -m "[e2e-bot] $KIND: update e2e tests for PR #$PR" || { echo "pushed=false" >> "$GITHUB_OUTPUT"; exit 0; }
if git push -q origin "HEAD:$HEAD_REF"; then
  say "pushed $(git rev-parse --short HEAD) to $HEAD_REF"
  # GitHub holds pull_request runs for bot pushes as "action_required"; approving one keeps the checks on
  # the PR. Fall back to a workflow_dispatch run if none shows up.
  sha=$(git rev-parse HEAD); approved=""
  for i in $(seq 1 12); do
    id=$(gh api "repos/$REPO/actions/runs?head_sha=$sha&event=pull_request" --jq '[.workflow_runs[] | select(.name=="e2e" and .conclusion=="action_required")][0].id // empty')
    if [ -n "$id" ] && gh api -X POST "repos/$REPO/actions/runs/$id/approve" >/dev/null 2>&1; then approved=$id; break; fi
    sleep 5
  done
  if [ -n "$approved" ]; then say "approved pull_request run $approved"
  else gh workflow run e2e.yml -R "$REPO" --ref "$HEAD_REF" -f pr="$PR" && say "re-dispatched e2e.yml"; fi
  echo "pushed=true" >> "$GITHUB_OUTPUT"
else
  say "push failed (branch moved?)"; echo "pushed=false" >> "$GITHUB_OUTPUT"; echo "reason=push failed" >> "$GITHUB_OUTPUT"
fi
