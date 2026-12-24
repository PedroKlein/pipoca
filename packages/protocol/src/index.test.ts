import { expect, test } from "bun:test";
import {
  type Assignment,
  buildsOnChain,
  checkoutName,
  emptyProfile,
  errorText,
  loggedStart,
  type Profile,
  profileModel,
} from "./index";

test("names a checkout after the last segment of its URL", () => {
  expect(checkoutName("https://github.com/org/app.git")).toBe("app");
  expect(checkoutName("git@github.com:org/app.git")).toBe("app");
  expect(checkoutName("/home/me/app/")).toBe("app");
  expect(checkoutName("C:\\code\\app")).toBe("app");
});

test("says a server that can't be reached in words, whatever the browser calls it", () => {
  for (const said of [
    "Failed to fetch",
    "Load failed",
    "NetworkError when attempting to fetch resource.",
  ]) {
    expect(errorText(new TypeError(said))).toBe(
      "Pipoca can't be reached. Check your connection and try again.",
    );
  }

  expect(errorText(new TypeError("x is not a function"))).toBe(
    "x is not a function",
  );
});

test("gives no name to a URL whose last segment can't be a folder", () => {
  expect(checkoutName("/home/me/app/.git")).toBeUndefined();
  expect(checkoutName("/home/me/app/.git/")).toBeUndefined();
  expect(checkoutName("https://example.com/org/.")).toBeUndefined();
  expect(checkoutName("https://example.com/org/..")).toBeUndefined();
  expect(checkoutName("https://example.com/org/..git")).toBeUndefined();
});

test("logs a Session's start without its messages, settings or URL credentials", () => {
  const start: Assignment & { readonly token: string } = {
    sessionId: "s1",
    generation: 2,
    profile: { id: "work", hash: "abc" },
    workspace: {
      kind: "repositories",
      branch: "pipoca/s1",
      repositories: [
        { repository: "https://me:secret@example.com/org/app.git" },
        { repository: "git@example.com:org/tool.git" },
      ],
    },
    trusted: true,
    model: { provider: "anthropic", id: "claude" },
    thinking: "high",
    systemPrompt: "private prompt",
    firstMessage: "private message",
    plugins: ["changes"],
    environment: {
      isolation: "process",
      image: null,
      setupScript: "",
      variables: { TOKEN: "secret" },
    },
    modelKeys: { MODEL_KEY_PROXY: "secret" },
    gitLogins: [{ host: "example.com", token: "secret" }],
    token: "secret",
  };

  const logged = loggedStart(start);

  expect(logged).toEqual({
    sessionId: "s1",
    generation: 2,
    profile: { id: "work", hash: "abc" },
    model: { provider: "anthropic", id: "claude" },
    thinking: "high",
    plugins: ["changes"],
    workspace: {
      kind: "repositories",
      branch: "pipoca/s1",
      repositories: [
        "https://example.com/org/app.git",
        "git@example.com:org/tool.git",
      ],
    },
  });

  expect(JSON.stringify(logged)).not.toContain("secret");
  expect(JSON.stringify(logged)).not.toContain("private");
});

const madeProfile = (id: string, buildsOn: string | null): Profile => ({
  ...emptyProfile,
  id,
  name: id,
  description: "",
  ownerId: "team",
  buildsOn,
  source: null,
  createdAt: "",
  isDefault: false,
});

test("walks the Profiles one builds on, nearest first, stopping at a loop or one not listed", () => {
  const app = madeProfile("app", "team");
  const team = madeProfile("team", "org");
  const org = madeProfile("org", "gone");
  const loop = madeProfile("loop", "back");
  const back = madeProfile("back", "loop");
  const profiles = [app, team, org, loop, back];

  expect(buildsOnChain(app, profiles).map(({ id }) => id)).toEqual([
    "team",
    "org",
  ]);

  expect(buildsOnChain(loop, profiles).map(({ id }) => id)).toEqual(["back"]);
  expect(buildsOnChain(org, profiles)).toEqual([]);
});

test("takes the model a Profile starts with from the nearest layer that sets each part", () => {
  const made = (
    id: string,
    settings: Record<string, string>,
    buildsOn: string | null = null,
  ): Profile => ({
    ...emptyProfile,
    settings,
    id,
    name: id,
    description: "",
    ownerId: "team",
    buildsOn,
    source: null,
    createdAt: "",
    isDefault: false,
  });

  const base = made("base", {
    defaultProvider: "aicore",
    defaultModel: "sonnet",
  });

  const backend = made("backend", { defaultModel: "opus" }, "lead");
  const lead = made("lead", { defaultProvider: "copilot" }, "backend");
  const plain = made("plain", {});
  const profiles = [backend, lead, plain];

  expect(profileModel(backend, profiles, [base])).toBe("copilot/opus");
  expect(profileModel(plain, profiles, [base])).toBe("aicore/sonnet");
  expect(profileModel(plain, profiles, [])).toBeUndefined();
  expect(profileModel(undefined, profiles, [base])).toBe("aicore/sonnet");
});

test("a failure reads as its Error's message, or else as the thrown value", () => {
  expect([
    errorText(new Error("No such Profile")),
    errorText("offline"),
  ]).toEqual(["No such Profile", "offline"]);
});
