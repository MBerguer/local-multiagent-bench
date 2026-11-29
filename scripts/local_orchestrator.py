#!/usr/bin/env python3
"""
Lean, hardware-optimized Local Multi-Agent Orchestrator for Apple Silicon (LM Studio).

Designed to minimize prompt/tool-schema overhead (~700 tokens vs ~15K-25K in heavy IDE
harnesses) while exercising true parallel subagent delegation against LM Studio's
`--parallel 4` slots.

Zero external dependencies (Python 3 stdlib only).
"""

import argparse
import concurrent.futures
import json
import os
import pathlib
import subprocess
import sys
import time
import urllib.error
import urllib.request

ORCHESTRATOR_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": "Write or overwrite a file relative to the project directory.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Relative path, e.g. CONTRACT.md"},
                    "content": {"type": "string", "description": "Full file content"},
                },
                "required": ["path", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read a file relative to the project directory.",
            "parameters": {
                "type": "object",
                "properties": {"path": {"type": "string"}},
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_bash",
            "description": "Run a shell command in the project directory (e.g. node --test, ls).",
            "parameters": {
                "type": "object",
                "properties": {"command": {"type": "string"}},
                "required": ["command"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "delegate_parallel",
            "description": (
                "Dispatch multiple independent subtasks to local subagents in parallel. "
                "Each subtask runs concurrently on its own LM Studio slot with write_file, "
                "read_file, and run_bash tools."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "subtasks": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "name": {"type": "string", "description": "Short subtask name (e.g. backend, frontend, tests)"},
                                "brief": {"type": "string", "description": "Complete, self-contained instructions including exact file paths and API contract"},
                            },
                            "required": ["name", "brief"],
                        },
                    }
                },
                "required": ["subtasks"],
            },
        },
    },
]

SUBAGENT_TOOLS = [t for t in ORCHESTRATOR_TOOLS if t["function"]["name"] != "delegate_parallel"]


def safe_path(root: pathlib.Path, rel: str) -> pathlib.Path:
    p = (root / rel).resolve()
    if not str(p).startswith(str(root.resolve())):
        raise ValueError(f"Path escapes project root: {rel}")
    return p


def exec_tool(root: pathlib.Path, name: str, args: dict) -> str:
    try:
        if name == "write_file":
            p = safe_path(root, args["path"])
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(args["content"], encoding="utf-8")
            return f"Wrote {args['path']} ({len(args['content'])} bytes)"
        if name == "read_file":
            p = safe_path(root, args["path"])
            if not p.exists():
                return f"ERROR: File not found: {args['path']}"
            text = p.read_text(encoding="utf-8")
            return text[:12000] if len(text) > 12000 else text
        if name == "run_bash":
            res = subprocess.run(
                args["command"],
                shell=True,
                cwd=str(root),
                capture_output=True,
                text=True,
                timeout=60,
            )
            out = (res.stdout + "\n" + res.stderr).strip()
            return f"EXIT={res.returncode}\n{out[:8000]}"
        return f"ERROR: Unknown tool {name}"
    except Exception as e:
        return f"ERROR: {e}"


def call_llm(api_url: str, model: str, messages: list, tools: list, temperature: float, max_tokens: int, extra_body: dict):
    payload = {
        "model": model,
        "messages": messages,
        "tools": tools,
        "tool_choice": "auto",
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": False,
    }
    payload.update(extra_body)
    req = urllib.request.Request(
        f"{api_url.rstrip('/')}/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=900) as resp:
        data = json.loads(resp.read())
    elapsed = round(time.perf_counter() - t0, 2)
    ch = data["choices"][0]
    usage = data.get("usage") or {}
    return ch["message"], ch.get("finish_reason"), usage, elapsed


def run_agent_loop(
    role_name: str,
    system_prompt: str,
    user_prompt: str,
    root: pathlib.Path,
    api_url: str,
    model: str,
    tools: list,
    temperature: float,
    max_tokens: int,
    max_turns: int,
    extra_body: dict,
    delegate_fn=None,
):
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]
    stats = {
        "role": role_name,
        "turns": 0,
        "tool_calls": 0,
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "llm_time_s": 0.0,
        "subagents": [],
    }
    t_start = time.perf_counter()

    for turn in range(1, max_turns + 1):
        stats["turns"] = turn
        msg, finish, usage, dt = call_llm(api_url, model, messages, tools, temperature, max_tokens, extra_body)
        stats["llm_time_s"] = round(stats["llm_time_s"] + dt, 2)
        stats["prompt_tokens"] += usage.get("prompt_tokens", 0)
        stats["completion_tokens"] += usage.get("completion_tokens", 0)

        tcs = msg.get("tool_calls") or []
        content = msg.get("content") or ""
        print(
            f"[{role_name}] turn={turn} dt={dt}s finish={finish} tcs={len(tcs)} "
            f"in={usage.get('prompt_tokens',0)} out={usage.get('completion_tokens',0)}",
            flush=True,
        )

        assistant_msg = {"role": "assistant", "content": content if content else None}
        if tcs:
            assistant_msg["tool_calls"] = tcs
        messages.append(assistant_msg)

        if not tcs:
            stats["wall_s"] = round(time.perf_counter() - t_start, 2)
            stats["final_text"] = content[:1500]
            return stats

        for tc in tcs:
            stats["tool_calls"] += 1
            fn = tc["function"]
            fn_name = fn["name"]
            raw_args = fn.get("arguments", "{}")
            try:
                args = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
            except Exception as e:
                result = f"ERROR parsing JSON arguments: {e}"
                messages.append({"role": "tool", "tool_call_id": tc["id"], "name": fn_name, "content": result})
                continue

            if fn_name == "delegate_parallel" and delegate_fn is not None:
                subtasks = args.get("subtasks") or []
                print(f"[{role_name}] >>> Delegating {len(subtasks)} subtasks in PARALLEL: {[s.get('name') for s in subtasks]}", flush=True)
                sub_results, sub_stats = delegate_fn(subtasks)
                stats["subagents"].extend(sub_stats)
                result = json.dumps(sub_results, ensure_ascii=False)
            else:
                print(f"[{role_name}]   tool={fn_name} arg={list(args.keys())}", flush=True)
                result = exec_tool(root, fn_name, args)

            messages.append({
                "role": "tool",
                "tool_call_id": tc["id"],
                "name": fn_name,
                "content": result,
            })

    stats["wall_s"] = round(time.perf_counter() - t_start, 2)
    stats["final_text"] = "MAX_TURNS_REACHED"
    return stats


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--api-url", default="http://127.0.0.1:1234/v1")
    ap.add_argument("--model", required=True)
    ap.add_argument("--dir", required=True)
    ap.add_argument("--prompt-file", required=True)
    ap.add_argument("--temperature", type=float, default=0.3)
    ap.add_argument("--max-tokens", type=int, default=8192)
    ap.add_argument("--reasoning-effort", default=None)
    ap.add_argument("--out-json", required=True)
    args = ap.parse_args()

    root = pathlib.Path(args.dir).resolve()
    root.mkdir(parents=True, exist_ok=True)
    prompt_text = pathlib.Path(args.prompt_file).read_text(encoding="utf-8")

    extra_body = {}
    if args.reasoning_effort:
        extra_body["reasoning_effort"] = args.reasoning_effort

    orch_system = (
        "You are a decisive senior engineering orchestrator running locally. "
        "Keep internal reasoning brief and act immediately with tool calls. "
        "Step 1: Call `delegate_parallel` ONCE with 3 subtasks (backend, frontend, tests) "
        "giving all 3 subagents the EXACT same shared API contract (exact status values: "
        "'todo', 'in_progress', 'done'; exact JSON response shapes; exact endpoints). "
        "Step 2: After subagents finish, run `node --test` via `run_bash`. "
        "Step 3: Fix any integration or test failures directly with `read_file`/`write_file` "
        "and re-run `node --test` until 100% pass. Then give a concise summary."
    )

    sub_system = (
        "You are a focused local coding subagent. Keep reasoning brief and write clean, "
        "complete, production-ready files using `write_file` immediately. Follow the exact "
        "shared API contract in your brief (status values MUST be 'todo', 'in_progress', 'done'). "
        "After writing your files, reply concisely with the files created."
    )

    def delegate_fn(subtasks):
        t0 = time.perf_counter()
        results = {}
        sub_stats = []

        def _run_one(st):
            name = st.get("name", "worker")
            brief = st.get("brief", "")
            st_stats = run_agent_loop(
                role_name=f"sub:{name}",
                system_prompt=sub_system,
                user_prompt=brief,
                root=root,
                api_url=args.api_url,
                model=args.model,
                tools=SUBAGENT_TOOLS,
                temperature=args.temperature,
                max_tokens=args.max_tokens,
                max_turns=8,
                extra_body=extra_body,
            )
            return name, st_stats

        with concurrent.futures.ThreadPoolExecutor(max_workers=min(3, max(1, len(subtasks)))) as ex:
            futs = [ex.submit(_run_one, st) for st in subtasks]
            for f in concurrent.futures.as_completed(futs):
                name, st_stats = f.result()
                sub_stats.append(st_stats)
                results[name] = {
                    "turns": st_stats["turns"],
                    "tool_calls": st_stats["tool_calls"],
                    "wall_s": st_stats["wall_s"],
                    "summary": st_stats.get("final_text", "")[:400],
                }
        print(f"[orchestrator] <<< Parallel batch finished in {round(time.perf_counter()-t0, 2)}s", flush=True)
        return results, sub_stats

    t0 = time.perf_counter()
    report = run_agent_loop(
        role_name="orchestrator",
        system_prompt=orch_system,
        user_prompt=prompt_text,
        root=root,
        api_url=args.api_url,
        model=args.model,
        tools=ORCHESTRATOR_TOOLS,
        temperature=args.temperature,
        max_tokens=args.max_tokens,
        max_turns=12,
        extra_body=extra_body,
        delegate_fn=delegate_fn,
    )
    report["total_wall_s"] = round(time.perf_counter() - t0, 2)
    report["model"] = args.model
    report["api_url"] = args.api_url

    out_path = pathlib.Path(args.out_json)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"\n=== DONE model={args.model} total_wall_s={report['total_wall_s']}s ===", flush=True)


if __name__ == "__main__":
    main()
