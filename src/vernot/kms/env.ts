/**
 * Reads a KMS-held signing key from Worker env. The public key stays pinned from config
 * (VERNOT_*_PK), so KMS never decides which key we trust; KMS only signs.
 */
import { AwsKmsMlDsa44Signer } from "./awsKms";
import type { MlDsa44KeySigner } from "./mlDsaSigner";

export interface KmsEnv {
  /** AWS region of the keys, e.g. "us-east-1". */
  VERNOT_KMS_REGION?: string;
  /** Optional, comma separated: regions to try when VERNOT_KMS_REGION is down (multi-Region keys only), e.g. "us-west-2". */
  VERNOT_KMS_FALLBACK_REGIONS?: string;
  /** IAM credentials allowed only kms:Sign (and kms:GetPublicKey) on the Vernot keys. */
  VERNOT_KMS_ACCESS_KEY_ID?: string;
  VERNOT_KMS_SECRET_ACCESS_KEY?: string;
  /** Optional: a VPC or test endpoint. */
  VERNOT_KMS_ENDPOINT?: string;
}

/**
 * The signer for `keyId`, or null when keyId is unset (the caller then uses its local key).
 * Throws when keyId is set but the rest is missing: a half-configured KMS key must fail closed,
 * never fall back to a local secret.
 */
export function kmsSignerFromEnv(keyId: string | undefined, pinnedPublicKey: Uint8Array, env: KmsEnv, fetchImpl?: typeof fetch): MlDsa44KeySigner | null {
  if (!keyId) return null;
  const { VERNOT_KMS_REGION: region, VERNOT_KMS_ACCESS_KEY_ID: id, VERNOT_KMS_SECRET_ACCESS_KEY: secret } = env;
  if (!region || !id || !secret) throw new Error("kms: key id set but VERNOT_KMS_REGION / VERNOT_KMS_ACCESS_KEY_ID / VERNOT_KMS_SECRET_ACCESS_KEY missing");
  return new AwsKmsMlDsa44Signer({
    keyId, region, credentials: { accessKeyId: id, secretAccessKey: secret }, publicKey: pinnedPublicKey,
    fallbackRegions: (env.VERNOT_KMS_FALLBACK_REGIONS ?? "").split(",").map((r) => r.trim()).filter(Boolean),
    endpoint: env.VERNOT_KMS_ENDPOINT, fetch: fetchImpl,
  });
}
