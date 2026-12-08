import { describe, it, expect } from "vitest";
import * as sdk from "../index";
import * as webhooks from "../webhooks";
import vectors from "../../../kit/vernot-webhooks/vectors.json";

// The npm package is one bundle of src/vernot/index.ts, so whatever the webhooks
// module exports must reach users through that entry point.
describe("signed webhooks through the SDK entry point", () => {
  it("exports every webhooks name, unshadowed", () => {
    for (const [name, value] of Object.entries(webhooks)) {
      expect((sdk as Record<string, unknown>)[name], name).toBe(value);
    }
  });

  it("signs and verifies a webhook and an HTTP request with only SDK imports", async () => {
    const key = sdk.generateSigningKey("ml-dsa-44", new Uint8Array(32).fill(7));
    const keys = sdk.trustKeySet({ keys: [sdk.publicEntry(key)] });
    const ts = 1_764_800_000;
    const now = () => ts * 1000;
    const body = '{"type":"invoice.paid"}';
    const headers = sdk.signWebhook({ endpointId: "ep_1", msgId: "msg_1", timestamp: ts, body }, [key]);
    expect(await sdk.verifyWebhook({ endpointId: "ep_1", headers, body }, { keys, now })).toMatchObject({ ok: true });

    const req = { method: "POST", url: "https://api.example.com/v1/orders", headers: { "content-type": "application/json" }, body };
    const signed = sdk.signHttpMessage(req, [key], { created: ts });
    expect(await sdk.verifyHttpMessage({ ...req, headers: { ...req.headers, ...signed } }, { keys, now })).toMatchObject({ ok: true });
  });

  it("matches the receiver kit vectors", async () => {
    const v = vectors as { keys: Parameters<typeof sdk.trustKeySet>[0]["keys"]; cases: { name: string; endpoint_id: string; headers: Record<string, string>; body: string; expect: boolean }[] };
    const keys = sdk.trustKeySet({ keys: v.keys });
    for (const c of v.cases) {
      const now = () => Number(c.headers["webhook-timestamp"]) * 1000;
      const r = await sdk.verifyWebhook({ endpointId: c.endpoint_id, headers: c.headers, body: c.body }, { keys, now });
      expect(r.ok, c.name).toBe(c.expect);
    }
  });
});
