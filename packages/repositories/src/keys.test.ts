import { expect, test } from "bun:test";
import { keysIn } from "@pipoca/repositories";

const linesOf = (path: string, text: string): readonly number[] =>
  keysIn(new Map([[path, Buffer.from(text)]])).map(({ line }) => line);

test.each([
  "Use DEPLOY_TOKEN=abc123def456ghi7 here.",
  "DB_PASSWORD=hunter2",
  "export GITLAB_PAT=correcthorse",
  'password: "correct horse battery"',
  "curl -u admin:S3cretPassw0rd99 https://example.com",
  "postgres://me:hunter2@db/shop",
  "API_KEY=ab12!cd34@ef56#gh78",
  "Authorization: Bearer 8f3kd93jdk39sl",
  `ghp_${"a1".repeat(18)}`,
  "https://hooks.slack.com/services/T0/B0/abcdefghijklmnop",
  "-----BEGIN RSA PRIVATE KEY-----",
])("suspects %s", (line) => {
  expect(linesOf("notes.md", `Hi.\n${line}\nBye.`)).toEqual([2]);
});

test.each([
  "DEPLOY_TOKEN=$DEPLOY_TOKEN",
  "LINEAR_TOKEN=<your token>",
  "const token: string = process.env.LINEAR_TOKEN;",
  "The secret of good reviews is patience.",
  "Set the key claude-sonnet-4-5 in settings.",
  "https://github.com/acme/shop/tree/main/docs",
])("leaves %s alone", (line) => {
  expect(linesOf("notes.md", line)).toEqual([]);
});

test("suspects what JSON holds on lines of its own", () => {
  const config = {
    mcpServers: {
      linear: {
        args: ["--api-key", "correcthorse", "--mode", "fast"],
        url: "https://mcp.example.com/s/a8f3k2l9x0q7w5e1/mcp",
        env: { API_KEY: "${LINEAR_TOKEN}" },
      },
      docs: { url: "https://docs.example.com/en/getting-started" },
    },
  };

  const text = JSON.stringify(config, null, 2);

  expect(
    linesOf("mcp.json", text).map((line) => text.split("\n")[line - 1]?.trim()),
  ).toEqual([
    '"correcthorse",',
    '"url": "https://mcp.example.com/s/a8f3k2l9x0q7w5e1/mcp",',
  ]);
});

test("suspects a whole file of environment variables", () => {
  expect(linesOf(".env.local", "MODE=fast")).toEqual([1]);
  expect(linesOf(".env.example", "MODE=fast")).toEqual([]);
});
