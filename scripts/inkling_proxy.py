#!/usr/bin/env python3
"""
Lightweight OpenAI-compatible proxy for Thinking Machines' Inkling 2 Mini on LM Studio.

LM Studio 0.4.24+1 runs Inkling-2-Mini-MLX via mlx-llm 1.15.2, but does not yet
parse Inkling 2's native special-token wire format:
  <|message_model|><|content_thinking|>...<|end_message|>
  <|message_model|><|content_text|>...<|end_message|>
  <|message_model|><tool><|content_invoke_tool_json|>{"name":...,"args":...}<|end_message|>

This proxy listens on 127.0.0.1:1235, forwards to LM Studio (127.0.0.1:1234),
and translates both streaming SSE and non-streaming responses into standard
OpenAI `reasoning_content`, `content`, and `tool_calls` (with `finish_reason="tool_calls"`).
Zero external dependencies (Python 3 stdlib only).
"""

import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

UPSTREAM = os.environ.get("INKLING_UPSTREAM", "http://127.0.0.1:1234")
HOST = os.environ.get("INKLING_PROXY_HOST", "127.0.0.1")
PORT = int(os.environ.get("INKLING_PROXY_PORT", "1235"))
DEFAULT_EFFORT = os.environ.get("INKLING_REASONING_EFFORT", "low")

BLOCK_RE = re.compile(r"<\|message_model\|>(.*?)<\|end_message\|>", re.DOTALL)
TOOL_RE = re.compile(r"^(.*?)<\|content_invoke_tool_json\|>(.*)$", re.DOTALL)


def parse_inkling_blocks(raw: str):
    """Parse complete raw Inkling 2 output into (reasoning, content, tool_calls)."""
    raw = raw.replace("<|content_model_end_sampling|>", "")
    reasoning_parts = []
    content_parts = []
    tool_calls = []

    matches = list(BLOCK_RE.finditer(raw))
    if not matches:
        # Fallback if model emitted plain text without special tags
        cleaned = raw.strip()
        return "", cleaned, []

    for m in matches:
        body = m.group(1)
        if body.startswith("<|content_thinking|>"):
            reasoning_parts.append(body[len("<|content_thinking|>"):])
        elif body.startswith("<|content_text|>"):
            content_parts.append(body[len("<|content_text|>"):])
        else:
            tm = TOOL_RE.match(body)
            if tm:
                header_name = tm.group(1).strip()
                payload_str = tm.group(2).strip()
                try:
                    obj = json.loads(payload_str)
                    fn_name = obj.get("name") or header_name
                    fn_args = obj.get("args") if "args" in obj else obj.get("arguments", {})
                    if not isinstance(fn_args, str):
                        fn_args = json.dumps(fn_args, ensure_ascii=False)
                except Exception:
                    fn_name = header_name or "unknown"
                    fn_args = payload_str
                tool_calls.append({
                    "id": f"call_ink_{uuid.uuid4().hex[:12]}",
                    "type": "function",
                    "function": {"name": fn_name, "arguments": fn_args},
                })
            else:
                content_parts.append(body)

    return "".join(reasoning_parts), "".join(content_parts), tool_calls


class InklingStreamParser:
    """Incremental state-machine parser for Inkling 2 special tokens over SSE."""

    def __init__(self):
        self.buf = ""
        self.mode = None  # None | 'thinking' | 'text' | 'tool'
        self.tool_header = ""
        self.tool_buf = ""
        self.tool_index = 0
        self.emitted_tool_calls = False

    def feed(self, text: str):
        """Yield OpenAI delta dicts as tokens arrive."""
        self.buf += text.replace("<|content_model_end_sampling|>", "")
        events = []

        while True:
            if self.mode is None:
                idx = self.buf.find("<|message_model|>")
                if idx == -1:
                    # Wait for opening tag unless buffer has clearly non-tag plain text
                    if len(self.buf) > 32 and "<|" not in self.buf:
                        events.append({"content": self.buf})
                        self.buf = ""
                    break
                # Discard any whitespace/prefix before <|message_model|>
                after = self.buf[idx + len("<|message_model|>"):]
                # Need to see which block tag follows
                if after.startswith("<|content_thinking|>"):
                    self.mode = "thinking"
                    self.buf = after[len("<|content_thinking|>"):]
                elif after.startswith("<|content_text|>"):
                    self.mode = "text"
                    self.buf = after[len("<|content_text|>"):]
                elif "<|content_invoke_tool_json|>" in after:
                    t_idx = after.find("<|content_invoke_tool_json|>")
                    self.tool_header = after[:t_idx].strip()
                    self.tool_buf = ""
                    self.mode = "tool"
                    self.buf = after[t_idx + len("<|content_invoke_tool_json|>"):]
                else:
                    # Wait for more tokens to disambiguate header
                    self.buf = self.buf[idx:]
                    break

            elif self.mode in ("thinking", "text"):
                end_idx = self.buf.find("<|end_message|>")
                if end_idx != -1:
                    chunk = self.buf[:end_idx]
                    if chunk:
                        key = "reasoning_content" if self.mode == "thinking" else "content"
                        events.append({key: chunk})
                    self.buf = self.buf[end_idx + len("<|end_message|>"):]
                    self.mode = None
                else:
                    # Flush safe prefix (keep last 20 chars in case <|end_message|> is split)
                    if len(self.buf) > 20:
                        safe = self.buf[:-20]
                        key = "reasoning_content" if self.mode == "thinking" else "content"
                        events.append({key: safe})
                        self.buf = self.buf[-20:]
                    break

            elif self.mode == "tool":
                end_idx = self.buf.find("<|end_message|>")
                if end_idx != -1:
                    self.tool_buf += self.buf[:end_idx]
                    self.buf = self.buf[end_idx + len("<|end_message|>"):]
                    payload_str = self.tool_buf.strip()
                    try:
                        obj = json.loads(payload_str)
                        fn_name = obj.get("name") or self.tool_header
                        fn_args = obj.get("args") if "args" in obj else obj.get("arguments", {})
                        if not isinstance(fn_args, str):
                            fn_args = json.dumps(fn_args, ensure_ascii=False)
                    except Exception as e:
                        sys.stderr.write(f"[inkling-proxy] JSON parse fallback for {self.tool_header}: {e}\n")
                        fn_name = self.tool_header or "unknown"
                        fn_args = payload_str
                    tc_id = f"call_ink_{uuid.uuid4().hex[:12]}"
                    sys.stderr.write(f"[inkling-proxy] EMIT tool[{self.tool_index}] name={fn_name} args_len={len(fn_args)}\n")
                    events.append({
                        "tool_calls": [{
                            "index": self.tool_index,
                            "id": tc_id,
                            "type": "function",
                            "function": {"name": fn_name, "arguments": ""},
                        }]
                    })
                    events.append({
                        "tool_calls": [{
                            "index": self.tool_index,
                            "function": {"arguments": fn_args},
                        }]
                    })
                    self.tool_index += 1
                    self.emitted_tool_calls = True
                    self.mode = None
                    self.tool_header = ""
                    self.tool_buf = ""
                else:
                    break

        return events

    def flush(self):
        events = []
        if self.mode in ("thinking", "text") and self.buf:
            key = "reasoning_content" if self.mode == "thinking" else "content"
            events.append({key: self.buf})
            self.buf = ""
        return events


def sanitize_request(payload: dict) -> dict:
    """Normalize OpenAI request for Inkling 2 Mini on LM Studio."""
    if "reasoning_effort" not in payload and DEFAULT_EFFORT:
        payload["reasoning_effort"] = DEFAULT_EFFORT
    # Ensure assistant messages with tool_calls have valid content/args
    msgs = payload.get("messages")
    if isinstance(msgs, list):
        for m in msgs:
            if m.get("role") == "assistant" and m.get("tool_calls"):
                for tc in m["tool_calls"]:
                    fn = tc.get("function", {})
                    if isinstance(fn.get("arguments"), dict):
                        fn["arguments"] = json.dumps(fn["arguments"], ensure_ascii=False)
    return payload


class ProxyHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        if os.environ.get("INKLING_PROXY_DEBUG"):
            sys.stderr.write(f"[inkling-proxy] {fmt % args}\n")

    def do_GET(self):
        url = f"{UPSTREAM}{self.path}"
        try:
            with urllib.request.urlopen(url, timeout=30) as resp:
                body = resp.read()
                self.send_response(resp.status)
                self.send_header("Content-Type", resp.headers.get("Content-Type", "application/json"))
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
        except Exception as e:
            err = json.dumps({"error": str(e)}).encode()
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(err)))
            self.end_headers()
            self.wfile.write(err)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw_body = self.rfile.read(length) if length > 0 else b"{}"
        try:
            payload = json.loads(raw_body)
        except Exception:
            payload = {}

        is_chat = self.path.startswith("/v1/chat/completions")
        is_stream = bool(payload.get("stream", False))
        if is_chat:
            payload = sanitize_request(payload)

        url = f"{UPSTREAM}{self.path}"
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )

        try:
            resp = urllib.request.urlopen(req, timeout=600)
        except urllib.error.HTTPError as e:
            err_body = e.read()
            self.send_response(e.code)
            self.send_header("Content-Type", e.headers.get("Content-Type", "application/json"))
            self.send_header("Content-Length", str(len(err_body)))
            self.end_headers()
            self.wfile.write(err_body)
            return
        except Exception as e:
            err = json.dumps({"error": str(e)}).encode()
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(err)))
            self.end_headers()
            self.wfile.write(err)
            return

        if not is_chat:
            body = resp.read()
            self.send_response(resp.status)
            self.send_header("Content-Type", resp.headers.get("Content-Type", "application/json"))
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            resp.close()
            return

        if not is_stream:
            data = json.loads(resp.read())
            resp.close()
            for ch in data.get("choices", []):
                msg = ch.get("message", {})
                raw_content = msg.get("content") or ""
                if "<|message_model|>" in raw_content:
                    reasoning, content, tool_calls = parse_inkling_blocks(raw_content)
                    msg["content"] = content if content else None
                    if reasoning:
                        msg["reasoning_content"] = reasoning
                    if tool_calls:
                        msg["tool_calls"] = tool_calls
                        ch["finish_reason"] = "tool_calls"
            out = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)
            return

        # Streaming SSE path
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()

        parser = InklingStreamParser()
        last_meta = {"id": f"chatcmpl-{uuid.uuid4().hex[:12]}", "model": payload.get("model", "inkling-2-mini-mlx"), "created": int(time.time())}
        sent_role = False

        def emit_sse(obj: dict):
            line = f"data: {json.dumps(obj, ensure_ascii=False)}\n\n".encode("utf-8")
            self.wfile.write(line)
            self.wfile.flush()

        try:
            for raw_line in resp:
                line = raw_line.decode("utf-8", errors="ignore").strip()
                if not line.startswith("data: "):
                    continue
                data_str = line[6:]
                if data_str == "[DONE]":
                    for ev in parser.flush():
                        emit_sse({
                            "id": last_meta["id"],
                            "object": "chat.completion.chunk",
                            "created": last_meta["created"],
                            "model": last_meta["model"],
                            "choices": [{"index": 0, "delta": ev, "finish_reason": None}],
                        })
                    self.wfile.write(b"data: [DONE]\n\n")
                    self.wfile.flush()
                    break

                try:
                    chunk = json.loads(data_str)
                except Exception:
                    continue

                last_meta["id"] = chunk.get("id", last_meta["id"])
                last_meta["model"] = chunk.get("model", last_meta["model"])
                last_meta["created"] = chunk.get("created", last_meta["created"])

                choices = chunk.get("choices") or []
                if not choices:
                    if chunk.get("usage"):
                        emit_sse(chunk)
                    continue

                ch = choices[0]
                delta = ch.get("delta") or {}
                finish_reason = ch.get("finish_reason")

                if delta.get("role") and not sent_role:
                    sent_role = True
                    emit_sse({
                        "id": last_meta["id"],
                        "object": "chat.completion.chunk",
                        "created": last_meta["created"],
                        "model": last_meta["model"],
                        "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}],
                    })

                if delta.get("content"):
                    for ev in parser.feed(delta["content"]):
                        emit_sse({
                            "id": last_meta["id"],
                            "object": "chat.completion.chunk",
                            "created": last_meta["created"],
                            "model": last_meta["model"],
                            "choices": [{"index": 0, "delta": ev, "finish_reason": None}],
                        })

                if finish_reason is not None:
                    for ev in parser.flush():
                        emit_sse({
                            "id": last_meta["id"],
                            "object": "chat.completion.chunk",
                            "created": last_meta["created"],
                            "model": last_meta["model"],
                            "choices": [{"index": 0, "delta": ev, "finish_reason": None}],
                        })
                    final_reason = "tool_calls" if parser.emitted_tool_calls else finish_reason
                    emit_sse({
                        "id": last_meta["id"],
                        "object": "chat.completion.chunk",
                        "created": last_meta["created"],
                        "model": last_meta["model"],
                        "choices": [{"index": 0, "delta": {}, "finish_reason": final_reason}],
                        **({"usage": chunk["usage"]} if chunk.get("usage") else {}),
                    })
        finally:
            resp.close()


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), ProxyHandler)
    print(f"Inkling 2 OpenAI proxy listening on http://{HOST}:{PORT} -> {UPSTREAM}", flush=True)
    server.serve_forever()
