import { expect, test } from "bun:test";
import type { Session } from "@pipoca/protocol";
import {
  ago,
  describe,
  sessionBadge,
  sessionTitle,
  shortName,
  workspaceName,
} from "./names";

const session = (change: Partial<Session>): Session => ({
  id: "s",
  environmentId: "e",
  plugin: null,
  provider: "laptop",
  runner: null,
  profileId: "profile-1",
  workspace: { kind: "folder", path: "/repo" },
  model: null,
  thinking: null,
  systemPrompt: null,
  firstMessage: null,
  title: null,
  status: "idle",
  generation: 1,
  createdAt: "2026-10-21T00:00:00Z",
  lastUsedAt: "2026-01-01T00:00:00.000Z",
  interruptedAt: null,
  error: null,
  archivedAt: null,
  workspaceRemoval: null,
  workspaceKeptReason: null,
  startedBy: null,
  actsAs: null,
  proposes: false,
  agent: null,
  ownedBy: "person:local",
  access: { kind: "team" },
  online: true,
  waiting: false,
  waitsFor: null,
  unsent: [],
  ...change,
});

test("a queued session says what it waits for", () => {
  const queued = session({
    status: "queued",
    waitsFor: "a runner that reaches github.acme.internal",
  });

  expect(describe(queued)).toBe(
    "queued, waiting for a runner that reaches github.acme.internal",
  );

  expect(sessionBadge(queued)).toEqual({
    state: "offline",
    label: "Waiting for a runner",
  });
});

test("a sleeping session says it is asleep", () => {
  expect(sessionBadge(session({ status: "sleeping" }))).toEqual({
    state: "offline",
    label: "Asleep",
  });

  expect(describe(session({ status: "sleeping" }))).toBe("asleep");
});

test("a session at rest shows no badge", () => {
  expect(sessionBadge(session({ status: "idle" }))).toBeUndefined();

  expect(
    sessionBadge(session({ archivedAt: "2026-10-21T00:00:00Z" })),
  ).toBeUndefined();
});

test("a session that needs a look shows its state", () => {
  expect(sessionBadge(session({ status: "running" }))).toEqual({
    state: "working",
    label: "Working",
  });

  expect(sessionBadge(session({ status: "failed" }))).toEqual({
    state: "failed",
    label: "Failed",
  });

  expect(sessionBadge(session({ status: "running", online: false }))).toEqual({
    state: "offline",
    label: "Offline",
  });

  expect(sessionBadge(session({ status: "running", waiting: true }))).toEqual({
    state: "waiting",
    label: "Needs you",
  });
});

test("names a workspace by its folder or repository", () => {
  expect(shortName({ kind: "folder", path: "/home/me/pipoca" })).toBe("pipoca");

  expect(
    shortName({
      kind: "clone",
      repository: "git@github.com:me/site.git",
      branch: "b",
      startPoint: "",
    }),
  ).toBe("site");

  expect(
    shortName({
      kind: "repositories",
      branch: "b",
      repositories: [
        { repository: "https://github.com/me/api", startPoint: "" },
        { repository: "https://github.com/me/web", startPoint: "" },
      ],
    }),
  ).toBe("api +1");
});

test("a session without a folder or title is a new session in an empty folder", () => {
  const workspace = { kind: "repositories", repositories: [], branch: "b" };
  const empty = session({ workspace: workspace as Session["workspace"] });

  expect(sessionTitle(empty)).toBe("New session");
  expect(shortName(empty.workspace)).toBe("an empty folder");
  expect(sessionTitle({ ...empty, title: "Sketch" })).toBe("Sketch");
});

test("says how long ago something happened", () => {
  const now = Date.parse("2026-10-21T12:00:00Z");

  expect(ago("2026-10-21T11:59:30Z", now)).toBe("just now");
  expect(ago("2026-10-21T11:15:00Z", now)).toBe("45m ago");
  expect(ago("2026-10-21T09:00:00Z", now)).toBe("3h ago");
  expect(ago("2026-10-19T12:00:00Z", now)).toBe("2d ago");
});

test("names a workspace with no repositories without its branch", () => {
  expect(
    workspaceName({
      kind: "repositories",
      repositories: [],
      branch: "pipoca/3204c1c7",
    }),
  ).toBe("no repositories");

  expect(
    workspaceName({
      kind: "repositories",
      repositories: [{ repository: "https://example.com/shop.git" }],
      branch: "pipoca/1",
    }),
  ).toBe("https://example.com/shop.git (pipoca/1)");
});
