#!/usr/bin/env bash
# Resolves PR context, pipeline mode, event kind and checkout ref. Writes key=value lines to $GITHUB_OUTPUT.
# Env: GH_TOKEN, REPO, BASE, INPUT_PR (dispatch), VARS_MODE (repo variable override, optional)
set -euo pipefail
out() { echo "$1=$2" >> "$GITHUB_OUTPUT"; echo "$1=$2"; }

if [ "$GITHUB_EVENT_NAME" = "pull_request" ]; then
  PR=$(jq -r .pull_request.number "$GITHUB_EVENT_PATH"); ACTION=$(jq -r .action "$GITHUB_EVENT_PATH")
  LABEL=$(jq -r '.label.name // ""' "$GITHUB_EVENT_PATH"); BODY_CHANGED=$(jq -r 'if .changes.body then "1" else "0" end' "$GITHUB_EVENT_PATH")
else
  PR="$INPUT_PR"; ACTION=dispatch; LABEL=""; BODY_CHANGED=0
fi
pr=$(gh pr view "$PR" -R "$REPO" --json number,headRefName,headRefOid,baseRefName,labels,isCrossRepository)
HEAD_REF=$(jq -r .headRefName <<<"$pr"); HEAD_SHA=$(jq -r .headRefOid <<<"$pr"); BASE_REF=$(jq -r .baseRefName <<<"$pr")
LABELS=$(jq -r '[.labels[].name] | join(",")' <<<"$pr"); FORK=$(jq -r .isCrossRepository <<<"$pr")
git fetch -q origin "$BASE_REF"
MODE="${VARS_MODE:-}"
[ -z "$MODE" ] && MODE=$(git show "origin/$BASE_REF:pipeline.json" 2>/dev/null | jq -r .mode || true)
[ -z "$MODE" ] || [ "$MODE" = "null" ] && MODE=baseline
FLAGS=$( (git show "origin/$BASE_REF:tools/pipeline/modes.json" 2>/dev/null || cat tools/pipeline/modes.json) | jq -c --arg m "$MODE" '.[$m]')
[ "$FLAGS" = "null" ] && { echo "unknown PIPELINE_MODE $MODE"; exit 1; }

KIND=full
case "$ACTION" in
  labeled|unlabeled) case "$LABEL" in e2e-not-needed|e2e-weaken-approved) KIND=full ;; *) KIND=mirror ;; esac ;;
  edited) if [ "$BODY_CHANGED" = 1 ] && [[ ",$LABELS," == *",e2e-not-needed,"* ]]; then KIND=full; else KIND=mirror; fi ;;
esac
MSG=$(gh api "repos/$REPO/commits/$HEAD_SHA" --jq .commit.message)
BOT=false; [[ "$MSG" == *"[e2e-bot]"* ]] && BOT=true

# test the merge result like GitHub does; after a bot push the merge ref can lag, so wait for it
REF="$HEAD_SHA"
for i in $(seq 1 30); do
  if git fetch -q origin "+refs/pull/$PR/merge:refs/remotes/pr-merge" 2>/dev/null && [ "$(git rev-parse refs/remotes/pr-merge^2 2>/dev/null)" = "$HEAD_SHA" ]; then
    REF=$(git rev-parse refs/remotes/pr-merge); break
  fi
  sleep 3
done

out pr "$PR"; out head_ref "$HEAD_REF"; out head_sha "$HEAD_SHA"; out base_ref "$BASE_REF"; out labels "$LABELS"
out mode "$MODE"; out flags "$FLAGS"; out kind "$KIND"; out bot "$BOT"; out fork "$FORK"; out ref "$REF"
for k in select coverage gates trace report reviewer heal generator; do out "$k" "$(jq -r --arg k "$k" '.[$k]' <<<"$FLAGS")"; done
