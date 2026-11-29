#!/usr/bin/env bash
set -euo pipefail

REPO="/Users/mberguer/.gemini/antigravity/scratch/local-multiagent-bench"
LMS="/Users/mberguer/.lmstudio/bin/lms"
ORCH="$REPO/scripts/local_orchestrator.py"
PROMPT="$REPO/PROMPT.md"

# Preserve OpenCode Qwen3.8 run separately if present
if [ -d "$REPO/apps/qwen3.8-35b-a3b" ] && [ ! -d "$REPO/apps/qwen3.8-35b-a3b-opencode" ]; then
  mv "$REPO/apps/qwen3.8-35b-a3b" "$REPO/apps/qwen3.8-35b-a3b-opencode"
fi

echo "=========================================="
echo "1/3: FLINT (temp=0.6, llama.cpp 2.83.0)"
echo "=========================================="
"$LMS" unload --all || true
"$LMS" load flint -c 131072 --parallel 4 --gpu max -y
rm -rf "$REPO/apps/flint" && mkdir -p "$REPO/apps/flint"
python3 "$ORCH" \
  --api-url http://127.0.0.1:1234/v1 \
  --model flint \
  --dir "$REPO/apps/flint" \
  --prompt-file "$PROMPT" \
  --temperature 0.6 \
  --max-tokens 8192 \
  --out-json "$REPO/results/run_flint.json" || true

echo "=========================================="
echo "2/3: QWEN3.8-35B-A3B-DISTILL (temp=0.3)"
echo "=========================================="
"$LMS" unload --all || true
"$LMS" load qwen3.8-35b-a3b-distill -c 131072 --parallel 4 --gpu max -y
rm -rf "$REPO/apps/qwen3.8-35b-a3b" && mkdir -p "$REPO/apps/qwen3.8-35b-a3b"
python3 "$ORCH" \
  --api-url http://127.0.0.1:1234/v1 \
  --model qwen3.8-35b-a3b-distill \
  --dir "$REPO/apps/qwen3.8-35b-a3b" \
  --prompt-file "$PROMPT" \
  --temperature 0.3 \
  --max-tokens 8192 \
  --out-json "$REPO/results/run_qwen35.json" || true

echo "=========================================="
echo "3/3: INKLING-2-MINI-MLX (temp=1.0, low)"
echo "=========================================="
"$LMS" unload --all || true
"$LMS" load inkling-2-mini-mlx -c 131072 --parallel 4 --gpu max -y

# Start Inkling proxy temporarily for this run
INKLING_REASONING_EFFORT=low python3 "$REPO/scripts/inkling_proxy.py" > "$REPO/results/inkling_proxy.log" 2>&1 &
PROXY_PID=$!
trap 'kill $PROXY_PID 2>/dev/null || true' EXIT
sleep 2

rm -rf "$REPO/apps/inkling-2-mini" && mkdir -p "$REPO/apps/inkling-2-mini"
python3 "$ORCH" \
  --api-url http://127.0.0.1:1235/v1 \
  --model inkling-2-mini-mlx \
  --dir "$REPO/apps/inkling-2-mini" \
  --prompt-file "$PROMPT" \
  --temperature 1.0 \
  --max-tokens 8192 \
  --reasoning-effort low \
  --out-json "$REPO/results/run_inkling.json" || true

kill "$PROXY_PID" 2>/dev/null || true
echo "=== ALL 3 FAIR BENCHMARK RUNS COMPLETE ==="
