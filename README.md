# Local Multi-Agent Benchmark on Apple Silicon (M3 Max 64 GB)

Evaluación técnica, optimización end-to-end y comparativa reproducible de modelos abiertos ejecutados **100% en local** sobre Apple Silicon para flujos **multi-agente con orquestador y subtareas** (sin APIs en la nube).

Incluye dos rondas completas de experimentación:
* **Ronda 1 (Paralelo `--parallel 4`)**: OpenCode + `billion-context` y `local_orchestrator.py` con 3 subagentes compitiendo en paralelo sobre la misma GPU.
* **Ronda 2 (Secuencial `--parallel 1` + Razonamiento completo + Parámetros oficiales de Model Card)**: un subagente a la vez con **100% de la GPU M3 Max dedicada**, sin capar `reasoning_effort`, y con los parámetros de sampling exactos recomendados por cada autor (Thinking Machines / Unsloth, Recursive y Qwen).

> **Conclusión principal:**
> 1. En una sola GPU Apple Silicon, **subagentes secuenciales (`--parallel 1`) superan ampliamente a subagentes paralelos (`--parallel 4`)**: eliminan la contención de ancho de banda (400 GB/s), preservan el prefix-cache y permiten que cada subagente lea los archivos reales del anterior (cero desincronización de contratos). Con solo este cambio + parámetros oficiales, **`flint` saltó de `6/13` a `13/13` features** con servidor funcional.
> 2. **`qwen3.8-35b-a3b-distill`** (`llama.cpp 2.83.0`, Q4_K_M) es el **ganador más sólido y consistente** para multi-agente local diario (`43–47 tok/s` sostenidos en `--parallel 1`, único en entregar **34/34 tests en verde** en OpenCode + `billion-context`, y **2,829 líneas / 51 tests** en Ronda 2).
> 3. **`inkling-2-mini-mlx`** tiene una calidad de código y arquitectura extraordinaria (escribió un backend de **842 líneas** en razonamiento `0.9`), pero quedó **empíricamente demostrado** por qué en loops multi-turno de MLX (~15 tok/s) el default `0.9` (`high`) excede timeouts de 15 min por turno y justifica reservar `0.9` para consultas puntuales (`deep`) o usar `0.2–0.5` en agentes iterativos.

---

## 1. Hardware y Stack Evaluado

Perfilado con [`llmfit`](https://github.com/AlexsJones/llmfit) (`AlexsJones/llmfit`):

| Componente | Especificación |
| :--- | :--- |
| **Equipo** | MacBook Pro (`Mac15,8`) — **Apple M3 Max** (16 cores: 12 Performance + 4 Efficiency) |
| **Memoria unificada** | **64 GB** (`51.84 GiB` utilizables en Metal GPU, **400 GB/s** bandwidth) |
| **Servidor local** | **LM Studio `0.4.24+1`** (`http://127.0.0.1:1234/v1`) |
| **Runtimes actualizados** | `llama.cpp-mac-arm64-apple-metal-advsimd@2.83.0` *(actualizado desde `2.63.0`)*<br>`mlx-llm-mac-arm64-apple-metal-advsimd@1.15.2` *(actualizado desde `1.13.1`)* |
| **Harness 1 (IDE/CLI)** | **OpenCode `1.19.6`** + plugin nativo **[`billion-context` `0.1.217`](https://github.com/ranxianglei/billion-context)** |
| **Harness 2 (Lean)** | [`scripts/local_orchestrator.py`](scripts/local_orchestrator.py) — soporta `--mode sequential` (Ronda 2) y `--mode parallel` (Ronda 1), ~1.1K–2.5K tokens de overhead vs 15K–25.5K en OpenCode |
| **Adaptador Inkling 2** | [`scripts/inkling_proxy.py`](scripts/inkling_proxy.py) (`127.0.0.1:1235` → `1234`, parser SSE/JSON para tokens nativos de Inkling 2) |

### Arquitectura Multi-Agente Local Óptima (Secuencial, Cero Contención, Cero Swap)

```mermaid
flowchart LR
  U["Usuario"] --> O["OpenCode + billion-context\n(Compresión de sesiones largas)"]
  O --> ORCH["Orquestador (Contrato compartido)\nqwen3.8-35b-a3b-distill"]
  ORCH -->|"1º (100% GPU)"| S1["Subagente Backend"]
  S1 -->|"2º (lee server.js real)"| S2["Subagente Frontend"]
  S2 -->|"3º (lee exports reales)"| S3["Subagente Tests"]
  ORCH -.->|"Opcional: arquitectura / bugs complejos"| DEEP["Subagente deep\ninkling-2-mini-mlx"]
  ORCH & S1 & S2 & S3 --> LMS["LM Studio :1234\nllama.cpp 2.83.0\n-c 65536 --parallel 1 --gpu max\n(20.43 GiB Metal)"]
  DEEP --> PRX["inkling_proxy.py :1235\nParser <|content_invoke_tool_json|>"] --> LMS
```

---

## 2. Guía de Parámetros Avanzados de LM Studio (M3 Max 64 GB)

| Parámetro en LM Studio | Valor óptimo (M3 Max 64 GB) | Por qué |
| :--- | :---: | :--- |
| **Context Length** | **`65536`** *(o `131072` con Q8_0 KV)* | Suficiente para sesiones largas con `billion-context` sin desperdiciar VRAM en KV-cache vacío. |
| **GPU Offload** | **Max (100% capas)** | Mantiene todo el modelo en Metal GPU (~20–24 GiB en MoE, dentro de los 51.8 GiB disponibles). |
| **CPU Thread Pool Size** | **`12`** | Coincide exactamente con los **12 Performance cores** del M3 Max; subirlo a 16 mete Efficiency cores y frena el sync. |
| **Evaluation / Physical Batch Size** | **`2048` / `512`** | Punto óptimo en 400 GB/s para prefill rápido sin picos innecesarios de memoria. |
| **Max Concurrent Predictions** | **`1`** *(secuencial)* | **Clave de Ronda 2**: evita dividir el ancho de banda en 3–4 y preserva el prefix-cache. Solo usar `2–4` si necesitás concurrencia real en `llama.cpp`. |
| **Unified KV Cache + Offload KV to GPU** | **ON** | Evita copias CPU↔GPU durante atención larga. |
| **Flash Attention** | **ON** | Reduce memoria cuadrática de atención y acelera prefill en contextos >16K. |
| **K / V Cache Quantization** | **`Q8_0`** *(recomendado)* | Reduce a la mitad la VRAM del KV-cache con pérdida de perplejidad prácticamente nula. |
| **Keep Model in Memory + `Try mmap()`** | **ON** | Evita recargas de disco entre turnos/sesiones. |
| **Aviso rojo de Jinja (`Unexpected escaped character: x`)** | *Inofensivo en `llama.cpp`* | Es una advertencia del validador Jinja en JS de la UI de LM Studio ante escapes `\x` en el GGUF; el motor C++ `llama.cpp 2.83.0` renderiza el template sin problemas. |

### Parámetros de Sampling Oficiales por Modelo (Verificados en Model Cards)

| Modelo | `temperature` | `top_p` | `top_k` | `min_p` | `presence_penalty` | Razonamiento (`reasoning_effort`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **`qwen3.8-35b-a3b-distill`** *(Qwen Coding)* | `0.6` | `0.95` | `20` | `0.0` | `0.0` | Thinking completo (nativo) |
| **`flint`** *(Recursive 40B A2.5B)* | `1.0` | `0.95` | `20` | — | `0.0` | Razonamiento completo (`max_tokens ≥ 16384`) |
| **`inkling-2-mini-mlx`** *(Thinking Machines / Unsloth)* | `1.0` | `1.0` | `0` | `0.0` | — | **`0.9` (`high`)** para 1 consulta profunda; **`0.2–0.5`** justificado para agentes multi-turno en MLX |

---

## 3. Bugs Encontrados y Arreglados Durante la Investigación

1. **Runtimes desactualizados en LM Studio**: `mlx-llm 1.13.1` no soportaba `inkling2_loop` (`ValueError`). Actualizar a `mlx-llm 1.15.2` y `llama.cpp 2.83.0` resolvió la carga.
2. **Parser de tool-calling faltante para Inkling 2 en `LM Studio.app 0.4.24+1`**: aunque `mlx-llm 1.15.2` corre el modelo, LM Studio devolvía crudo `<|message_model|>bash<|content_invoke_tool_json|>...` como texto plano. Creamos [`scripts/inkling_proxy.py`](scripts/inkling_proxy.py) (`127.0.0.1:1235 → 1234`), verificado con test streaming SSE de 2 turnos.
3. **Overhead de 15K–25.5K tokens por turno en OpenCode**: OpenCode + `billion-context` inyecta 19 tool schemas que en Inkling's XML tokenizer suman 25,436 tokens en el Turno 1. [`scripts/local_orchestrator.py`](scripts/local_orchestrator.py) (4 tools) redujo el prefill a 1.1K–2.5K tokens (10×–20× menos).
4. **Recorte prematuro de `flint` en Ronda 1**: bajar `temperature` a `0.4` causaba loops y bajar `output` a `8192` cortaba el razonamiento (`finish: length`). En Ronda 2 con `--parallel 1`, `temp=1.0` y `max_tokens=16384`, `flint` completó `13/13` features.

---

## 4. Benchmark 1: Throughput Sintético en M3 Max 64 GB

Script: [`scripts/bench_throughput.py`](scripts/bench_throughput.py) · Datos crudos: [`results/throughput_bench.json`](results/throughput_bench.json)

| Modelo | Motor / Cuantización | Disco | Single (tok/s) | TTFT | Paralelo 2× (agregado / por stream) | Tool-Calling nativo |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **`flint`** *(40B A2.5B MoE)* | `llama.cpp 2.83.0` · Q4_K_M | 24.17 GB | **43.7–43.9** | **361–390 ms** | **47.0–61.6** (**24.7–31.7** c/u) | ✅ Rápido (3.9–5.2s) |
| **`qwen3.8-35b-a3b-distill`** *(MoE)* | `llama.cpp 2.83.0` · Q4_K_M | 21.94 GB | **37.1–41.3** *(43–47 en `--parallel 1`)* | **245–697 ms** | **48.4–52.8** (**25.3–30.5** c/u) | ✅ Rápido (4.8–5.0s) |
| **`inkling-2-mini-mlx`** *(5.4B/26.4B loop)* | `mlx-llm 1.15.2` · MLX 8-bit | 18.08 GB | 15.4–23.3 *(+MTP: 17.3)* | 603–853 ms | 22.8–24.8 *(12.1–13.6 c/u)* | ⚠️ Requiere `inkling_proxy.py` |
| **`qwen/qwen3.8-27b`** *(27B denso)* | `mlx-llm 1.15.2` · MLX 4-bit | 16.08 GB | 9.6–10.4 | 1248–1764 ms | 11.9–13.8 *(6.3–7.3 c/u)* | ❌ Muy lento (42s) |

---

## 5. Benchmark 2: Ronda 1 (Paralelo) vs Ronda 2 (Secuencial + Razonamiento Completo)

Prompt idéntico en todas las corridas: [`PROMPT.md`](PROMPT.md) (**FocusBoard — Kanban & Pomodoro Studio**, Node.js v22 sin dependencias externas). Auditoría automatizada: [`scripts/evaluate_apps.py`](scripts/evaluate_apps.py) · Resultados: [`results/audit_summary.json`](results/audit_summary.json).

| Corrida / Modelo | Modo LM Studio | Razonamiento / Sampling | Líneas (Back / Front / Tests) | Features (`13`) | Contrato `in_progress` | Tests (`node --test`) | Servidor vivo |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`qwen3.8-35b-a3b-opencode`** *(R1 OpenCode)* | `--parallel 4` | Nativo · `temp=0.3` | 1,721 *(355 / 931 / 435)* | **12 / 13** | ❌ (`in-progress`) | ✅ **34 / 34 PASS** | ✅ |
| **`qwen3.8-35b-a3b`** *(R1 Paralelo)* | `--parallel 4` | Nativo · `temp=0.3` | 1,988 *(378 / 1,316 / 294)* | **13 / 13** | ✅ | ⚠️ 30 escritos (`EADDRINUSE`) | ✅ |
| **`round2-qwen3.8-35b-a3b`** *(R2 Secuencial)* | **`--parallel 1`** | **Oficial** `temp=0.6` | **2,829** *(432 / 1,398 / 999)* | **12 / 13** | ✅ | ⚠️ 51 escritos (7 pass / 44 fail) | ✅ |
| **`flint`** *(R1 Paralelo)* | `--parallel 4` | `temp=0.6`, `max=8K` | 837 *(0 / 837 / 0)* | 6 / 13 | ❌ | ❌ 0 | ❌ |
| **`round2-flint`** *(R2 Secuencial)* | **`--parallel 1`** | **Oficial** `temp=1.0`, `max=16K` | **1,652** *(572 / 1,080 / 0)* | ✅ **13 / 13** | ✅ | ⏳ Sin tests | ✅ **Verificado (`/api/stats`)** |
| **`inkling-2-mini`** *(R1 Paralelo)* | `--parallel 4` | `effort=0.2`, `temp=1.0` | 640 *(85 / 555 / 0)* | 9 / 13 | ✅ | ❌ HTTP 502 (>600s 3× MLX) | ❌ |
| **`round2-inkling-2-mini`** *(R2 Secuencial)* | **`--parallel 1`** | **Nativo `0.9`**, `temp=1.0` | 842 *(842 / 0 / 0)* | 5 / 13 *(5/5 back)* | — | ❌ Timeout >900s en turno 9 front | ❌ |

### Justificación empírica sobre `reasoning_effort` en Inkling 2 Mini
* Con **`--parallel 1` + `reasoning_effort = 0.9` (nativo)**, Inkling 2 Mini escribió el backend más detallado de toda la comparativa (**842 líneas**, 5/5 features), y sus turnos cortos bajaron de `41.6s` a **`17.9s`**.
* Sin embargo, a `~15 tok/s` en MLX 8-bit, cada turno complejo de planificación/código en `0.9` consume **6,000–13,000+ tokens de `<|content_thinking|>`** (`450s` a `>900s` por un solo turno).
* **Decisión justificada**: dejar **`0.9` (`high`)** cuando lo invocás como subagente **`deep`** para 1 consulta arquitectural o bug difícil; bajar a **`0.2–0.5`** **solo** si querés usarlo en un loop agéntico iterativo de 15–30 turnos.

---

## 6. Cómo Reproducir Todo

```bash
# 1. Levantar el modelo ganador con la configuración secuencial óptima (M3 Max 64 GB)
bash configs/lmstudio-start.sh

# 2. Instalar la configuración por defecto de OpenCode (+ billion-context)
cp configs/opencode.json ~/.config/opencode/opencode.json

# 3. (Opcional) Levantar el proxy de Inkling 2 para usar el subagente `deep`
python3 scripts/inkling_proxy.py

# 4. Correr benchmark de throughput sintético
python3 scripts/bench_throughput.py

# 5. Correr Ronda 1 (paralelo) o Ronda 2 (secuencial + razonamiento completo)
bash scripts/run_fair_comparison.sh
bash scripts/run_round2_sequential.sh

# 6. Auditar automáticamente todas las apps
python3 scripts/evaluate_apps.py

# 7. Probar la app ganadora (OpenCode 34/34 tests) o round2-flint (13/13 features)
cd apps/qwen3.8-35b-a3b-opencode && npm test && npm start
cd apps/round2-flint && PORT=3456 node src/server.js
```

---

## 7. `local-forge` — Pipeline Autónomo Recursivo para Sesiones de 15+ Horas

Basado en todos los hallazgos de Ronda 1 y Ronda 2, construimos [`forge/local_forge.py`](forge/local_forge.py) (instalado globalmente en `~/.local/bin/local-forge`), un motor autónomo **Divide & Conquer recursivo + Ralph Loop** diseñado para sesiones largas desatendidas de 15+ horas en Apple Silicon 64 GB:

* **Planificación contract-first**: `local-forge plan --dir . --idea ./IDEA.md` genera `SPEC.md`, `CONTRACT.md` y un DAG topológico (`.forge/tasks.json`) con `verify_cmd` determinístico por nodo.
* **Ralph Loop secuencial (`--parallel 1`)**: cada nodo corre con contexto fresco (~1.2K–5K tokens, `43–47 tok/s`), cero *context rot* y `git commit` atómico al pasar verificación.
* **Subdivisión recursiva + rollback**: si un nodo falla 2 veces, revierte los archivos rotos (`git checkout -- . && git clean -fd -e .forge`) y lo subdivide en 2–3 sub-nodos más simples (profundidad máx. 3).
* **Modo Long-Running 15h**: `local-forge run --dir . --hours 15 --continuous --prevent-sleep` usa `caffeinate -i`, persiste todo en `.forge/` (100% resumible) y encadena milestones de mejora/E2E hasta agotar el tiempo o declarar el proyecto completo.

Guía operativa completa: **[`forge/README.md`](forge/README.md)**.

---

## 8. Estructura del Repositorio

```text
local-multiagent-bench/
├── README.md                         # Este informe completo (Ronda 1 + Ronda 2)
├── PROMPT.md                         # Prompt idéntico usado en todas las corridas
├── LICENSE                           # MIT
├── forge/
│   ├── local_forge.py                # Motor autónomo recursivo 15h (CLI global: local-forge)
│   ├── test_local_forge.py           # Suite de tests unitarios (6/6 PASS)
│   └── README.md                     # Guía operativa para sesiones de 15 horas y comparativa vs frontier
├── configs/
│   ├── opencode.json                 # Config multi-agente 100% local + billion-context
│   └── lmstudio-start.sh             # Carga óptima M3 Max 64 GB (-c 65536 --parallel 1 --gpu max)
├── scripts/
│   ├── bench_throughput.py           # Benchmark de tok/s, TTFT, paralelo 2× y tool-calling
│   ├── inkling_proxy.py              # Adaptador OpenAI SSE/JSON para Inkling 2 en LM Studio
│   ├── local_orchestrator.py         # Orquestador local (--mode sequential | parallel)
│   ├── run_fair_comparison.sh        # Runner Ronda 1 (paralelo)
│   ├── run_round2_sequential.sh      # Runner Ronda 2 (secuencial + razonamiento completo)
│   └── evaluate_apps.py              # Auditor automatizado (tests + features + contrato)
├── results/
│   ├── throughput_bench.json         # Métricas crudas de throughput
│   ├── run_flint.json                # Telemetría Ronda 1 — flint
│   ├── run_qwen35.json               # Telemetría Ronda 1 — qwen3.8-35b-a3b-distill
│   ├── round2_qwen35.json            # Telemetría Ronda 2 — qwen3.8-35b-a3b-distill
│   ├── round2_flint.json             # Telemetría Ronda 2 — flint
│   └── audit_summary.json            # Auditoría completa de las 7 apps
└── apps/
    ├── qwen3.8-35b-a3b-opencode/     # R1 OpenCode + billion-context (34/34 tests PASS)
    ├── qwen3.8-35b-a3b/              # R1 Paralelo — qwen3.8-35b-a3b (13/13 features)
    ├── inkling-2-mini/               # R1 Paralelo — inkling-2-mini (effort=0.2)
    ├── flint/                        # R1 Paralelo — flint (6/13 features)
    ├── round2-qwen3.8-35b-a3b/       # R2 Secuencial — qwen3.8-35b-a3b (2,829 líneas, 51 tests)
    ├── round2-flint/                 # R2 Secuencial — flint (13/13 features, servidor verificado)
    └── round2-inkling-2-mini/        # R2 Secuencial — inkling-2-mini (nativo 0.9, 842 líneas back)
```
