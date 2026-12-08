// Web Crypto and fetch types for Node builds; Workers and browsers declare these themselves.
declare global {
  type CryptoKey = import("node:crypto").webcrypto.CryptoKey;
  type CryptoKeyPair = import("node:crypto").webcrypto.CryptoKeyPair;
  type BufferSource = ArrayBufferView<ArrayBuffer> | ArrayBuffer;
  type BodyInit = NonNullable<RequestInit["body"]>;
  type JsonWebKey = import("node:crypto").webcrypto.JsonWebKey;
}
export {};
