from collections.abc import Generator
from typing import Any

from dify_plugin import Tool
from dify_plugin.entities.tool import ToolInvokeMessage

from tools.signing import connect, sign_step


class SignToolCall(Tool):
    def _invoke(self, tool_parameters: dict[str, Any]) -> Generator[ToolInvokeMessage, None, None]:
        me, stamper = connect(self.runtime.credentials, bool(tool_parameters.get("require_stamp")))
        p = tool_parameters
        out = sign_step(me, stamper, p.get("tool_name", ""), p.get("tool_arguments"), p.get("tool_result"),
                        bool(p.get("is_error")), bool(p.get("require_stamp")))
        yield self.create_json_message(out)
        yield self.create_text_message(f"Signed {p['tool_name']}: trail {out['trail_id']}, stamp {out['stamps'][0]}.")
