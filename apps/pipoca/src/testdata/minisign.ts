import {
  createHash,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
} from "node:crypto";

export interface Signer {
  readonly publicKey: string;
  readonly sign: (content: string, comment: string) => string;
}

// Signs as `tauri signer sign` does.
export function signer(): Signer {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const id = randomBytes(8);
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);

  const signed = (bytes: Uint8Array, key: KeyObject): Buffer =>
    sign(null, bytes, key);

  return {
    publicKey: btoa(
      `untrusted comment: key\n${Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64")}\n`,
    ),
    sign: (content, comment) => {
      const own = signed(
        createHash("blake2b512").update(content).digest(),
        privateKey,
      );

      const both = signed(
        Buffer.concat([own, Buffer.from(comment)]),
        privateKey,
      );

      return btoa(
        `untrusted comment: signature\n${Buffer.concat([Buffer.from("ED"), id, own]).toString("base64")}\ntrusted comment: ${comment}\n${both.toString("base64")}\n`,
      );
    },
  };
}
