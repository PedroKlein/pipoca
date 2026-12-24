import { expect, test } from "bun:test";
import { installPackageApart } from "./session-process";

test("gives up on a package whose install never ends", async () => {
  const hanging = {
    command: ["sh", "-c", "sleep 5"],
  };

  const started = performance.now();

  const failure = await installPackageApart(
    hanging,
    "/tmp",
    "git:example.com/tools",
    process.env,
    60,
  ).catch((error: unknown) => String(error));

  expect(failure).toContain("it took longer than");
  expect(performance.now() - started).toBeLessThan(4000);
});
