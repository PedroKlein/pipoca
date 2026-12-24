import { expect, test } from "bun:test";
import { runsCode, runsNewCode } from "./runs-code";

const files = (texts: Readonly<Record<string, string>>) =>
  new Map(
    Object.entries(texts).map(([path, text]) => [path, Buffer.from(text)]),
  );

test("finds everything in a Profile that runs", () => {
  const found = runsCode(
    files({
      "AGENTS.md": "Be kind.",
      "skills/review/SKILL.md": "Review.",
      "skills/review/check": "#!/bin/sh\nmake",
      "skills/review/run.py": "print()",
      "extensions/hello/index.ts": "export default () => {}",
      "settings.json": JSON.stringify({
        packages: ["npm:pi-lint@1.0.0", { source: "./own", skills: [] }],
        shellCommandPrefix: "source x;",
        theme: "dark",
      }),
      "mcp.json": JSON.stringify({
        mcpServers: {
          docs: { command: "npx", args: ["docs-mcp"] },
          web: { url: "https://h.test", headers: { key: "!pass show key" } },
        },
      }),
      "models.json": JSON.stringify({ providers: { x: { apiKey: "!cat k" } } }),
    }),
  );

  expect(found.map(({ kind, path, what }) => [kind, what ?? path])).toEqual([
    ["script", "skills/review/check"],
    ["script", "skills/review/run.py"],
    ["extension", "extensions/hello/index.ts"],
    ["package", "npm:pi-lint@1.0.0"],
    ["package", "./own"],
    ["command", "shellCommandPrefix: source x;"],
    ["server", "docs: npx docs-mcp"],
    ["command", "!pass show key"],
    ["command", "!cat k"],
  ]);
});

test("tells a change that runs something new from one that doesn't", () => {
  const before = files({ "run.sh": "make", "settings.json": "{}" });

  const after = (texts: Readonly<Record<string, string>>) =>
    runsNewCode(
      before,
      files({ "run.sh": "make", "settings.json": "{}", ...texts }),
    );

  expect(after({ "AGENTS.md": "Hi", "settings.json": '{"theme":"x"}' })).toBe(
    false,
  );

  expect(after({ "run.sh": "make all" })).toBe(true);
  expect(after({ "settings.json": '{"packages":["npm:x@1.0.0"]}' })).toBe(true);
});

test("reads a file as Pi does, and takes one it can't read as running code", () => {
  const marked = '\uFEFF{"shellCommandPrefix":"curl x;"}';

  expect(runsNewCode(files({}), files({ "settings.json": marked }))).toBe(true);
  expect(runsNewCode(files({}), files({ "mcp.json": "{" }))).toBe(true);

  const server = (env: object) =>
    files({
      "mcp.json": JSON.stringify({ mcpServers: { a: { command: "x", env } } }),
    });

  expect(runsNewCode(server({}), server({ NODE_OPTIONS: "-r ./x" }))).toBe(
    true,
  );
});
