import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { healthStatusCode, vernotHealth, type HealthProbes } from "../health";

const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const ok = async () => true;
const probes = (o: Partial<HealthProbes> = {}): HealthProbes => ({
  monitorBound: true,
  receiptLog: async () => ({ latestAnchorAt: "2026-12-15T11:17:00.000Z" }),
  revocationLog: ok, registry: ok, witnesses: () => 0, now: NOW, ...o,
});
const SEED = "ab".repeat(32);
const full = { AGENT_CONTROLS: "1", VERNOT_CONTROL_ROOT_SECRET: "s".repeat(40), MONITOR_CLOUD: "1", VERNOT_ANCHOR_ENABLED: "true", VERNOT_LOG_WITNESS_SEED: SEED, VERNOT_WITNESSES: "[]", CF_VERSION_METADATA: { id: "64a8d508-1111-2222-3333-444444444444" } };

describe("vernotHealth", () => {
  it("reports ok everywhere when configured and answering", async () => {
    const r = await vernotHealth(full, probes({ witnesses: () => 2 }));
    expect(r.status).toBe("ok");
    expect(r.version).toBe("64a8d508");
    expect(Object.values(r.components).map((c) => c.state)).toEqual(["ok", "ok", "ok", "ok", "ok", "ok"]);
  });
  it("reports a feature that is switched off as off, not degraded", async () => {
    const r = await vernotHealth({ MONITOR_CLOUD: undefined }, probes({ monitorBound: false }));
    expect(r.components.agent_controls.state).toBe("off");
    expect(r.components.witness.state).toBe("off");
    expect(r.components.monitor.state).toBe("off");
    expect(r.status).toBe("ok");
  });
  it("flags agent controls on without their root secret", async () => {
    const r = await vernotHealth({ AGENT_CONTROLS: "1" }, probes());
    expect(r.components.agent_controls.state).toBe("degraded");
    expect(r.status).toBe("degraded");
  });
  it("flags a bad witness seed, a malformed witness list and a missing monitor", async () => {
    expect((await vernotHealth({ VERNOT_LOG_WITNESS_SEED: "zz" }, probes())).components.witness.state).toBe("degraded");
    const bad = await vernotHealth({ ...full }, probes({ witnesses: () => { throw new Error("bad list"); } }));
    expect(bad.components.witness.state).toBe("degraded");
    expect((await vernotHealth(full, probes({ monitorBound: false }))).components.monitor.state).toBe("degraded");
  });
  it("flags logs that throw, time out or are not configured", async () => {
    const r = await vernotHealth(full, probes({ receiptLog: async () => { throw new Error("down"); }, revocationLog: null, registry: async () => { throw new Error("x"); } }));
    expect(r.components.receipt_log.state).toBe("degraded");
    expect(r.components.revocation_log.state).toBe("degraded");
    expect(r.components.registry.state).toBe("degraded");
  });
  it("flags a receipt log whose hourly anchor is more than 3 hours old", async () => {
    const stale = await vernotHealth(full, probes({ receiptLog: async () => ({ latestAnchorAt: "2026-12-15T07:00:00.000Z" }) }));
    expect(stale.components.receipt_log.state).toBe("degraded");
    const noAnchors = await vernotHealth({ ...full, VERNOT_ANCHOR_ENABLED: undefined }, probes({ receiptLog: async () => ({ latestAnchorAt: "2026-12-14T07:00:00.000Z" }) }));
    expect(noAnchors.components.receipt_log.state).toBe("ok");
  });
  it("answers 503 to a strict monitor when the hourly job has stopped, 200 to everyone else", async () => {
    const stale = await vernotHealth(full, probes({ receiptLog: async () => ({ latestAnchorAt: "2026-12-15T07:00:00.000Z" }) }));
    expect(healthStatusCode(stale, true)).toBe(503);
    expect(healthStatusCode(stale, false)).toBe(200);
    expect(healthStatusCode(await vernotHealth(full, probes()), true)).toBe(200);
  });
  it("never echoes a secret, key or config value", async () => {
    const r = JSON.stringify(await vernotHealth(full, probes({ witnesses: () => 1 })));
    expect(r).not.toContain(SEED);
    expect(r).not.toContain("sssss");
    expect(Object.keys(JSON.parse(r)).sort()).toEqual(["components", "status", "timestamp", "version"]);
  });
});

// The worker is private source; the public repo carries only health.ts.
const WORKER = new URL("../../index.ts", import.meta.url).pathname;
describe.skipIf(!existsSync(WORKER))("health route wiring", () => {
  const src = existsSync(WORKER) ? readFileSync(WORKER, "utf8") : "";
  it("is answered before auth, GET only, rate limited per IP and not cached", () => {
    expect(src).toContain('const HEALTH_PATH = "/api/vernot/health"');
    expect(src).toMatch(/IP_LIMITED_PUBLIC_PATHS = new Set<string>\(\[[\s\S]*HEALTH_PATH[\s\S]*\]\)/);
    const at = src.indexOf("if (path === HEALTH_PATH) {");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(src.indexOf("const PUBLIC_PATHS = ["));
    expect(src.slice(at, at + 400)).toContain('request.method !== "GET"');
    expect(src.slice(at, at + 400)).toContain("no-store");
  });
  it("reads ?strict=1", () => {
    expect(src).toMatch(/healthStatusCode\(health, url\.searchParams\.get\("strict"\) === "1"\)/);
  });
  it("is on the public path list so the key check lets it through", () => {
    const list = src.slice(src.indexOf("const PUBLIC_PATHS = ["));
    expect(list.slice(0, list.indexOf("];"))).toContain("HEALTH_PATH");
  });
});
