#!/usr/bin/env bash
# Recommended LM Studio model launch for Apple Silicon 64 GB (M3 Max)
# Single resident MoE model + 131K context + 4 concurrent slots = ~20.4 GiB Metal VRAM
# Leaves >30 GB free for macOS/IDE/Docker with ZERO model-swapping between orchestrator & subagents.
set -euo pipefail

LMS="${LMS_BIN:-$HOME/.lmstudio/bin/lms}"
"$LMS" unload --all || true
"$LMS" load qwen3.8-35b-a3b-distill -c 131072 --parallel 4 --gpu max -y
"$LMS" status
