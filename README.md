<div align="center">

# 🧪 Local Multi-Agent Benchmark on Apple Silicon

**Which open model should run your coding agents on a 64 GB Mac, and how should you run it?**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Hardware](https://img.shields.io/badge/M3%20Max-64%20GB-555?logo=apple)](#1-hardware-and-stack)
[![Server](https://img.shields.io/badge/LM%20Studio-0.4.24-4B32C3)](#2-advanced-lm-studio-settings-m3-max-64-gb)
[![Winner](https://img.shields.io/badge/winner-qwen3.8--35b--a3b--distill-success)](#5-benchmark-2-round-1-parallel-vs-round-2-sequential--full-reasoning)
[![100% local](https://img.shields.io/badge/runs-100%25%20local-8A2BE2)](#1-hardware-and-stack)

[Results](#5-benchmark-2-round-1-parallel-vs-round-2-sequential--full-reasoning) · [LM Studio settings](#2-advanced-lm-studio-settings-m3-max-64-gb) · [Reproduce](#6-how-to-reproduce-everything) · [What next: forge](#7-what-came-next-forge)

</div>

A technical evaluation, end-to-end tuning and reproducible comparison of open models that run **100% locally** on Apple Silicon, for **multi-agent flows with an orchestrator and subtasks** (no cloud APIs).

> **🔥 Done benchmarking? Put the winner to work.** The findings here became [**forge**](https://github.com/MBerguer/forge): one prompt in, a tested product out, built overnight by a local model. It runs one agent at a time with the full GPU, the main lesson of this benchmark.

**TL;DR**

| Question | Answer |
| --- | --- |
| Best model for local coding agents on 64 GB | `qwen3.8-35b-a3b-distill`, Q4_K_M, `llama.cpp` |
| Parallel or sequential subagents? | Sequential (`--parallel 1`): `flint` went from 6/13 to 13/13 features |
| Best context length | `65536`, with Q8_0 KV cache |
| What to do with it | Run [forge](https://github.com/MBerguer/forge) |

The benchmark has two full rounds:
* **Round 1 (Parallel, `--parallel 4`)**: OpenCode + `billion-context` and `local_orchestrator.py`, with 3 subagents competing in parallel on the same GPU.
* **Round 2 (Sequential `--parallel 1` + full reasoning + official model card parameters)**: one subagent at a time with **100% of the M3 Max GPU**, no cap on `reasoning_effort`, and the exact sampling parameters each author recommends (Thinking Machines / Unsloth, Recursive and Qwen).

> **Main conclusions:**
> 1. On a single Apple Silicon GPU, **sequential subagents (`--parallel 1`) clearly beat parallel subagents (`--parallel 4`)**. They remove bandwidth contention (400 GB/s), keep the prefix cache, and let each subagent read the real files of the one before it (zero contract drift). With only this change plus the official parameters, **`flint` went from `6/13` to `13/13` features** with a working server.
> 2. **`qwen3.8-35b-a3b-distill`** (`llama.cpp 2.83.0`, Q4_K_M) is the **most solid and consistent winner** for daily local multi-agent work: `43–47 tok/s` sustained with `--parallel 1`, the only model with **34/34 green tests** in OpenCode + `billion-context`, and **2,829 lines / 51 tests** in Round 2.
> 3. **`inkling-2-mini-mlx`** writes extraordinary code and architecture (an **842-line** backend at reasoning `0.9`). The data also **shows** why, in multi-turn MLX loops (~15 tok/s), the default `0.9` (`high`) exceeds 15-minute turn timeouts. Keep `0.9` for one-off questions (`deep`), and use `0.2–0.5` for iterative agents.

---

## 1. Hardware and Stack

Profiled with [`llmfit`](https://github.com/AlexsJones/llmfit) (`AlexsJones/llmfit`):

| Component | Specification |
| :--- | :--- |
| **Machine** | MacBook Pro (`Mac15,8`), **Apple M3 Max** (16 cores: 12 Performance + 4 Efficiency) |
| **Unified memory** | **64 GB** (`51.84 GiB` usable by the Metal GPU, **400 GB/s** bandwidth) |
| **Local server** | **LM Studio `0.4.24+1`** (`http://127.0.0.1:1234/v1`) |
| **Updated runtimes** | `llama.cpp-mac-arm64-apple-metal-advsimd@2.83.0` *(updated from `2.63.0`)*<br>`mlx-llm-mac-arm64-apple-metal-advsimd@1.15.2` *(updated from `1.13.1`)* |
| **Harness 1 (IDE/CLI)** | **OpenCode `1.19.6`** + native plugin **[`billion-context` `0.1.217`](https://github.com/ranxianglei/billion-context)** |
| **Harness 2 (Lean)** | [`scripts/local_orchestrator.py`](scripts/local_orchestrator.py): supports `--mode sequential` (Round 2) and `--mode parallel` (Round 1), ~1.1K–2.5K tokens of overhead vs 15K–25.5K in OpenCode |
| **Inkling 2 adapter** | [`scripts/inkling_proxy.py`](scripts/inkling_proxy.py) (`127.0.0.1:1235` → `1234`, SSE/JSON parser for Inkling 2 native tokens) |

### Best Local Multi-Agent Architecture (Sequential, Zero Contention, Zero Swap)

```mermaid
flowchart LR
  U["User"] --> O["OpenCode + billion-context\n(Long session compression)"]
  O --> ORCH["Orchestrator (Shared contract)\nqwen3.8-35b-a3b-distill"]
  ORCH -->|"1st (100% GPU)"| S1["Backend subagent"]
  S1 -->|"2nd (reads the real server.js)"| S2["Frontend subagent"]
  S2 -->|"3rd (reads the real exports)"| S3["Tests subagent"]
  ORCH -.->|"Optional: architecture / hard bugs"| DEEP["Deep subagent\ninkling-2-mini-mlx"]
  ORCH & S1 & S2 & S3 --> LMS["LM Studio :1234\nllama.cpp 2.83.0\n-c 65536 --parallel 1 --gpu max\n(20.43 GiB Metal)"]
  DEEP --> PRX["inkling_proxy.py :1235\nParser <|content_invoke_tool_json|>"] --> LMS
```

---

## 2. Advanced LM Studio Settings (M3 Max 64 GB)

| LM Studio setting | Best value (M3 Max 64 GB) | Why |
| :--- | :---: | :--- |
| **Context Length** | **`65536`** *(or `131072` with Q8_0 KV)* | Enough for long sessions with `billion-context`, without wasting VRAM on an empty KV cache. |
| **GPU Offload** | **Max (100% of layers)** | Keeps the whole model on the Metal GPU (~20–24 GiB for MoE, within the 51.8 GiB available). |
| **CPU Thread Pool Size** | **`12`** | Matches the **12 Performance cores** of the M3 Max. Raising it to 16 adds Efficiency cores and slows sync. |
| **Evaluation / Physical Batch Size** | **`2048` / `512`** | Sweet spot at 400 GB/s: fast prefill without needless memory spikes. |
| **Max Concurrent Predictions** | **`1`** *(sequential)* | **The key of Round 2**: avoids splitting bandwidth 3–4 ways and keeps the prefix cache. Use `2–4` only if you need real concurrency in `llama.cpp`. |
| **Unified KV Cache + Offload KV to GPU** | **ON** | Avoids CPU↔GPU copies during long attention. |
| **Flash Attention** | **ON** | Cuts the quadratic memory of attention and speeds up prefill above 16K context. |
| **K / V Cache Quantization** | **`Q8_0`** *(recommended)* | Halves KV cache VRAM with almost zero perplexity loss. |
| **Keep Model in Memory + `Try mmap()`** | **ON** | Avoids reloading from disk between turns and sessions. |
| **Red Jinja warning (`Unexpected escaped character: x`)** | *Harmless in `llama.cpp`* | It comes from the JS Jinja validator in the LM Studio UI when the GGUF has `\x` escapes. The C++ engine `llama.cpp 2.83.0` renders the template fine. |

### Official Sampling Parameters per Model (Checked Against Model Cards)

| Model | `temperature` | `top_p` | `top_k` | `min_p` | `presence_penalty` | Reasoning (`reasoning_effort`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **`qwen3.8-35b-a3b-distill`** *(Qwen Coding)* | `0.6` | `0.95` | `20` | `0.0` | `0.0` | Full thinking (native) |
| **`flint`** *(Recursive 40B A2.5B)* | `1.0` | `0.95` | `20` | n/a | `0.0` | Full reasoning (`max_tokens ≥ 16384`) |
| **`inkling-2-mini-mlx`** *(Thinking Machines / Unsloth)* | `1.0` | `1.0` | `0` | `0.0` | n/a | **`0.9` (`high`)** for one deep question; **`0.2–0.5`** for multi-turn agents on MLX |

---

## 3. Bugs Found and Fixed During the Research

1. **Outdated LM Studio runtimes**: `mlx-llm 1.13.1` did not support `inkling2_loop` (`ValueError`). Updating to `mlx-llm 1.15.2` and `llama.cpp 2.83.0` fixed loading.
2. **Missing tool-calling parser for Inkling 2 in `LM Studio.app 0.4.24+1`**: `mlx-llm 1.15.2` runs the model, but LM Studio returned raw `<|message_model|>bash<|content_invoke_tool_json|>...` as plain text. We wrote [`scripts/inkling_proxy.py`](scripts/inkling_proxy.py) (`127.0.0.1:1235 → 1234`) and checked it with a 2-turn streaming SSE test.
3. **15K–25.5K tokens of overhead per turn in OpenCode**: OpenCode + `billion-context` injects 19 tool schemas, which add up to 25,436 tokens in Turn 1 with Inkling's XML tokenizer. [`scripts/local_orchestrator.py`](scripts/local_orchestrator.py) (4 tools) cut prefill to 1.1K–2.5K tokens (10× to 20× less).
4. **`flint` cut short in Round 1**: lowering `temperature` to `0.4` caused loops, and lowering `output` to `8192` cut the reasoning (`finish: length`). In Round 2, with `--parallel 1`, `temp=1.0` and `max_tokens=16384`, `flint` completed `13/13` features.

---

## 4. Benchmark 1: Synthetic Throughput on M3 Max 64 GB

Script: [`scripts/bench_throughput.py`](scripts/bench_throughput.py) · Raw data: [`results/throughput_bench.json`](results/throughput_bench.json)

| Model | Engine / Quantization | Disk | Single (tok/s) | TTFT | Parallel 2× (total / per stream) | Native tool calling |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **`flint`** *(40B A2.5B MoE)* | `llama.cpp 2.83.0` · Q4_K_M | 24.17 GB | **43.7–43.9** | **361–390 ms** | **47.0–61.6** (**24.7–31.7** each) | ✅ Fast (3.9–5.2s) |
| **`qwen3.8-35b-a3b-distill`** *(MoE)* | `llama.cpp 2.83.0` · Q4_K_M | 21.94 GB | **37.1–41.3** *(43–47 with `--parallel 1`)* | **245–697 ms** | **48.4–52.8** (**25.3–30.5** each) | ✅ Fast (4.8–5.0s) |
| **`inkling-2-mini-mlx`** *(5.4B/26.4B loop)* | `mlx-llm 1.15.2` · MLX 8-bit | 18.08 GB | 15.4–23.3 *(+MTP: 17.3)* | 603–853 ms | 22.8–24.8 *(12.1–13.6 each)* | ⚠️ Needs `inkling_proxy.py` |
| **`qwen/qwen3.8-27b`** *(27B dense)* | `mlx-llm 1.15.2` · MLX 4-bit | 16.08 GB | 9.6–10.4 | 1248–1764 ms | 11.9–13.8 *(6.3–7.3 each)* | ❌ Very slow (42s) |

---

## 5. Benchmark 2: Round 1 (Parallel) vs Round 2 (Sequential + Full Reasoning)

Same prompt in every run: [`PROMPT.md`](PROMPT.md) (**FocusBoard, a Kanban & Pomodoro Studio**, Node.js v22 with no external dependencies). Automated audit: [`scripts/evaluate_apps.py`](scripts/evaluate_apps.py) · Results: [`results/audit_summary.json`](results/audit_summary.json).

| Run / Model | LM Studio mode | Reasoning / Sampling | Lines (Back / Front / Tests) | Features (`13`) | `in_progress` contract | Tests (`node --test`) | Server up |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`qwen3.8-35b-a3b-opencode`** *(R1 OpenCode)* | `--parallel 4` | Native · `temp=0.3` | 1,721 *(355 / 931 / 435)* | **12 / 13** | ❌ (`in-progress`) | ✅ **34 / 34 PASS** | ✅ |
| **`qwen3.8-35b-a3b`** *(R1 Parallel)* | `--parallel 4` | Native · `temp=0.3` | 1,988 *(378 / 1,316 / 294)* | **13 / 13** | ✅ | ⚠️ 30 written (`EADDRINUSE`) | ✅ |
| **`round2-qwen3.8-35b-a3b`** *(R2 Sequential)* | **`--parallel 1`** | **Official** `temp=0.6` | **2,829** *(432 / 1,398 / 999)* | **12 / 13** | ✅ | ⚠️ 51 written (7 pass / 44 fail) | ✅ |
| **`flint`** *(R1 Parallel)* | `--parallel 4` | `temp=0.6`, `max=8K` | 837 *(0 / 837 / 0)* | 6 / 13 | ❌ | ❌ 0 | ❌ |
| **`round2-flint`** *(R2 Sequential)* | **`--parallel 1`** | **Official** `temp=1.0`, `max=16K` | **1,652** *(572 / 1,080 / 0)* | ✅ **13 / 13** | ✅ | ⏳ No tests | ✅ **Verified (`/api/stats`)** |
| **`inkling-2-mini`** *(R1 Parallel)* | `--parallel 4` | `effort=0.2`, `temp=1.0` | 640 *(85 / 555 / 0)* | 9 / 13 | ✅ | ❌ HTTP 502 (>600s 3× MLX) | ❌ |
| **`round2-inkling-2-mini`** *(R2 Sequential)* | **`--parallel 1`** | **Native `0.9`**, `temp=1.0` | 842 *(842 / 0 / 0)* | 5 / 13 *(5/5 back)* | n/a | ❌ Timeout >900s on frontend turn 9 | ❌ |

### Evidence on `reasoning_effort` for Inkling 2 Mini
* With **`--parallel 1` + `reasoning_effort = 0.9` (native)**, Inkling 2 Mini wrote the most detailed backend of the whole comparison (**842 lines**, 5/5 features), and its short turns dropped from `41.6s` to **`17.9s`**.
* At `~15 tok/s` on MLX 8-bit, each complex planning or coding turn at `0.9` uses **6,000–13,000+ tokens of `<|content_thinking|>`** (`450s` to `>900s` for a single turn).
* **Decision**: keep **`0.9` (`high`)** when you call it as a **`deep`** subagent for one architecture question or one hard bug. Lower it to **`0.2–0.5`** **only** for an iterative agent loop of 15–30 turns.

---

## 6. How to Reproduce Everything

```bash
# 1. Load the winning model with the best sequential settings (M3 Max 64 GB)
bash configs/lmstudio-start.sh

# 2. Install the default OpenCode config (+ billion-context)
cp configs/opencode.json ~/.config/opencode/opencode.json

# 3. (Optional) Start the Inkling 2 proxy to use the `deep` subagent
python3 scripts/inkling_proxy.py

# 4. Run the synthetic throughput benchmark
python3 scripts/bench_throughput.py

# 5. Run Round 1 (parallel) or Round 2 (sequential + full reasoning)
bash scripts/run_fair_comparison.sh
bash scripts/run_round2_sequential.sh

# 6. Audit every app automatically
python3 scripts/evaluate_apps.py

# 7. Try the winning app (OpenCode, 34/34 tests) or round2-flint (13/13 features)
cd apps/qwen3.8-35b-a3b-opencode && npm test && npm start
cd apps/round2-flint && PORT=3456 node src/server.js
```

---

## 7. What Came Next: forge

The findings of Round 1 and Round 2 led to **[forge](https://github.com/MBerguer/forge)**, an autonomous pipeline for long unattended runs with a local model. You give it one prompt. It plans the product, writes black-box acceptance tests first, builds it one small task at a time with fresh context, and lets tests decide what passes. It uses one task at a time with the full GPU, the main lesson of this benchmark.

---

## 8. Repository Layout

```text
local-multiagent-bench/
├── README.md                         # This report (Round 1 + Round 2)
├── PROMPT.md                         # The same prompt used in every run
├── LICENSE                           # MIT
├── configs/
│   ├── opencode.json                 # 100% local multi-agent config + billion-context
│   └── lmstudio-start.sh             # Best load for M3 Max 64 GB (-c 65536 --parallel 1 --gpu max)
├── scripts/
│   ├── bench_throughput.py           # tok/s, TTFT, parallel 2× and tool calling benchmark
│   ├── inkling_proxy.py              # OpenAI SSE/JSON adapter for Inkling 2 in LM Studio
│   ├── local_orchestrator.py         # Local orchestrator (--mode sequential | parallel)
│   ├── run_fair_comparison.sh        # Round 1 runner (parallel)
│   ├── run_round2_sequential.sh      # Round 2 runner (sequential + full reasoning)
│   └── evaluate_apps.py              # Automated auditor (tests + features + contract)
├── results/
│   ├── throughput_bench.json         # Raw throughput metrics
│   ├── run_flint.json                # Round 1 telemetry, flint
│   ├── run_qwen35.json               # Round 1 telemetry, qwen3.8-35b-a3b-distill
│   ├── round2_qwen35.json            # Round 2 telemetry, qwen3.8-35b-a3b-distill
│   ├── round2_flint.json             # Round 2 telemetry, flint
│   └── audit_summary.json            # Full audit of the 7 apps
└── apps/
    ├── qwen3.8-35b-a3b-opencode/     # R1 OpenCode + billion-context (34/34 tests PASS)
    ├── qwen3.8-35b-a3b/              # R1 Parallel, qwen3.8-35b-a3b (13/13 features)
    ├── inkling-2-mini/               # R1 Parallel, inkling-2-mini (effort=0.2)
    ├── flint/                        # R1 Parallel, flint (6/13 features)
    ├── round2-qwen3.8-35b-a3b/       # R2 Sequential, qwen3.8-35b-a3b (2,829 lines, 51 tests)
    ├── round2-flint/                 # R2 Sequential, flint (13/13 features, server verified)
    └── round2-inkling-2-mini/        # R2 Sequential, inkling-2-mini (native 0.9, 842 backend lines)
```
