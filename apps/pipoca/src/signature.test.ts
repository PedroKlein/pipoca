import { expect, test } from "bun:test";
import desktop from "../../desktop/src-tauri/tauri.conf.json";
import { releaseKey, signedComment } from "./signature";

// Made with `tauri signer sign --app-version 0.2.0` and a key made for this.
const publicKey =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEI0NDA4NzFCMjU0NzM0MDcKUldRSE5FY2xHNGRBdE16WmcvZytkVXZMRnZwVnhQRzZ3Z013YS9HWXB6dzQrOFdBQlNJbWZnWEQK";

const signature =
  "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRSE5FY2xHNGRBdEVHQlRRaWd6UkhzZWF1S3RuNFI0SllQV1NwZmNKUmg3amhScXh5bXR2YkZoM0hjVTk4bWVHVWJIakUwSUFyb21ZbFNWUmdGb0RsQkZZMmhQQnRab1E0PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTQzOTA0CWZpbGU6U0hBMjU2U1VNUwl2ZXJzaW9uOjAuMi4wCklGTHBsWDFlZTZ1UVlZRkpGeC9HS0w0SWcrWDdvMXpYblQzRis4dExJOWNHR1R2eFQxS3AvcDhxT25DNC83Smx1T1haWm5kZThTRmM3R0hkcHJpOUR3PT0K";

const content = "abc  pipoca-linux-x64\n";

test("reads what tauri signed, and nothing that was changed", () => {
  const read = (text: string, signed = signature, key = publicKey): unknown =>
    signedComment(Buffer.from(text), signed, key);

  expect(read(content)).toBe(
    "timestamp:1798143904\tfile:SHA256SUMS\tversion:0.2.0",
  );

  expect(read("abd  pipoca-linux-x64\n")).toBeUndefined();

  expect(
    read(content, btoa(atob(signature).replace("0.2.0", "0.3.0"))),
  ).toBeUndefined();

  expect(read(content, signature, releaseKey)).toBeUndefined();
  expect(read(content, "")).toBeUndefined();
});

test("servers trust the key that signs the desktop app", () => {
  expect(releaseKey).toBe(desktop.plugins.updater.pubkey);
});
