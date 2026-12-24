# pip install mcp
import functools, hashlib, json, sys, time, uuid
from mcp.server import MCPServer

SECRET = {"password", "token", "api_key", "card_number"}

def log(**event):
    # stderr, never stdout: on a stdio server, stdout is the protocol itself.
    print(json.dumps(event), file=sys.stderr, flush=True)

def logged(tool):
    @functools.wraps(tool)
    def run(**args):
        call = uuid.uuid4().hex[:12]
        shown = {k: "[redacted]" if k in SECRET else v for k, v in args.items()}
        log(ts=time.time(), event="tool_call", call=call, tool=tool.__name__, args=shown)
        start = time.perf_counter()
        try:
            out = tool(**args)
        except Exception as e:
            log(ts=time.time(), event="tool_error", call=call, error=type(e).__name__)
            raise
        log(ts=time.time(), event="tool_result", call=call, ms=round((time.perf_counter() - start) * 1000, 1),
            result_sha256=hashlib.sha256(json.dumps(out).encode()).hexdigest())
        return out
    return run

server = MCPServer("orders")

@server.tool()
@logged
def refund(order: str, amount: str) -> str:
    """Refund an order."""
    return f"refunded {amount} on {order}"

if __name__ == "__main__":
    server.run()
