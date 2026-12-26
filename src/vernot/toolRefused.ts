/**
 * Why a trail did not let a tool run. `Trail.call` throws one of these after signing the refusal as the call's result,
 * so the framework never runs the tool and the model can read the reason.
 */
export class ToolRefusedError extends Error {
  constructor(readonly code: "spend_limit" | "agent_stopped" | "stop_unknown", detail: string) {
    super(`${code}: ${detail} The call did not run.`);
    this.name = "ToolRefusedError";
  }
}

/** Someone pressed Stop for this agent in VERNOT Cloud. It works again once they press Start. */
export class AgentStoppedError extends ToolRefusedError {
  constructor(readonly tool: string) {
    super("agent_stopped", "This agent was stopped in the VERNOT Cloud dashboard.");
    this.name = "AgentStoppedError";
  }
}

/** VERNOT Cloud did not say that the agent may work, and this tool runs only when it does (`blockIfUnsure`). */
export class StopUnknownError extends ToolRefusedError {
  constructor(readonly tool: string) {
    super("stop_unknown", "VERNOT Cloud did not say that this agent may work. Try again in a few minutes.");
    this.name = "StopUnknownError";
  }
}
