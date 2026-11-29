#!/usr/bin/env bash
# Recommended LM Studio model launch for Apple Silicon 64 GB (M3 Max)
# Round 2 Winner: Sequential multi-agent (--parallel 1) + 65K context + 100% Metal GPU.
# Gives 100% of the 400 GB/s memory bandwidth and intact prefix cache to each subagent,
# eliminates 3-way GPU contention, and uses ~20.4 GiB Metal VRAM (leaving >30 GB free).
set -euo pipefail

LMS="${LMS_BIN:-$HOME/.lmstudio/bin/lms}"
"$LMS" unload --all || true
"$LMS" load qwen3.8-35b-a3b-distill -c 65536 --parallel 1 --gpu max -y
"$LMS" status
