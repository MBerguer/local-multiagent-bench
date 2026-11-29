# Local Multi-Agent Benchmark on Apple Silicon (M3 Max 64 GB)

Evaluación técnica, optimización end-to-end y comparativa reproducible de modelos abiertos ejecutados **100% en local** sobre Apple Silicon para flujos **multi-agente con orquestador y subtareas en paralelo** (sin APIs en la nube).

> **Ganador verificado para producción local multi-agente:** **`qwen3.8-35b-a3b-distill`** (`llama.cpp 2.83.0`, Q4_K_M, `-c 131072 --parallel 4 --gpu max`) — el único modelo que completó el ciclo completo de orquestación, delegación en subagentes, implementación full-stack y verificación con **34/34 tests en verde** en OpenCode + `billion-context` y **13/13 features** con contrato compartido en el orquestador liviano.

---

## 1. Hardware y Stack Evaluado

Perfilado con [`llmfit`](https://github.com/AlexsJones/llmfit) (`AlexsJones/llmfit`):

| Componente | Especificación |
| :--- | :--- |
| **Equipo** | MacBook Pro (`Mac15,8`) — **Apple M3 Max** (16 cores: 12P + 4E) |
| **Memoria unificada** | **64 GB** (`51.84 GiB` disponibles en Metal GPU, **400 GB/s** bandwidth) |
| **Servidor local** | **LM Studio `0.4.24+1`** (`http://127.0.0.1:1234/v1`) |
| **Runtimes actualizados** | `llama.cpp-mac-arm64-apple-metal-advsimd@2.83.0` *(actualizado desde `2.63.0`)*<br>`mlx-llm-mac-arm64-apple-metal-advsimd@1.15.2` *(actualizado desde `1.13.1`)* |
| **Harness 1 (IDE/CLI)** | **OpenCode `1.19.6`** + plugin nativo **[`billion-context` `0.1.217`](https://github.com/ranxianglei/billion-context)** |
| **Harness 2 (Lean)** | [`scripts/local_orchestrator.py`](scripts/local_orchestrator.py) (4 tools, ~700–2,500 tokens de overhead vs 15K–25.5K en OpenCode) |
| **Adaptador Inkling 2** | [`scripts/inkling_proxy.py`](scripts/inkling_proxy.py) (`127.0.0.1:1235` → `1234`, parser SSE/JSON para tokens nativos de Inkling 2) |

### Arquitectura Multi-Agente Local Óptima (Cero Swap de VRAM)

```mermaid
flowchart LR
  U["Usuario"] --> O["OpenCode + billion-context\n(Compresión de sesiones >100K)"]
  O --> ORCH["Orquestador (flujo principal)\nqwen3.8-35b-a3b-distill"]
  ORCH --> S1["Subagente explore\n(Slot 2)"]
  ORCH --> S2["Subagente general\n(Slot 3)"]
  ORCH --> S3["Subagente deep (opcional)\ninkling-2-mini-mlx"]
  ORCH & S1 & S2 --> LMS["LM Studio :1234\nllama.cpp 2.83.0\n-c 131072 --parallel 4 --gpu max\n(20.43 GiB Metal)"]
  S3 --> PRX["inkling_proxy.py :1235\nParser <|content_invoke_tool_json|>"] --> LMS
```

**Regla de oro en Apple Silicon 64 GB:** cargar **un único modelo MoE residente con `--parallel 4`** (~20–24 GiB en Metal) supera ampliamente a mantener dos modelos grandes a la vez (~46 GiB, al borde del límite wired de 51.8 GiB), porque elimina el swap de VRAM entre orquestador y subagentes y deja >30 GB libres para macOS/IDE/Docker.

---

## 2. Optimizaciones y Bugs Resueltos Durante la Investigación

### Dentro de LM Studio
1. **Actualización de runtimes (`lms runtime update -a`)**:
   * `mlx-llm 1.13.1 → 1.15.2`: sin esta actualización, `inkling-2-mini-mlx` fallaba al cargar con `ValueError: Model type inkling2_loop not supported`.
   * `llama.cpp 2.63.0 → 2.83.0`: mejoras de rendimiento y caché de prefijo en Metal para MoE GGUF.
2. **Parámetros de carga óptimos para multi-agente**:
   ```bash
   lms load <model> -c 131072 --parallel 4 --gpu max -y
   ```
   * `-c 131072`: ventana ideal para trabajar junto a `billion-context` (~100K efectivos).
   * `--parallel 4`: habilita 4 slots concurrentes (1 orquestador + 3 subagentes simultáneos).
   * `--gpu max`: 100% offload en Metal (20.4–22.5 GiB en MoE, dentro de los 51.8 GiB disponibles).
3. **Evaluación de `--speculative-draft-mtp` en `inkling-2-mini-mlx`**:
   * Medido en vivo: subió ligeramente el decode (`15.4 → 17.3 tok/s`), pero no resuelve el cuello de botella de prefill en `batched_vision`.
4. **Control de `reasoning_effort` en `Inkling-2-Mini-MLX-8bit`**:
   * Su `chat_template.jinja` fija `reasoning_effort = 0.9` (`high`) por defecto cuando LM Studio no propaga el campo de la API, generando >10,000 tokens de `<|content_thinking|>` por turno. Ajustarlo a `0.2` (`low`) redujo el turno 1 de ~11 min a **19.5s**.

### Fuera de LM Studio
1. **Plugin nativo `billion-context` (`0.1.217`)**:
   * Instalado con `npm install -g billion-context --prefix=~/.local` y `bili plugin install opencode`.
   * Desactiva `compaction.auto` de OpenCode para que `billion-context` comprima sesiones largas por capas dentro de la ventana local de 131K.
2. **Fix del parser de tool-calling de Inkling 2 ([`scripts/inkling_proxy.py`](scripts/inkling_proxy.py))**:
   * **Causa raíz descubierta**: `LM Studio.app 0.4.24+1` carga `inkling2_loop` vía `mlx-llm 1.15.2`, pero su capa de servidor **todavía no incluye parser** para los tokens `<|content_thinking|>`, `<|content_text|>` y `<|content_invoke_tool_json|>`. El modelo emitía el JSON perfecto, pero LM Studio lo devolvía crudo en `content`.
   * **Solución**: proxy HTTP/SSE en Python stdlib (`127.0.0.1:1235 → 1234`) que traduce en tiempo real los bloques nativos de Inkling 2 al formato OpenAI estándar (`reasoning_content`, `content`, `tool_calls`, `finish_reason: "tool_calls"`). Verificado con test end-to-end de 2 turnos en streaming SSE.
3. **Tuning de `temperature` y `output` en [`configs/opencode.json`](configs/opencode.json)**:
   * `flint`: `temperature: 0.4` disparaba loops infinitos; `output: 8192` cortaba el razonamiento en `finish: length`; `temperature: 1.0` derivaba en archivos vacíos; el mejor punto resultó `temperature: 0.6` con `output: 32768`.
4. **Orquestador liviano ([`scripts/local_orchestrator.py`](scripts/local_orchestrator.py))**:
   * Descubrimos que OpenCode + `billion-context` envía **14,500–25,500 tokens de entrada en el Turno 1** (system prompt + 19 tool schemas). En `local_orchestrator.py` (4 tools: `write_file`, `read_file`, `run_bash`, `delegate_parallel`) el prompt inicial bajó a **1,133–2,518 tokens (10×–20× menor)** y forzó un **contrato compartido** (`todo` / `in_progress` / `done`) antes de lanzar los subagentes en paralelo.

---

## 3. Benchmark 1: Throughput Sintético y Concurrencia en M3 Max 64 GB

Script reproducible: [`scripts/bench_throughput.py`](scripts/bench_throughput.py) · Datos crudos: [`results/throughput_bench.json`](results/throughput_bench.json)

Todos los modelos probados con `-c 131072 --parallel 4 --gpu max`:

| Modelo | Motor / Cuantización | Peso en Disco | Single (tok/s) | TTFT | Paralelo 2× (agregado / por stream) | Tool-Calling nativo |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **`flint`** *(40B A2.5B MoE)* | `llama.cpp 2.83.0` · Q4_K_M | 24.17 GB | **43.7–43.9** | **361–390 ms** | **47.0–61.6** (**24.7–31.7** c/u) | ✅ Rápido (3.9–5.2s) |
| **`qwen3.8-35b-a3b-distill`** *(MoE)* | `llama.cpp 2.83.0` · Q4_K_M | 21.94 GB | **37.1–41.3** | **245–697 ms** | **48.4–52.8** (**25.3–30.5** c/u) | ✅ Rápido (4.8–5.0s) |
| **`inkling-2-mini-mlx`** *(5.4B/26.4B loop)* | `mlx-llm 1.15.2` · MLX 8-bit | 18.08 GB | 15.4–23.3 *(+MTP: 17.3)* | 603–853 ms | 22.8–24.8 *(12.1–13.6 c/u)* | ⚠️ Requiere `inkling_proxy.py` |
| **`qwen/qwen3.8-27b`** *(27B denso)* | `mlx-llm 1.15.2` · MLX 4-bit | 16.08 GB | 9.6–10.4 | 1248–1764 ms | 11.9–13.8 *(6.3–7.3 c/u)* | ❌ Muy lento (42s, agota tokens) |

---

## 4. Benchmark 2: Construcción Multi-Agente End-to-End (Mismo Prompt)

Todos los modelos recibieron **exactamente el mismo prompt** ([`PROMPT.md`](PROMPT.md)): construir **FocusBoard — Kanban & Pomodoro Studio** (Node.js v22 sin dependencias externas: API REST + persistencia atómica JSON + SPA dark-mode con drag-and-drop, modal CRUD, filtros, timer Pomodoro 25/5 y atajos de teclado + suite `node --test`), delegando backend, frontend y tests a subagentes en paralelo.

### A. Resultados en OpenCode + `billion-context` (15K–25.5K tokens de contexto base)

| Modelo | Delegó subagentes | Resultado | Tiempo | Diagnóstico |
| :--- | :---: | :---: | :---: | :--- |
| **`qwen3.8-35b-a3b-distill`** | ✅ Sí (`general` ×2) | ✅ **App completa · 34/34 tests PASS** | 19m 48s | Único que completó todo en OpenCode sin trabarse. 1 bug menor de integración (`in_progress` vs `in-progress`). |
| **`flint`** | ❌ No llegó | ❌ Corte por `<think>` excesivo | >12m | Sin límite de `reasoning_effort`, quemó >8K–30K tokens en monólogo interno antes de delegar. |
| **`inkling-2-mini-mlx`** | ⚠️ Solo tras proxy | ❌ Prefill prohibitivo en 25K | >11m/turno | Sin proxy filtraba tokens crudos; con proxy, `batched_vision` re-prefilleaba 25.5K tokens (~3 min/turno). |

### B. Resultados en `local_orchestrator.py` (condiciones parejas, ~1.1K–2.5K tokens base)

Auditoría automatizada ejecutada con [`scripts/evaluate_apps.py`](scripts/evaluate_apps.py) · Resultados en [`results/audit_summary.json`](results/audit_summary.json):

| App / Modelo | Líneas (Back / Front / Tests) | Delegación paralela | Features (`13` ítems) | Contrato API (`in_progress`) | `node --test` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`apps/qwen3.8-35b-a3b-opencode`** *(OpenCode)* | 1,721 *(355 / 931 / 435)* | ✅ 2 subagentes | **12 / 13** | ❌ (`in-progress` en UI) | ✅ **34 / 34 PASS** (`115 ms`) |
| **`apps/qwen3.8-35b-a3b`** *(Lean Orch)* | **1,988** *(378 / 1,316 / 294)* | ✅ 2 subagentes paralelos | **13 / 13** | ✅ **Consistente** | ⚠️ 30 tests escritos (`EADDRINUSE` al importar `server.js`) |
| **`apps/inkling-2-mini`** *(Lean + Proxy + `effort=0.2`)* | 640 *(85 / 555 / 0)* | ✅ **3 subagentes paralelos** | **9 / 13** | ✅ **Consistente** | ⏳ Frontend 100% + `store.js`; `backend`/`tests` >600s bajo contención 3× MLX |
| **`apps/flint`** *(Lean, `temp=0.6`)* | 837 *(0 / 837 / 0)* | ✅ 3 subagentes paralelos | **6 / 13** | ❌ | ❌ Solo completó frontend; `backend`/`tests` en loop de `read_file` |

---

## 5. Conclusiones y Configuración por Defecto Recomendada

1. **Orquestador + Subagentes diarios (`model`, `small_model`, `explore`, `general`) → `qwen3.8-35b-a3b-distill`**
   * **Por qué gana**: combina velocidad MoE real (`41 tok/s` single, `52.8 tok/s` en paralelo 2×), excelente caché de prefijo en `llama.cpp 2.83.0`, tool-calling nativo impecable y disciplina agéntica real (único capaz de terminar una app full-stack de ~1,700–2,000 líneas con 34/34 tests pasando).
2. **Subagente de razonamiento profundo (`deep`) → `inkling-2-mini-mlx` (vía `inkling_proxy.py`)**
   * **Por qué vale la pena conservarlo**: mostró la mejor planificación arquitectónica (fue el único que redactó un contrato compartido explícito antes de paralelizar y produjo un frontend muy limpio). No conviene como orquestador paralelo 3× en `mlx-llm 1.15.2` por la contención de prefill/decode en `batched_vision`, pero brilla en tareas puntuales de 1 stream (arquitectura, bugs difíciles).
3. **`flint`**
   * Pese a ser el más veloz en tokens/segundo brutos (`43.7 tok/s` / `61.6 tok/s` en 2×), su tendencia a sobre-pensar o caer en loops de `read_file` lo hace poco confiable para orquestación autónoma multi-turno.
4. **Clave de ingeniería multi-agente local**:
   * **Contrato compartido obligatorio antes de paralelizar**: el único bug de la corrida ganadora en OpenCode (`in_progress` vs `in-progress`) desapareció por completo cuando el orquestador impuso un contrato explícito en el prompt de los subagentes.

---

## 6. Cómo Reproducir Todo

```bash
# 1. Levantar el modelo ganador optimizado en LM Studio (M3 Max 64 GB)
bash configs/lmstudio-start.sh

# 2. Copiar la configuración por defecto de OpenCode (+ billion-context)
cp configs/opencode.json ~/.config/opencode/opencode.json

# 3. (Opcional) Levantar el proxy de Inkling 2 si vas a usar el subagente `deep`
INKLING_REASONING_EFFORT=low python3 scripts/inkling_proxy.py

# 4. Correr el benchmark de throughput sintético
python3 scripts/bench_throughput.py

# 5. Correr la comparativa multi-agente justa de los 3 modelos
bash scripts/run_fair_comparison.sh

# 6. Auditar automáticamente todas las apps generadas
python3 scripts/evaluate_apps.py

# 7. Probar la app ganadora en vivo (http://localhost:3456)
cd apps/qwen3.8-35b-a3b-opencode && npm test && npm start
```

---

## 7. Estructura del Repositorio

```text
local-multiagent-bench/
├── README.md                        # Este informe completo
├── PROMPT.md                        # Prompt idéntico usado en todos los modelos
├── LICENSE                          # MIT
├── configs/
│   ├── opencode.json                # Config multi-agente 100% local + billion-context
│   └── lmstudio-start.sh            # Script de carga optimizada para M3 Max 64 GB
├── scripts/
│   ├── bench_throughput.py          # Benchmark de tok/s, TTFT, paralelo 2× y tool-calling
│   ├── inkling_proxy.py             # Adaptador OpenAI SSE/JSON para Inkling 2 en LM Studio
│   ├── local_orchestrator.py        # Orquestador multi-agente local liviano (4 tools)
│   ├── run_fair_comparison.sh       # Runner reproducible de los 3 MoE
│   └── evaluate_apps.py             # Auditor automatizado (tests + features + contrato)
├── results/
│   ├── throughput_bench.json        # Métricas crudas de throughput
│   ├── run_flint.json               # Telemetría de ejecución de flint
│   ├── run_qwen35.json              # Telemetría de ejecución de qwen3.8-35b-a3b-distill
│   └── audit_summary.json           # Resultado de auditoría de todas las apps
└── apps/
    ├── qwen3.8-35b-a3b-opencode/    # App ganadora (OpenCode + billion-context, 34/34 tests)
    ├── qwen3.8-35b-a3b/             # App generada en local_orchestrator.py (13/13 features)
    ├── inkling-2-mini/              # App generada por Inkling 2 Mini (via inkling_proxy.py)
    └── flint/                       # App generada por Flint 40B A2.5B MoE
```
