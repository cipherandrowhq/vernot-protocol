# SPDX-License-Identifier: Apache-2.0
"""A local OpenAI-compatible chat endpoint that answers from a script. Each turn is text, or (tool name, arguments)."""
import json
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


@contextmanager
def fake_openai(*turns):
    left, seen = list(turns), []

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_POST(self):
            req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            seen.append(req)
            t = left.pop(0)
            calls = None if isinstance(t, str) else [{"index": 0, "id": f"call_{len(seen)}", "type": "function",
                                                      "function": {"name": t[0], "arguments": json.dumps(t[1])}}]
            msg = {"role": "assistant", "content": t if calls is None else None, "tool_calls": calls}
            stop = "tool_calls" if calls else "stop"
            base = {"id": "x", "created": 1, "model": "scripted"}
            if req.get("stream"):
                chunks = [{**base, "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": msg, "finish_reason": None}]},
                          {**base, "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {}, "finish_reason": stop}]}]
                body, kind = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n", "text/event-stream"
            else:
                body, kind = json.dumps({**base, "object": "chat.completion", "choices": [{"index": 0, "message": msg, "finish_reason": stop}],
                                         "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}), "application/json"
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body.encode())))
            self.end_headers()
            self.wfile.write(body.encode())

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{srv.server_address[1]}/v1", seen
    finally:
        srv.shutdown()
        srv.server_close()
