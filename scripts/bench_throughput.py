#!/usr/bin/env python3
import concurrent.futures
import json
import subprocess
import time
import urllib.request

LMS = "/Users/mberguer/.lmstudio/bin/lms"
API = "http://127.0.0.1:1234/v1/chat/completions"

MODELS = [
    ("inkling-2-mini-mlx", ["-c", "131072", "--parallel", "4", "--gpu", "max", "-y"]),
    ("qwen3.8-35b-a3b-distill", ["-c", "131072", "--parallel", "4", "--gpu", "max", "-y"]),
    ("flint", ["-c", "131072", "--parallel", "4", "--gpu", "max", "-y"]),
    ("qwen/qwen3.8-27b", ["-c", "131072", "--parallel", "4", "--gpu", "max", "-y"]),
]

CODING_PROMPT = (
    "Write a concise, production-ready Python class `AsyncRateLimitedPool` using `asyncio` "
    "that runs up to `max_concurrency` coroutines simultaneously with a token-bucket rate limit "
    "of `rate_per_sec` starts/sec, supports clean cancellation, and collects `(result, error)` "
    "tuples preserving input order. Output code only, no prose."
)

TOOL_DEF = [
    {
        "type": "function",
        "function": {
            "name": "run_subtask",
            "description": "Dispatch a coding subtask to a specialized local subagent.",
            "parameters": {
                "type": "object",
                "properties": {
                    "role": {"type": "string", "enum": ["explore", "coder", "reviewer"]},
                    "files": {"type": "array", "items": {"type": "string"}},
                    "goal": {"type": "string"},
                },
                "required": ["role", "files", "goal"],
            },
        },
    }
]


def run_cmd(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)


def get_loaded_id():
    req = urllib.request.urlopen("http://127.0.0.1:1234/v1/models", timeout=10)
    data = json.loads(req.read())
    ids = [m["id"] for m in data.get("data", []) if "embed" not in m["id"]]
    return ids[0] if ids else None


def stream_chat(model_id, prompt, max_tokens=450, temperature=0.2):
    body = json.dumps({
        "model": model_id,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": temperature,
        "stream": True,
        "stream_options": {"include_usage": True},
    }).encode()
    req = urllib.request.Request(API, data=body, headers={"Content-Type": "application/json"})
    t0 = time.perf_counter()
    ttft = None
    chunks = 0
    usage = None
    text_parts = []
    with urllib.request.urlopen(req, timeout=180) as resp:
        for raw in resp:
            line = raw.decode("utf-8", errors="ignore").strip()
            if not line.startswith("data: "):
                continue
            payload = line[6:]
            if payload == "[DONE]":
                break
            try:
                obj = json.loads(payload)
            except Exception:
                continue
            if obj.get("usage"):
                usage = obj["usage"]
            choices = obj.get("choices") or []
            if choices:
                delta = choices[0].get("delta", {})
                tok = delta.get("content") or delta.get("reasoning_content") or ""
                if tok:
                    if ttft is None:
                        ttft = time.perf_counter() - t0
                    chunks += 1
                    text_parts.append(tok)
    elapsed = time.perf_counter() - t0
    comp_tokens = (usage or {}).get("completion_tokens") or chunks
    gen_time = max(elapsed - (ttft or 0.0), 1e-6)
    tps = comp_tokens / gen_time
    return {
        "ttft_ms": round((ttft or 0) * 1000, 1),
        "elapsed_s": round(elapsed, 2),
        "tokens": comp_tokens,
        "tps": round(tps, 1),
        "has_code": "class AsyncRateLimitedPool" in "".join(text_parts),
    }


def test_tool_call(model_id):
    body = json.dumps({
        "model": model_id,
        "messages": [
            {
                "role": "user",
                "content": (
                    "We need to audit auth.py and middleware.py for JWT expiration bugs. "
                    "Dispatch this to the reviewer subagent using the run_subtask tool."
                ),
            }
        ],
        "tools": TOOL_DEF,
        "tool_choice": "auto",
        "max_tokens": 300,
        "temperature": 0.1,
    }).encode()
    req = urllib.request.Request(API, data=body, headers={"Content-Type": "application/json"})
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=120) as resp:
        obj = json.loads(resp.read())
    elapsed = round(time.perf_counter() - t0, 2)
    msg = obj["choices"][0]["message"]
    tcs = msg.get("tool_calls") or []
    if not tcs:
        return {"ok": False, "elapsed_s": elapsed, "detail": "no tool_calls"}
    try:
        fn = tcs[0]["function"]
        args = json.loads(fn["arguments"]) if isinstance(fn["arguments"], str) else fn["arguments"]
        ok = (
            fn["name"] == "run_subtask"
            and args.get("role") == "reviewer"
            and isinstance(args.get("files"), list)
            and len(args.get("files")) >= 2
            and bool(args.get("goal"))
        )
        return {"ok": ok, "elapsed_s": elapsed, "args": args}
    except Exception as e:
        return {"ok": False, "elapsed_s": elapsed, "detail": str(e)}


def bench_parallel(model_id):
    prompts = [
        "Write a Python function `merge_intervals(intervals)` with type hints and docstring. Code only.",
        "Write a Python function `lru_cache_ttl(maxsize, ttl_sec)` decorator skeleton. Code only.",
    ]
    t0 = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
        futs = [ex.submit(stream_chat, model_id, p, 250, 0.2) for p in prompts]
        res = [f.result() for f in futs]
    wall = max(time.perf_counter() - t0, 1e-6)
    total_toks = sum(r["tokens"] for r in res)
    return {
        "wall_s": round(wall, 2),
        "total_tokens": total_toks,
        "agg_tps": round(total_toks / wall, 1),
        "per_stream_tps": [r["tps"] for r in res],
    }


results = []
for model_key, flags in MODELS:
    print(f"\n=== Benchmarking {model_key} ===", flush=True)
    run_cmd([LMS, "unload", "--all"])
    time.sleep(1.5)
    t_load0 = time.perf_counter()
    load_res = run_cmd([LMS, "load", model_key, *flags])
    load_s = round(time.perf_counter() - t_load0, 2)
    if load_res.returncode != 0:
        print(f"LOAD FAILED: {load_res.stderr[:300]}", flush=True)
        results.append({"model": model_key, "error": load_res.stderr[:300]})
        continue
    time.sleep(1.0)
    mid = get_loaded_id()
    status_out = run_cmd([LMS, "status"]).stdout.strip()
    print(f"Loaded id={mid} in {load_s}s", flush=True)
    # Warmup
    try:
        stream_chat(mid, "Say OK.", max_tokens=8, temperature=0.0)
    except Exception as e:
        print(f"Warmup err: {e}", flush=True)
    single = stream_chat(mid, CODING_PROMPT, max_tokens=450, temperature=0.2)
    tool = test_tool_call(mid)
    par = bench_parallel(mid)
    entry = {
        "model": model_key,
        "loaded_id": mid,
        "load_s": load_s,
        "single": single,
        "tool_call": tool,
        "parallel_2x": par,
        "status": status_out,
    }
    print(json.dumps(entry, indent=2), flush=True)
    results.append(entry)

with open("/Users/mberguer/.gemini/antigravity/brain/11a2a7c7-9b15-47f9-aea6-101e6e55f8fe/scratch/bench_results.json", "w") as f:
    json.dump(results, f, indent=2)
print("\n=== DONE ===", flush=True)
