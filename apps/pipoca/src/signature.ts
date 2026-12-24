import { createHash, createPublicKey, verify } from "node:crypto";

// The key that signs the desktop app's updates and each release's
// SHA256SUMS, as in apps/desktop/src-tauri/tauri.conf.json.
export const releaseKey =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEQ2M0RGQjNCRkI2MDkzNUMKUldSY2syRDdPL3M5MWdSUWpoR1Z5cUtmRE1LOUN2ckliamkzU3FuaHR6ZldRLzFZN3U0YTUzckQK";

const keyIdBytes = 8;
const signatureBytes = 64;

// The DER header of an Ed25519 public key.
const derPrefix = Buffer.from("302a300506032b6570032100", "hex");

// The trusted comment of a signature `tauri signer sign` made for the
// content, which it covers too, or undefined when the key didn't sign them.
// https://jedisct1.github.io/minisign/#signature-format
export function signedComment(
  content: Uint8Array,
  signature: string,
  publicKey: string,
): string | undefined {
  const [, keyLine = ""] = linesOf(publicKey);

  const [, signatureLine = "", commentLine = "", bothLine = ""] =
    linesOf(signature);

  const key = Buffer.from(keyLine, "base64").subarray(2);
  const signed = Buffer.from(signatureLine, "base64");
  const own = signed.subarray(2);
  const comment = /^trusted comment: (.*)$/.exec(commentLine)?.[1];

  if (
    key.length !== keyIdBytes + 32 ||
    own.length !== keyIdBytes + signatureBytes ||
    signed.subarray(0, 2).toString() !== "ED" ||
    !own.subarray(0, keyIdBytes).equals(key.subarray(0, keyIdBytes)) ||
    comment === undefined
  ) {
    return undefined;
  }

  const verifier = createPublicKey({
    key: Buffer.concat([derPrefix, key.subarray(keyIdBytes)]),
    format: "der",
    type: "spki",
  });

  const bytes = own.subarray(keyIdBytes);
  const digest = createHash("blake2b512").update(content).digest();

  return verify(null, digest, verifier, bytes) &&
    verify(
      null,
      Buffer.concat([bytes, Buffer.from(comment)]),
      verifier,
      Buffer.from(bothLine, "base64"),
    )
    ? comment
    : undefined;
}

function linesOf(encoded: string): readonly string[] {
  return Buffer.from(encoded, "base64").toString().split("\n");
}
