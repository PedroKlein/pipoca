import { expect, test } from "bun:test";
import { type Group, groupOf } from "./group";
import { routineOf } from "./routine";
import { routineSharing } from "./sharing";

const { read } = routineSharing(() => [], {
  routines: () => [],
  groups: () => [],
});

const nightly = {
  title: "Nightly check",
  when: [{ kind: "schedule", cron: "0 2 * * 1-5", timeZone: "UTC" }],
  do: {
    kind: "session",
    prompt: "Check it.",
    workspace: { kind: "clone", repository: "https://github.com/acme/shop" },
    profile: "profiles/reviewer",
    environment: "env-1",
    as: "acme-bot",
  },
  editors: ["Ana"],
  questions: { ask: { person: "Ana" }, timeout: "4h" },
  results: [{ to: "slack.post", with: { channel: "C1" } }],
};

const labelled = {
  title: "Fix issues",
  when: [
    {
      kind: "event",
      event: "git-hosts.issue",
      where: [
        { field: "repository", oneOf: ["acme/shop", "acme/api"] },
        { field: "member", oneOf: [true, false] },
        { field: "label", is: "pipoca" },
      ],
      check: "return true;",
    },
  ],
  do: {
    kind: "session",
    prompt: "Fix it.",
    workspace: { kind: "event-repository" },
  },
  proposes: "never",
  actions: { comment: 50, pullRequest: { max: 1 } },
};

function json(value: unknown): string {
  return JSON.stringify(value);
}

test("a shared routine comes without what fits only the server it left", () => {
  const { summary, missing, profiles, value } = read({
    "nightly-check.json": json(nightly),
    "README.md": "Runs at night.",
  });

  expect(summary).toStartWith("Every weekday at 02:00");
  expect(missing).toEqual(["the repository", "where its results go"]);
  expect(profiles).toEqual(["profiles/reviewer"]);

  expect(value).toEqual({
    kind: "routine",
    name: "nightly-check",
    routine: {
      title: "Nightly check",
      when: nightly.when,
      do: {
        kind: "session",
        prompt: "Check it.",
        workspace: { kind: "clone", repository: "" },
        profile: "profiles/reviewer",
      },
      questions: { timeout: "4h" },
    },
  });
});

test("a shared routine leaves out whom and what its author trusted", () => {
  const { summary, also, runsCode, missing, value } = read({
    "fix.json": json({
      ...labelled,
      when: [
        ...labelled.when,
        { kind: "watch", url: "https://status.example.com/api", every: "1h" },
      ],
    }),
  });

  expect(summary).toBe("git-hosts.issue labelled pipoca");
  expect(runsCode).toBe(true);
  expect(missing).toEqual(["the repository"]);

  expect(also).toEqual([
    "starts when status.example.com changes",
    "runs a script on each event before it starts",
    "fetches https://status.example.com/api every 1h",
    "may ask you to approve up to 50 comment a run",
    "may ask you to approve up to 1 pullRequest a run",
  ]);

  expect(value).toMatchObject({ kind: "routine", name: "fix" });
  const { routine } = value as { readonly routine: object };

  expect(routine).not.toHaveProperty("proposes");

  expect(routine).toMatchObject({
    when: [
      {
        where: [
          { field: "repository", is: "owner/name" },
          { field: "label", is: "pipoca" },
        ],
      },
      { kind: "watch" },
    ],
    actions: {
      comment: { max: 50, approve: true },
      pullRequest: { max: 1, approve: true },
    },
  });
});

test("a shared group's routines work in the repositories the person picks for it", () => {
  const { summary, profiles, value } = read({
    "group.json": json({
      title: "Shop",
      repositories: ["acme/shop"],
      defaults: { profile: "profiles/shop", environment: "env-1" },
      budget: { dailySpend: 5 },
      onCall: { triage: ["Ana"] },
      editors: ["Ana"],
    }),
    "nightly.json": json(nightly),
    "fix.json": json(labelled),
  });

  expect(summary).toBe("A group of Nightly check, Fix issues");
  expect(profiles).toEqual(["profiles/shop", "profiles/reviewer"]);

  expect(value).toMatchObject({
    kind: "group",
    group: {
      title: "Shop",
      repositories: [],
      defaults: { profile: "profiles/shop" },
      budget: { dailySpend: 5 },
    },
    routines: {
      nightly: { do: { workspace: { kind: "group" } } },
      fix: {
        when: [
          {
            where: [
              { field: "repository", inGroup: true },
              { field: "label", is: "pipoca" },
            ],
          },
        ],
      },
    },
  });

  expect(json(value)).not.toContain("Ana");
  expect(json(value)).not.toContain("env-1");
});

test("says why a folder can't be set up", () => {
  const twice = { "a.json": json(nightly), "b.json": json(labelled) };

  const messages = {
    ...nightly,
    do: { kind: "message", prompt: "Hi.", session: "s1" },
  };

  expect(() => read({ "README.md": "Hi." })).toThrow("needs one routine");
  expect(() => read(twice)).toThrow("needs one routine");
  expect(() => read({ "a.json": "{" })).toThrow("a.json: ");

  expect(() => read({ "a.json": json(messages) })).toThrow(
    "messages a Session",
  );
});

test("exports a routine and a group as what reads back the same, and names what stays", () => {
  const member = {
    ...labelled,
    do: { ...labelled.do, profile: "p1" },
  };

  const messaging = {
    title: "Remind",
    when: nightly.when,
    do: { kind: "message", session: "s1", prompt: "Go on." },
  };

  const shop: Group = groupOf({
    title: "Shop",
    repositories: ["acme/shop"],
    defaults: { profile: "p2", environment: "env-1" },
    onCall: { days: ["Ana"] },
    budget: { dailySpend: 5 },
  });

  const sharing = routineSharing(() => [], {
    routines: (_owner, group) =>
      group === undefined
        ? [
            [
              "nightly",
              routineOf({ ...nightly, do: { ...nightly.do, profile: "p1" } }),
            ],
            ["remind", routineOf(messaging)],
          ]
        : [["fix", routineOf(member)]],
    groups: () => [["shop", shop]],
  });

  expect(sharing.list("person:ana")).toEqual([
    {
      id: "groups/shop",
      name: "Shop",
      without:
        "With 1 routine, and without its repositories, people and memory.",
      profiles: ["p2", "p1"],
    },
    {
      id: "nightly",
      name: "Nightly check",
      without:
        "Without its repository (acme/shop), its Environment, its git user, its people, and where its results go. Whoever imports it picks their own.",
      profiles: ["p1"],
    },
  ]);

  const profilePath = (id: string): string | undefined =>
    id === "p1" ? "profiles/reviewer" : undefined;

  const routine = sharing.export("person:ana", "nightly", profilePath);

  expect(JSON.stringify(routine)).not.toMatch(/acme|Ana|env-1|C1/);

  expect(read(routine)).toMatchObject({
    profiles: ["profiles/reviewer"],
    value: { kind: "routine", name: "nightly" },
  });

  const group = sharing.export("person:ana", "groups/shop", profilePath);

  expect(Object.keys(group)).toEqual(["group.json", "fix.json"]);
  expect(JSON.stringify(group)).not.toMatch(/acme|Ana|env-1|p2/);

  expect(read(group)).toMatchObject({
    profiles: ["profiles/reviewer"],
    value: {
      kind: "group",
      group: { title: "Shop", budget: { dailySpend: 5 } },
    },
  });
});
