#!/usr/bin/env python3
"""Fake Anthropic Messages API for the end-to-end browser test.

    python3 test/mock_claude.py            # listens on http://localhost:8766

Set the Claude server address in Athena Writer settings to http://localhost:8766
and the API key to "test-key". Standard library only. Each request body is
logged to stderr.

  GET  /v1/models/<id>  -> {"id": <id>} with the right key, else 401
  POST /v1/messages     -> 401 on a bad key; a calendar_event_link tool call when
                           tools are offered and the text mentions "calendar";
                           after a tool result, a rewrite that includes the link;
                           otherwise "REWRITTEN: <TEXT UPPERCASED>".
                           A body with output_config.format is a "Check with
                           Claude" request: edits from CHECK_FIXES per paragraph;
                           "[[refuse]]" -> stop_reason refusal, "[[garbage]]" ->
                           a text block that is not JSON.
  GET  /_stats          -> {"checks", "rewrites", "last_check", "last_check_body_keys"}
  POST /_reset          -> zeroes the stats
"""
import json
import os
import re
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get('MOCK_PORT', '8766'))
GOOD_KEY = "test-key"

# Case-sensitive fixes for check requests, matched as whole words:
# (before, after, type, why)
CHECK_FIXES = [
    ("hi,", "Hi,", "grammar", "Capitalize the first word"),
    ("i nee", "I need", "spelling", "Misspelled word"),
    ("somwethings things dont", "Some things don't", "spelling", "Misspelled words"),
    ("i inwant", "I want", "word", "Wrong word"),
    ("recieved", "received", "spelling", "Misspelled word"),
    ("teh", "the", "spelling", "Misspelled word"),
    ("alot", "a lot", "spelling", "Write \"a lot\" as two words"),
]

# Style edits, made only when the request's style_rules carry that rule id:
# (rule id, before, after, why)
STYLE_FIXES = [
    ("passive", "The report was written by the team", "The team wrote the report", "Active voice is more direct"),
    ("oxfordComma", "paper, and tape", "paper and tape", "No comma before the last item"),
    ("semicolons", "It was late, we left", "It was late; we left", "Two full sentences joined by a comma"),
]

STATS_LOCK = threading.Lock()
STATS = {"checks": 0, "rewrites": 0, "last_check": None, "last_check_body_keys": []}


def reset_stats():
    with STATS_LOCK:
        STATS.update({"checks": 0, "rewrites": 0, "last_check": None, "last_check_body_keys": []})


def check_edits(paragraph_number, text, rule_ids=()):
    """Edits for one paragraph, in reading order, never overlapping."""
    found = []
    for before, after, kind, why in CHECK_FIXES:
        pattern = r"(?<![A-Za-z])" + re.escape(before) + r"(?![A-Za-z])"
        for m in re.finditer(pattern, text):
            found.append((m.start(), m.end(), before, after, kind, why, ""))
    for rule, before, after, why in STYLE_FIXES:
        if rule not in rule_ids:
            continue
        for m in re.finditer(re.escape(before), text):
            found.append((m.start(), m.end(), before, after, "style", why, rule))
    if "[[badrule]]" in text:  # a style edit for a rule nobody asked for
        i = text.index("[[badrule]]")
        found.append((i, i + 11, "[[badrule]]", "made up", "style", "Invented rule", "not_a_rule"))
    found.sort(key=lambda f: (f[0], -(f[1] - f[0])))
    edits, end = [], -1
    for start, stop, before, after, kind, why, rule in found:
        if start < end:
            continue
        edits.append({"p": paragraph_number, "before": before, "after": after, "type": kind, "rule": rule, "why": why})
        end = stop
    return edits


def error_body(kind, message):
    return {"type": "error", "error": {"type": kind, "message": message}}


def message(content, stop_reason, model):
    return {
        "id": "msg_mock",
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": content,
        "stop_reason": stop_reason,
        "stop_sequence": None,
        "usage": {"input_tokens": 10, "output_tokens": 10},
    }


def text_of(content):
    if isinstance(content, str):
        return content
    return "".join(b.get("text", "") for b in content or [] if isinstance(b, dict) and b.get("type") == "text")


class Handler(BaseHTTPRequestHandler):
    server_version = "MockClaude/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("[mock] " + (fmt % args) + "\n")

    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Max-Age", "600")

    def reply(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def key_ok(self):
        return self.headers.get("x-api-key") == GOOD_KEY

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path.split("?")[0] == "/_stats":
            with STATS_LOCK:
                return self.reply(200, dict(STATS))
        m = re.match(r"^/v1/models/([^/?#]+)$", self.path)
        if not m:
            return self.reply(404, error_body("not_found_error", "Not found."))
        if not self.key_ok():
            return self.reply(401, error_body("authentication_error", "invalid x-api-key"))
        return self.reply(200, {"id": m.group(1), "type": "model", "display_name": m.group(1)})

    def do_POST(self):
        if self.path.split("?")[0] == "/_reset":
            reset_stats()
            return self.reply(200, {"ok": True})
        if self.path.split("?")[0] != "/v1/messages":
            return self.reply(404, error_body("not_found_error", "Not found."))
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length).decode("utf-8", "replace")
        sys.stderr.write("[mock] body " + raw + "\n")
        sys.stderr.flush()
        try:
            body = json.loads(raw)
        except ValueError:
            body = None
        is_check = isinstance(body, dict) and isinstance(body.get("output_config"), dict) \
            and bool(body["output_config"].get("format"))
        if isinstance(body, dict):
            with STATS_LOCK:
                STATS["checks" if is_check else "rewrites"] += 1
        if not self.key_ok():
            return self.reply(401, error_body("authentication_error", "invalid x-api-key"))
        if body is None:
            return self.reply(400, error_body("invalid_request_error", "Body is not JSON."))
        model = body.get("model") or "claude-opus-5-5"
        if is_check:
            return self.check(body, model)
        messages = body.get("messages") or []
        last = messages[-1] if messages else {}
        last_content = last.get("content")
        tool_results = [
            b for b in (last_content if isinstance(last_content, list) else [])
            if isinstance(b, dict) and b.get("type") == "tool_result"
        ]
        user_text = text_of(last_content)

        if tool_results:
            link = tool_results[0].get("content")
            if isinstance(link, list):
                link = text_of(link)
            out = "<rewrite>Let's meet Tuesday at 2 PM. Add it to your calendar: %s</rewrite>" % link
            return self.reply(200, message([{"type": "text", "text": out}], "end_turn", model))

        if body.get("tools") and "calendar" in user_text.lower():
            call = {
                "type": "tool_use",
                "id": "toolu_mock_1",
                "name": "calendar_event_link",
                "input": {"title": "Launch review", "start": "2026-12-22T14:00:00", "end": "2026-12-22T14:30:00"},
            }
            content = [{"type": "text", "text": "I'll make a calendar link."}, call]
            return self.reply(200, message(content, "tool_use", model))

        m = re.search(r"<text>\n?([\s\S]*?)\n?</text>", user_text)
        original = m.group(1) if m else user_text
        out = "<rewrite>REWRITTEN: %s</rewrite>" % original.upper()
        return self.reply(200, message([{"type": "text", "text": out}], "end_turn", model))

    def check(self, body, model):
        messages = body.get("messages") or []
        raw = text_of((messages[-1] if messages else {}).get("content"))
        try:
            content = json.loads(raw)
        except ValueError:
            content = None
        with STATS_LOCK:
            STATS["last_check"] = content
            STATS["last_check_body_keys"] = sorted(body.keys())
        if not isinstance(content, dict) or not isinstance(content.get("paragraphs"), list):
            return self.reply(400, error_body("invalid_request_error", "Check content is not JSON."))
        paragraphs = [p for p in content["paragraphs"] if isinstance(p, dict)]
        texts = [str(p.get("text", "")) for p in paragraphs]
        if any("[[refuse]]" in t for t in texts):
            return self.reply(200, message([], "refusal", model))
        if any("[[garbage]]" in t for t in texts):
            return self.reply(200, message([{"type": "text", "text": "Sure! Here are the edits: none"}], "end_turn", model))
        rules = content.get("style_rules") if isinstance(content.get("style_rules"), list) else []
        rule_ids = [r.get("id") for r in rules if isinstance(r, dict)]
        edits = []
        for p in paragraphs:
            edits.extend(check_edits(p.get("p"), str(p.get("text", "")), rule_ids))
        out = json.dumps({"edits": edits})
        return self.reply(200, message([{"type": "text", "text": out}], "end_turn", model))


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    sys.stderr.write("Mock Claude API on http://localhost:%d (key: %s)\n" % (PORT, GOOD_KEY))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
