/**
 * AWS Signature Version 4 for one JSON POST, with Web Crypto only (runs in Workers, Node, Deno).
 * Enough for the KMS JSON API; not a general SigV4 client (no query strings, no chunked bodies).
 */
export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  /** For temporary credentials (STS, IAM Roles Anywhere). */
  sessionToken?: string;
}

const te = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? te.encode(data) : data as BufferSource));
}

async function hmac(key: Uint8Array | ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, te.encode(data));
}

/** "20150830T123600Z" for a Date. */
export const amzDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export interface SignInput {
  method: string;
  url: URL;
  /** Header names in any case; host and x-amz-date are added. */
  headers: Record<string, string>;
  body: Uint8Array | string;
  region: string;
  service: string;
  credentials: AwsCredentials;
  now: Date;
}

/** Returns the headers to send, including Authorization. */
export async function signRequestV4(i: SignInput): Promise<Record<string, string>> {
  const date = amzDate(i.now);
  const day = date.slice(0, 8);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(i.headers)) headers[k.toLowerCase()] = v.trim().replace(/\s+/g, " ");
  headers["host"] = i.url.host;
  headers["x-amz-date"] = date;
  if (i.credentials.sessionToken) headers["x-amz-security-token"] = i.credentials.sessionToken;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n]}\n`).join("");
  const signedHeaders = names.join(";");
  const path = i.url.pathname === "" ? "/" : i.url.pathname;
  const canonicalQuery = [...i.url.searchParams].map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&");
  const canonical = [i.method, path, canonicalQuery, canonicalHeaders, signedHeaders, await sha256Hex(i.body)].join("\n");
  const scope = `${day}/${i.region}/${i.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", date, scope, await sha256Hex(canonical)].join("\n");
  let k = await hmac(te.encode(`AWS4${i.credentials.secretAccessKey}`), day);
  k = await hmac(k, i.region);
  k = await hmac(k, i.service);
  k = await hmac(k, "aws4_request");
  const sig = hex(await hmac(k, toSign));
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${i.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}`,
  };
}
