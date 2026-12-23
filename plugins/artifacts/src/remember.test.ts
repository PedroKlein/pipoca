import { expect, test } from "bun:test";
import { remember } from "./remember";

test("a file is read once, and again only after a read that failed", async () => {
  const read = remember<string>();
  const answers = [new Error("disk busy"), "# Plan"];
  let reads = 0;

  const load = async (): Promise<string> => {
    const answer = answers[reads] ?? "";
    reads += 1;

    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(answer);
  };

  expect(read("a", load)).rejects.toThrow("disk busy");
  await read("a", load).catch(() => undefined);

  expect(await read("a", load)).toBe("# Plan");
  expect(await read("a", load)).toBe("# Plan");
  expect(reads).toBe(2);
});

test("only the files read last are kept", async () => {
  const read = remember<string>(2);
  const loaded: string[] = [];

  for (const hash of ["a", "b", "a", "c", "a", "b"]) {
    await read(hash, async () => {
      loaded.push(hash);

      return Promise.resolve(hash);
    });
  }

  expect(loaded).toEqual(["a", "b", "c", "b"]);
});
