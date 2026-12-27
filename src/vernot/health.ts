/**
 * GET /api/vernot/health: public component health for the status page and monitors. Reports only
 * ok / degraded / off per component plus the worker version. Nothing here reads account data, and
 * no key, secret or config value is ever echoed (only whether it is present and well formed).
 */
export type ComponentState = "ok" | "degraded" | "off";
export interface HealthComponent { state: ComponentState }
export interface HealthReport {
  status: "ok" | "degraded";
  version: string | null;
  timestamp: string;
  components: Record<"agent_controls" | "witness" | "monitor" | "receipt_log" | "revocation_log" | "registry", HealthComponent>;
}

export interface HealthEnv {
  AGENT_CONTROLS?: string;
  VERNOT_CONTROL_ROOT_SECRET?: string;
  MONITOR_CLOUD?: string;
  VERNOT_WITNESSES?: string;
  VERNOT_LOG_WITNESS_SEED?: string;
  VERNOT_ANCHOR_ENABLED?: string;
  CF_VERSION_METADATA?: { id: string };
}

/** What the route can look at live. Each probe resolves true when the part answers, and may throw or time out. */
export interface HealthProbes {
  monitorBound: boolean;
  receiptLog: (() => Promise<{ latestAnchorAt: string | null }>) | null;
  revocationLog: (() => Promise<boolean>) | null;
  registry: (() => Promise<boolean>) | null;
  /** Throws on a malformed VERNOT_WITNESSES list. */
  witnesses: () => number;
  now?: number;
}

const PROBE_MS = 2500;
/** Anchors run hourly; three hours without one means the hourly run is failing. */
const ANCHOR_STALE_MS = 3 * 3_600_000;

async function probe<T>(fn: () => Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([fn(), new Promise<null>((r) => { timer = setTimeout(() => r(null), PROBE_MS); })]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function vernotHealth(env: HealthEnv, p: HealthProbes): Promise<HealthReport> {
  const now = p.now ?? Date.now();

  const controlsOn = env.AGENT_CONTROLS === "1";
  const agent_controls: ComponentState = !controlsOn ? "off" : (env.VERNOT_CONTROL_ROOT_SECRET ? "ok" : "degraded");

  let witness: ComponentState = "off";
  const seed = env.VERNOT_LOG_WITNESS_SEED;
  if (env.VERNOT_WITNESSES || seed) {
    try {
      if (!seed || !/^[0-9a-fA-F]{64}$/.test(seed)) witness = "degraded";
      else if (!env.VERNOT_WITNESSES) witness = "off";
      else witness = p.witnesses() > 0 ? "ok" : "off";
    } catch { witness = "degraded"; }
  }

  const monitor: ComponentState = p.monitorBound ? "ok" : (env.MONITOR_CLOUD === "1" ? "degraded" : "off");

  let receipt_log: ComponentState = "degraded";
  if (p.receiptLog) {
    const r = await probe(p.receiptLog);
    if (r) {
      receipt_log = "ok";
      if (env.VERNOT_ANCHOR_ENABLED === "true" && r.latestAnchorAt) {
        const t = Date.parse(r.latestAnchorAt);
        if (Number.isFinite(t) && now - t > ANCHOR_STALE_MS) receipt_log = "degraded";
      }
    }
  }

  const revocation_log: ComponentState = p.revocationLog ? ((await probe(p.revocationLog)) ? "ok" : "degraded") : "degraded";
  const registry: ComponentState = p.registry ? ((await probe(p.registry)) ? "ok" : "degraded") : "degraded";

  const components = { agent_controls, witness, monitor, receipt_log, revocation_log, registry };
  const bad = Object.values(components).some((s) => s === "degraded");
  return {
    status: bad ? "degraded" : "ok",
    version: env.CF_VERSION_METADATA?.id ? env.CF_VERSION_METADATA.id.slice(0, 8) : null,
    timestamp: new Date(now).toISOString(),
    components: Object.fromEntries(Object.entries(components).map(([k, state]) => [k, { state }])) as HealthReport["components"],
  };
}

/** 200, or 503 for a strict caller when a part is degraded (a stopped hourly job shows here within 3 hours). */
export function healthStatusCode(r: HealthReport, strict: boolean): 200 | 503 {
  return strict && r.status === "degraded" ? 503 : 200;
}
