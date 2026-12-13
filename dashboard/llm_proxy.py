"""Local Anthropic-Messages -> OpenAI-Chat-Completions translator.

Claude Code only speaks the Anthropic Messages API. Many providers (Liara,
OpenRouter, AvalAI, ...) only offer the OpenAI Chat Completions format. This
module runs a tiny HTTP server on 127.0.0.1 that Claude Code is pointed at via
ANTHROPIC_BASE_URL; it translates each request to the provider's OpenAI format
and translates the answer (streamed or not, text and tool calls) back.

Only reachable from this computer, and only with a random per-process token,
so the real provider key never leaves the dashboard process.

Standard library only.
"""

from __future__ import annotations

import json
import re
import secrets
import threading
import time
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = "local-" + secrets.token_urlsafe(24)
_state = {"up": None, "port": None}
_lock = threading.Lock()


def set_upstream(provider: dict | None) -> None:
    """provider: {base_url, api_key, model, small_model, max_tokens, extra_headers}"""
    with _lock:
        _state["up"] = dict(provider) if provider else None


def get_upstream() -> dict | None:
    with _lock:
        return dict(_state["up"]) if _state["up"] else None


def base_url() -> str | None:
    return f"http://127.0.0.1:{_state['port']}" if _state["port"] else None


# --------------------------------------------------------------------------- request: anthropic -> openai

def _clean_schema(s):
    if isinstance(s, dict):
        return {k: _clean_schema(v) for k, v in s.items() if k not in ("$schema",)}
    if isinstance(s, list):
        return [_clean_schema(x) for x in s]
    return s


def _safe_id(v) -> str:
    v = str(v or "")
    return re.sub(r"[^A-Za-z0-9_-]", "_", v) or "toolu_" + uuid.uuid4().hex[:20]


def _image_part(b):
    src = b.get("source") or {}
    if src.get("type") == "base64":
        return {"type": "image_url", "image_url": {"url": f"data:{src.get('media_type', 'image/png')};base64,{src.get('data', '')}"}}
    if src.get("type") == "url":
        return {"type": "image_url", "image_url": {"url": src.get("url", "")}}
    return {"type": "text", "text": "[image omitted]"}


def _document_part(b):
    src = b.get("source") or {}
    if src.get("type") == "base64" and "pdf" in str(src.get("media_type", "")):
        return {"type": "file", "file": {"filename": (b.get("title") or "document") + ".pdf",
                                         "file_data": f"data:application/pdf;base64,{src.get('data', '')}"}}
    if src.get("type") == "text":
        return {"type": "text", "text": src.get("data", "")}
    if src.get("type") == "content" and isinstance(src.get("content"), list):
        return {"type": "text", "text": "\n".join(x.get("text", "") for x in src["content"] if isinstance(x, dict))}
    return {"type": "text", "text": "[document omitted]"}


def _tool_result(b):
    c = b.get("content")
    if isinstance(c, str):
        return c, []
    texts, imgs = [], []
    for x in c or []:
        if not isinstance(x, dict):
            continue
        if x.get("type") == "text":
            texts.append(x.get("text", ""))
        elif x.get("type") == "image":
            imgs.append(_image_part(x))
        elif x.get("type") == "document":
            imgs.append(_document_part(x))
    return "\n".join(texts), imgs


def _pick_model(requested: str, up: dict) -> str:
    main, small = up.get("model") or requested, up.get("small_model") or ""
    if requested in (main, small):
        return requested
    if small and "haiku" in (requested or "").lower():
        return small
    return main


def to_openai(body: dict, up: dict) -> dict:
    msgs = []
    system = body.get("system")
    if system:
        text = system if isinstance(system, str) else "\n\n".join(
            b.get("text", "") for b in system if isinstance(b, dict) and b.get("type") == "text")
        if text.strip():
            msgs.append({"role": "system", "content": text})
    for m in body.get("messages") or []:
        role, content = m.get("role"), m.get("content")
        if isinstance(content, str):
            msgs.append({"role": role, "content": content})
            continue
        if role == "system":
            text = "\n\n".join(b.get("text", "") for b in content or [] if isinstance(b, dict) and b.get("type") == "text")
            if text.strip():
                msgs.append({"role": "system", "content": text})
            continue
        if role == "assistant":
            texts, calls = [], []
            for b in content or []:
                t = b.get("type")
                if t == "text":
                    texts.append(b.get("text", ""))
                elif t in ("tool_use", "server_tool_use"):
                    calls.append({"id": _safe_id(b.get("id")), "type": "function",
                                  "function": {"name": b.get("name", ""),
                                               "arguments": json.dumps(b.get("input") or {}, ensure_ascii=False)}})
            msg = {"role": "assistant", "content": "".join(texts) or None}
            if calls:
                msg["tool_calls"] = calls
            if msg["content"] is None and not calls:
                continue  # thinking-only turn
            msgs.append(msg)
            continue
        parts, late = [], []
        for b in content or []:
            t = b.get("type")
            if t == "text":
                parts.append({"type": "text", "text": b.get("text", "")})
            elif t == "image":
                parts.append(_image_part(b))
            elif t == "document":
                parts.append(_document_part(b))
            elif t == "tool_result":
                text, extra = _tool_result(b)
                msgs.append({"role": "tool", "tool_call_id": _safe_id(b.get("tool_use_id")),
                             "content": ("[tool error] " if b.get("is_error") else "") + (text or "(no output)")})
                late += extra
        if late:
            parts = [{"type": "text", "text": "(Attachments returned by the tool calls above.)"}] + late + parts
        if parts:
            if all(p["type"] == "text" for p in parts):
                msgs.append({"role": "user", "content": "\n\n".join(p["text"] for p in parts)})
            else:
                msgs.append({"role": "user", "content": parts})
    out = {"model": _pick_model(body.get("model", ""), up), "messages": msgs}
    mt = body.get("max_tokens")
    cap = int(up.get("max_tokens") or 0)
    if mt:
        out["max_tokens"] = min(int(mt), cap) if cap else int(mt)
    for k in ("temperature", "top_p"):
        if body.get(k) is not None:
            out[k] = body[k]
    if body.get("stop_sequences"):
        out["stop"] = body["stop_sequences"][:4]
    tools = [t for t in body.get("tools") or [] if t.get("type") in (None, "custom") and t.get("name")]
    if tools:
        out["tools"] = [{"type": "function", "function": {
            "name": t["name"], "description": (t.get("description") or "")[:8000],
            "parameters": _clean_schema(t.get("input_schema") or {"type": "object", "properties": {}})}} for t in tools]
        tc = body.get("tool_choice") or {}
        if tc.get("type") == "any":
            out["tool_choice"] = "required"
        elif tc.get("type") == "tool" and tc.get("name"):
            out["tool_choice"] = {"type": "function", "function": {"name": tc["name"]}}
        elif tc.get("type") == "none":
            out["tool_choice"] = "none"
    if body.get("stream"):
        out["stream"] = True
        out["stream_options"] = {"include_usage": True}
    return out


# --------------------------------------------------------------------------- response: openai -> anthropic

STOP = {"stop": "end_turn", "length": "max_tokens", "tool_calls": "tool_use", "function_call": "tool_use",
        "content_filter": "refusal", None: "end_turn"}


def _args(s):
    if isinstance(s, dict):
        return s
    try:
        v = json.loads(s or "{}")
        return v if isinstance(v, dict) else {"value": v}
    except json.JSONDecodeError:
        return {"_raw": s}


def _usage(u):
    u = u or {}
    cached = ((u.get("prompt_tokens_details") or {}).get("cached_tokens")) or 0
    return {"input_tokens": max(0, int(u.get("prompt_tokens") or 0) - int(cached)),
            "output_tokens": int(u.get("completion_tokens") or 0),
            "cache_read_input_tokens": int(cached), "cache_creation_input_tokens": 0}


def from_openai(data: dict, model: str) -> dict:
    ch = (data.get("choices") or [{}])[0]
    msg = ch.get("message") or {}
    content = []
    c = msg.get("content")
    if isinstance(c, list):
        c = "".join(x.get("text", "") for x in c if isinstance(x, dict))
    if c:
        content.append({"type": "text", "text": c})
    calls = msg.get("tool_calls") or []
    for tc in calls:
        fn = tc.get("function") or {}
        content.append({"type": "tool_use", "id": _safe_id(tc.get("id")), "name": fn.get("name", ""),
                        "input": _args(fn.get("arguments"))})
    stop = "tool_use" if calls else STOP.get(ch.get("finish_reason"), "end_turn")
    return {"id": "msg_" + uuid.uuid4().hex[:24], "type": "message", "role": "assistant", "model": model,
            "content": content or [{"type": "text", "text": ""}], "stop_reason": stop, "stop_sequence": None,
            "usage": _usage(data.get("usage"))}


class StreamTranslator:
    """Feeds OpenAI stream chunks, yields Anthropic SSE (event, data) pairs."""

    def __init__(self, model):
        self.model = model
        self.idx = -1
        self.open = None          # ("text",) or ("tool", openai_index)
        self.tools = {}           # openai tool index -> anthropic block index
        self.stop = None
        self.usage = {}
        self.saw_tool = False

    def start(self):
        yield "message_start", {"type": "message_start", "message": {
            "id": "msg_" + uuid.uuid4().hex[:24], "type": "message", "role": "assistant", "model": self.model,
            "content": [], "stop_reason": None, "stop_sequence": None,
            "usage": {"input_tokens": 0, "output_tokens": 0}}}

    def _close(self):
        if self.open is not None:
            yield "content_block_stop", {"type": "content_block_stop", "index": self.idx}
            self.open = None

    def feed(self, chunk: dict):
        if chunk.get("usage"):
            self.usage = chunk["usage"]
        for ch in chunk.get("choices") or []:
            d = ch.get("delta") or {}
            text = d.get("content")
            if isinstance(text, list):
                text = "".join(x.get("text", "") for x in text if isinstance(x, dict))
            if text:
                if self.open != ("text",):
                    yield from self._close()
                    self.idx += 1
                    self.open = ("text",)
                    yield "content_block_start", {"type": "content_block_start", "index": self.idx,
                                                  "content_block": {"type": "text", "text": ""}}
                yield "content_block_delta", {"type": "content_block_delta", "index": self.idx,
                                              "delta": {"type": "text_delta", "text": text}}
            for tc in d.get("tool_calls") or []:
                oi = tc.get("index")
                if oi is None:  # some providers omit the index
                    if tc.get("id") or not (self.open and self.open[0] == "tool"):
                        oi = ("auto", len(self.tools))
                    else:
                        oi = self.open[1]
                fn = tc.get("function") or {}
                if oi not in self.tools:
                    yield from self._close()
                    self.idx += 1
                    self.tools[oi] = self.idx
                    self.open = ("tool", oi)
                    self.saw_tool = True
                    yield "content_block_start", {"type": "content_block_start", "index": self.idx, "content_block": {
                        "type": "tool_use", "id": _safe_id(tc.get("id")), "name": fn.get("name", ""), "input": {}}}
                elif self.open != ("tool", oi):
                    continue  # late fragment for a block already closed; cannot reopen
                args = fn.get("arguments")
                if args:
                    if isinstance(args, dict):
                        args = json.dumps(args, ensure_ascii=False)
                    yield "content_block_delta", {"type": "content_block_delta", "index": self.idx,
                                                  "delta": {"type": "input_json_delta", "partial_json": args}}
            if ch.get("finish_reason"):
                self.stop = ch["finish_reason"]

    def finish(self):
        yield from self._close()
        stop = "tool_use" if self.saw_tool else STOP.get(self.stop, "end_turn")
        u = _usage(self.usage)
        yield "message_delta", {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None},
                                "usage": {"output_tokens": u["output_tokens"], "input_tokens": u["input_tokens"],
                                          "cache_read_input_tokens": u["cache_read_input_tokens"]}}
        yield "message_stop", {"type": "message_stop"}


# --------------------------------------------------------------------------- upstream calls

def _upstream_request(up: dict, payload: dict, stream: bool):
    url = up["base_url"].rstrip("/") + "/chat/completions"
    headers = {"Content-Type": "application/json", "Authorization": f"Bearer {up.get('api_key', '')}",
               "Accept": "text/event-stream" if stream else "application/json", "User-Agent": "ai-job-search-dashboard"}
    for line in str(up.get("extra_headers") or "").splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip()] = v.strip()
    req = urllib.request.Request(url, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"), headers=headers)
    return urllib.request.urlopen(req, timeout=600)


def call_upstream(up: dict, payload: dict, stream: bool):
    """Returns (response, None) or (None, (status, message))."""
    for attempt in range(2):
        try:
            return _upstream_request(up, payload, stream), None
        except urllib.error.HTTPError as e:
            msg = e.read().decode("utf-8", "replace")[:2000]
            if attempt == 0 and e.code == 400 and "stream_options" in payload and "stream_options" in msg:
                payload = {k: v for k, v in payload.items() if k != "stream_options"}
                continue
            return None, (e.code, msg or e.reason)
        except Exception as e:  # noqa: BLE001
            return None, (502, f"cannot reach provider: {e}")
    return None, (502, "provider failed")


ERR_TYPE = {400: "invalid_request_error", 401: "authentication_error", 403: "permission_error",
            404: "not_found_error", 413: "request_too_large", 429: "rate_limit_error", 529: "overloaded_error"}


# --------------------------------------------------------------------------- HTTP

class ProxyHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, *a):
        pass

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _err(self, code, msg):
        self._json(code, {"type": "error", "error": {"type": ERR_TYPE.get(code, "api_error"), "message": str(msg)[:2000]}})

    def _auth(self):
        if self.client_address[0] not in ("127.0.0.1", "::1"):
            return False
        key = self.headers.get("x-api-key") or ""
        auth = self.headers.get("Authorization") or ""
        return secrets.compare_digest(key, TOKEN) or secrets.compare_digest(auth, "Bearer " + TOKEN)

    def do_HEAD(self):
        self.send_response(200)
        self.end_headers()

    def do_GET(self):
        up = get_upstream()
        if self.path.split("?")[0].rstrip("/") == "/v1/models" and up and self._auth():
            ids = [m for m in (up.get("model"), up.get("small_model")) if m]
            return self._json(200, {"data": [{"type": "model", "id": i, "display_name": i,
                                              "created_at": "2025-01-01T00:00:00Z"} for i in ids],
                                    "has_more": False, "first_id": ids[0] if ids else None,
                                    "last_id": ids[-1] if ids else None})
        return self._json(200, {"ok": True})

    def do_POST(self):
        if not self._auth():
            return self._err(401, "invalid local token")
        up = get_upstream()
        if not up:
            return self._err(503, "no OpenAI-compatible provider is active in the dashboard")
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n).decode("utf-8") or "{}")
        except (ValueError, json.JSONDecodeError):
            return self._err(400, "bad JSON")
        path = self.path.split("?")[0].rstrip("/")
        if path == "/v1/messages/count_tokens":
            return self._json(200, {"input_tokens": max(1, len(json.dumps(body, ensure_ascii=False)) // 4)})
        if path != "/v1/messages":
            return self._err(404, f"unsupported path {path}")
        payload = to_openai(body, up)
        stream = bool(body.get("stream"))
        resp, err = call_upstream(up, payload, stream)
        if err:
            return self._err(err[0] if err[0] in ERR_TYPE or err[0] >= 500 else 400, f"provider error {err[0]}: {err[1]}")
        model = body.get("model") or payload["model"]
        if not stream:
            try:
                data = json.loads(resp.read().decode("utf-8"))
            except json.JSONDecodeError:
                return self._err(502, "provider returned non-JSON")
            if data.get("error"):
                return self._err(502, json.dumps(data["error"], ensure_ascii=False))
            return self._json(200, from_openai(data, model))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        tr = StreamTranslator(model)

        def emit(events):
            for ev, data in events:
                self.wfile.write(f"event: {ev}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode("utf-8"))
            self.wfile.flush()

        try:
            emit(tr.start())
            for raw in resp:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    chunk = json.loads(data)
                except json.JSONDecodeError:
                    continue
                if chunk.get("error"):
                    emit([("error", {"type": "error", "error": {"type": "api_error",
                                                                "message": json.dumps(chunk["error"], ensure_ascii=False)[:1000]}})])
                    return
                emit(tr.feed(chunk))
            emit(tr.finish())
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            resp.close()


def start(port: int = 0) -> int:
    srv = ThreadingHTTPServer(("127.0.0.1", port), ProxyHandler)
    srv.daemon_threads = True
    _state["port"] = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return _state["port"]


# --------------------------------------------------------------------------- helpers for the dashboard

def test_provider(p: dict) -> dict:
    """One tiny request in the provider's own format. Returns {ok, ms, reply|error}."""
    t0 = time.time()
    try:
        if p.get("kind") == "openai":
            resp, err = call_upstream(p, {"model": p.get("model"), "max_tokens": 20,
                                          "messages": [{"role": "user", "content": "Reply with the single word: OK"}]}, False)
            if err:
                return {"ok": False, "error": f"HTTP {err[0]}: {err[1][:400]}"}
            data = json.loads(resp.read().decode("utf-8"))
            reply = ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        else:
            url = p["base_url"].rstrip("/") + "/v1/messages"
            headers = {"Content-Type": "application/json", "anthropic-version": "2023-06-01"}
            if p.get("auth") == "x-api-key":
                headers["x-api-key"] = p.get("api_key", "")
            else:
                headers["Authorization"] = "Bearer " + p.get("api_key", "")
            req = urllib.request.Request(url, data=json.dumps({
                "model": p.get("model"), "max_tokens": 20,
                "messages": [{"role": "user", "content": "Reply with the single word: OK"}]}).encode(), headers=headers)
            try:
                data = json.loads(urllib.request.urlopen(req, timeout=60).read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                return {"ok": False, "error": f"HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:400]}"}
            reply = "".join(b.get("text", "") for b in data.get("content") or [] if isinstance(b, dict))
        return {"ok": True, "ms": int((time.time() - t0) * 1000), "reply": reply[:200]}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)[:400]}


def list_models(p: dict) -> dict:
    try:
        if p.get("kind") == "openai":
            url = p["base_url"].rstrip("/") + "/models"
            headers = {"Authorization": "Bearer " + p.get("api_key", "")}
        else:
            url = p["base_url"].rstrip("/") + "/v1/models"
            headers = {"anthropic-version": "2023-06-01"}
            if p.get("auth") == "x-api-key":
                headers["x-api-key"] = p.get("api_key", "")
            else:
                headers["Authorization"] = "Bearer " + p.get("api_key", "")
        data = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=30).read().decode("utf-8"))
        items = data.get("data") if isinstance(data, dict) else data
        ids = sorted({str(m.get("id")) for m in items or [] if isinstance(m, dict) and m.get("id")})
        return {"ok": True, "models": ids[:500]}
    except urllib.error.HTTPError as e:
        return {"ok": False, "error": f"HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:300]}"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)[:300]}
