#!/usr/bin/env bash
# Round 2: Sequential Subagents (--parallel 1, 100% GPU per subagent, zero contention),
# FULL native reasoning (no artificial reasoning_effort cap), and official model-card sampling parameters.
set -euo pipefail

REPO="/Users/mberguer/.gemini/antigravity/scratch/local-multiagent-bench"
LMS="/Users/mberguer/.lmstudio/bin/lms"
ORCH="$REPO/scripts/local_orchestrator.py"
PROMPT="$REPO/PROMPT.md"

echo "============================================================"
echo "ROUND 2 (1/3): QWEN3.8-35B-A3B-DISTILL"
echo "  LM Studio: -c 65536 --parallel 1 --gpu max"
echo "  Sampling:  temp=0.6 top_p=0.95 top_k=20 min_p=0.0 presence_penalty=0.0 (official Qwen coding)"
echo "============================================================"
"$LMS" unload --all || true
"$LMS" load qwen3.8-35b-a3b-distill -c 65536 --parallel 1 --gpu max -y
rm -rf "$REPO/apps/round2-qwen3.8-35b-a3b" && mkdir -p "$REPO/apps/round2-qwen3.8-35b-a3b"
python3 "$ORCH" \
  --api-url http://127.0.0.1:1234/v1 \
  --model qwen3.8-35b-a3b-distill \
  --dir "$REPO/apps/round2-qwen3.8-35b-a3b" \
  --prompt-file "$PROMPT" \
  --mode sequential \
  --temperature 0.6 \
  --top-p 0.95 \
  --top-k 20 \
  --min-p 0.0 \
  --presence-penalty 0.0 \
  --max-tokens 16384 \
  --out-json "$REPO/results/round2_qwen35.json" || true

echo "============================================================"
echo "ROUND 2 (2/3): INKLING-2-MINI-MLX (FULL NATIVE REASONING 0.9)"
echo "  LM Studio: -c 65536 --parallel 1 --gpu max"
echo "  Sampling:  temp=1.0 top_p=1.0 top_k=0 min_p=0.0 (official Thinking Machines / Unsloth)"
echo "============================================================"
"$LMS" unload --all || true
"$LMS" load inkling-2-mini-mlx -c 65536 --parallel 1 --gpu max -y

python3 "$REPO/scripts/inkling_proxy.py" > "$REPO/results/round2_inkling_proxy.log" 2>&1 &
PROXY_PID=$!
trap 'kill $PROXY_PID 2>/dev/null || true' EXIT
sleep 2

rm -rf "$REPO/apps/round2-inkling-2-mini" && mkdir -p "$REPO/apps/round2-inkling-2-mini"
python3 "$ORCH" \
  --api-url http://127.0.0.1:1235/v1 \
  --model inkling-2-mini-mlx \
  --dir "$REPO/apps/round2-inkling-2-mini" \
  --prompt-file "$PROMPT" \
  --mode sequential \
  --temperature 1.0 \
  --top-p 1.0 \
  --top-k 0 \
  --min-p 0.0 \
  --max-tokens 16384 \
  --out-json "$REPO/results/round2_inkling.json" || true

kill "$PROXY_PID" 2>/dev/null || true

echo "============================================================"
echo "ROUND 2 (3/3): FLINT 40B A2.5B MoE"
echo "  LM Studio: -c 65536 --parallel 1 --gpu max"
echo "  Sampling:  temp=1.0 top_p=0.95 top_k=20 (official Recursive model card)"
echo "============================================================"
"$LMS" unload --all || true
"$LMS" load flint -c 65536 --parallel 1 --gpu max -y
rm -rf "$REPO/apps/round2-flint" && mkdir -p "$REPO/apps/round2-flint"
python3 "$ORCH" \
  --api-url http://127.0.0.1:1234/v1 \
  --model flint \
  --dir "$REPO/apps/round2-flint" \
  --prompt-file "$PROMPT" \
  --mode sequential \
  --temperature 1.0 \
  --top-p 0.95 \
  --top-k 20 \
  --max-tokens 16384 \
  --out-json "$REPO/results/round2_flint.json" || true

echo "=== ROUND 2 SEQUENTIAL BENCHMARK COMPLETE ==="
