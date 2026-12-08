#!/usr/bin/env bash
# Extracts cost/turns/tokens of a claude-code-action run into ai-usage/<name>.json and the job summary.
# Usage: ai-usage.sh <name> <execution_file>
set -uo pipefail
mkdir -p ai-usage
f="${2:-}"
if [ -z "$f" ] || [ ! -f "$f" ]; then echo '{"cost_usd":null,"note":"no execution file"}' > "ai-usage/$1.json"; exit 0; fi
jq --arg n "$1" '[.[] | select(.type=="result")] | last | {name: $n, cost_usd: .total_cost_usd, turns: .num_turns, duration_ms: .duration_ms, is_error: .is_error, usage: .usage}' "$f" > "ai-usage/$1.json"
echo "### AI usage ($1)" >> "$GITHUB_STEP_SUMMARY"
jq -r '"cost $\(.cost_usd) | turns \(.turns) | \(.duration_ms/1000|floor)s | in \(.usage.input_tokens // 0) + cache \(.usage.cache_read_input_tokens // 0) / out \(.usage.output_tokens // 0) tokens"' "ai-usage/$1.json" >> "$GITHUB_STEP_SUMMARY"
