// SPDX-License-Identifier: Apache-2.0
// VERNOT with KaibanJS. The last block runs a real Team over a scripted model on a local HTTP server; it needs
// kaibanjs, which is not a dependency of this repo (the weekly compat run installs it, or set KAIBANJS to its bundle).
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { Trail, verifyTrail } from "../trail";
import { Stamper } from "../stampQueue";
import { vernotKaibanTools } from "../wrap/kaiban";

process.env.KAIBAN_TELEMETRY_OPT_OUT = "1";
const kaiban: any = await import(/* @vite-ignore */ process.env.KAIBANJS ?? "kaibanjs").catch(() => null);
const me = await createIdentity();
const peers = [publicRecord(me)];

class Refund {
  name = "issue_refund";
  description = "Refund an order.";
  schema = { type: "object", properties: { orderId: { type: "string" } } };
  ran: unknown[] = [];
  async invoke(input: any) {
    this.ran.push(input);
    if (input.orderId === "bad") throw new Error("no such order");
    return `refunded ${input.orderId}`;
  }
}
const refusing = () => new Stamper({
  apiUrl: "https://api.vernot.test", apiKey: "k", signerPublicKey: me.publicKey, blind: true,
  fetch: (async () => new Response(JSON.stringify({ stamped: false, reject_reason: "key_unknown" }), { status: 403 })) as typeof fetch,
} as ConstructorParameters<typeof Stamper>[0]);

describe("vernotKaibanTools", () => {
  it("signs the call and the result, and leaves the original tool alone", async () => {
    const trail = new Trail({ identity: me, peers });
    const tool = new Refund();
    const [wrapped] = vernotKaibanTools([tool], trail);
    expect(wrapped.description).toBe("Refund an order.");
    expect(await wrapped.invoke({ orderId: "A-1042" })).toBe("refunded A-1042");
    await tool.invoke({ orderId: "unsigned" });
    expect(trail.records.map((r) => r.kind)).toEqual(["tool_call", "tool_result"]);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });

  it("signs a tool's error and passes it on", async () => {
    const trail = new Trail({ identity: me, peers });
    await expect(vernotKaibanTools([new Refund()], trail)[0].invoke({ orderId: "bad" })).rejects.toThrow("no such order");
    expect(trail.records).toHaveLength(2);
  });

  it("does not run the tool when a required stamp is refused", async () => {
    const trail = new Trail({ identity: me, peers }, { stamper: refusing(), stamp: "required" });
    const tool = new Refund();
    await expect(vernotKaibanTools([tool], trail)[0].invoke({ orderId: "A-1" })).rejects.toThrow("stamp_failed");
    expect(tool.ran).toEqual([]);
  });

  it("returns the output, or the tool's own error, when only the result cannot be stamped", async () => {
    const said: string[] = [];
    for (const orderId of ["A-1", "bad"]) {
      let n = 0;
      const stamper = { stamp: async () => (n++ ? { status: "rejected", reason: "no" } : { status: "stamped", receipt: { id: "r" } }) };
      const tool = new Refund();
      const run = vernotKaibanTools([tool], new Trail({ identity: me, peers }, { stamper: stamper as any, stamp: "required" }), (m) => said.push(m))[0].invoke({ orderId });
      if (orderId === "bad") await expect(run).rejects.toThrow("no such order");
      else expect(await run).toBe("refunded A-1");
      expect(tool.ran).toHaveLength(1);
    }
    expect(said).toHaveLength(2);
  });

  it("refuses a tool it cannot sign, and signing twice", () => {
    const trail = new Trail({ identity: me, peers });
    expect(() => vernotKaibanTools([{ name: "x" } as any], trail)).toThrow(TypeError);
    expect(() => vernotKaibanTools(vernotKaibanTools([new Refund()], trail), trail)).toThrow("already signed");
  });
});

describe.skipIf(!kaiban)("a real KaibanJS team", () => {
  let server: Server, baseURL = "", turns: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; }).on("end", () => {
        turns.push(body);
        const content = JSON.stringify(turns.length === 1
          ? { thought: "Refund it.", action: "issue_refund", actionInput: { orderId: "A-1042" } }
          : { thought: "Done.", finalAnswer: "Order A-1042 was refunded." });
        res.setHeader("content-type", JSON.parse(body).stream ? "text/event-stream" : "application/json");
        const base = { id: "c1", created: 1, model: "scripted" };
        if (JSON.parse(body).stream) {
          res.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}\n\n`);
          res.end(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
        } else res.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  afterAll(() => { server.close(); });

  const start = async (trail: Trail, tool: Refund) => {
    turns = [];
    const agent = new kaiban.Agent({
      name: "Rae", role: "Support", goal: "Refund orders", background: "Support desk", tools: vernotKaibanTools([tool], trail),
      llmConfig: { provider: "openai", model: "scripted", apiKey: "test", apiBaseUrl: baseURL }, maxIterations: 4,
    });
    const task = new kaiban.Task({ description: "Refund order A-1042", expectedOutput: "Confirmation", agent });
    return new kaiban.Team({ name: "Desk", agents: [agent], tasks: [task], logLevel: "error" }).start();
  };

  it("runs the signed tool inside the agent's own loop", async () => {
    const trail = new Trail({ identity: me, peers });
    const tool = new Refund();
    const out = await start(trail, tool);
    expect(out.status).toBe("FINISHED");
    expect(tool.ran).toEqual([{ orderId: "A-1042" }]);
    expect(trail.records.map((r) => r.kind)).toEqual(["tool_call", "tool_result"]);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
    expect(turns[1]).toContain("refunded A-1042");
  });

  it("keeps the tool from running when the stamp is required and refused", async () => {
    const tool = new Refund();
    await start(new Trail({ identity: me, peers }, { stamper: refusing(), stamp: "required" }), tool);
    expect(tool.ran).toEqual([]);
    expect(turns.length).toBeGreaterThan(1);
  });
});
