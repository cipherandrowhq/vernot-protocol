import asyncio
import json
import time

from semantic_kernel import Kernel
from semantic_kernel.connectors.ai import FunctionChoiceBehavior
from semantic_kernel.connectors.ai.open_ai import (
    OpenAIChatCompletion,
    OpenAIChatPromptExecutionSettings,
)
from semantic_kernel.contents import ChatHistory
from semantic_kernel.functions import kernel_function
from vernot import Trail, Vernot, load_or_create_identity, public_record
from vernot.semantic_kernel import VernotKernelFilter

# the agent's signing key, made on the first run
me = load_or_create_identity()
peers = [public_record(me)]
# the public half, for whoever checks the record
with open("agent-key.json", "w") as f:
    json.dump(peers[0].to_json(), f)
trail = Trail(Vernot(me, peers), path=f"trail-{int(time.time())}.jsonl")


class Invoices:
    @kernel_function(description="Approve an invoice for payment, in dollars.")
    def approve_invoice(self, invoice: str, amount: float) -> str:
        return f"{invoice} approved for {amount}"


async def main():
    kernel, chat = Kernel(), OpenAIChatCompletion(ai_model_id="gpt-4.1-mini")
    kernel.add_service(chat)
    kernel.add_plugin(Invoices(), "invoices")
    signing = VernotKernelFilter(trail=trail)
    # after your own filters, so it signs what really runs
    signing.register(kernel)

    history = ChatHistory()
    history.add_user_message("Approve invoice INV-77 for 310 dollars.")
    settings = OpenAIChatPromptExecutionSettings(
        function_choice_behavior=FunctionChoiceBehavior.Auto()
    )
    answer = await chat.get_chat_message_content(
        history, settings, kernel=kernel
    )
    # the final answer, signed too
    signing.output(str(answer))
    # signs a closing record, so a missing ending shows
    trail.seal()
    print(answer)


asyncio.run(main())
