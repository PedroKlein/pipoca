import { expect, test } from "bun:test";
import { renderPart, sessionWith } from "@pipoca/plugins/web/testing";
import { until } from "@pipoca/testing/until";
import { act } from "react";
import type { WakeUp } from "../src/model";
import { web } from "./index";

// The page's change stream, which tells nothing here.
Object.assign(globalThis, {
  EventSource: class {
    addEventListener(): void {
      // Nothing changes.
    }

    close(): void {
      // Nothing to close.
    }
  },
});

const wakeUp: WakeUp = {
  id: "w1",
  sessionId: "session-1",
  dueAt: "2026-11-05T12:00:00.000Z",
  reason: "Check CI on #552",
  message: "See whether CI passed.",
};

test("lists the Session's pending wake-ups above the composer and cancels one", async () => {
  const asked: string[] = [];
  let pending = [wakeUp];

  const page = renderPart(
    web,
    "session.composer",
    { session: sessionWith({}) },
    {
      fetch: async (url, init) => {
        asked.push(`${init?.method ?? "GET"} ${url}`);

        if (init?.method === "DELETE") {
          pending = [];

          return Promise.resolve(Response.json({ ok: true }));
        }

        return Promise.resolve(Response.json(pending));
      },
    },
  );

  // Inside act, so React draws the answer once the request is in.
  await act(async () => until(() => asked.length > 0));

  expect(page.querySelector("ul")?.getAttribute("aria-label")).toBe("Wake-ups");

  expect(page.textContent).toContain("Check CI on #552");

  await act(async () => {
    page
      .querySelector<HTMLButtonElement>(
        "button[aria-label='Cancel wake-up: Check CI on #552']",
      )
      ?.click();

    await until(() => asked.length > 1);
  });

  await act(async () => until(() => asked.length > 2));

  expect(page.querySelector("li")).toBeNull();

  expect(asked).toEqual([
    "GET /api/ext/routines/wakeups?session=session-1",
    "DELETE /api/ext/routines/wakeups/w1",
    "GET /api/ext/routines/wakeups?session=session-1",
  ]);
});

test("draws a wake-up's notice, not as text the person typed", () => {
  const page = renderPart(web, "notice:wakeup", {
    text: "Wake-up you scheduled: Check CI",
    data: { reason: "Check CI" },
  });

  expect(page.textContent).toBe("Woke up: Check CI");
});

test("draws a routine's message to a Session with the routine's title", () => {
  const page = renderPart(web, "notice:routine", {
    text: "Summarise the new issues.",
    data: { title: "Daily issues" },
  });

  expect(page.textContent).toBe(
    "Routine: Daily issuesSummarise the new issues.",
  );
});

test("a routine's page says why it paused itself, when it resumes, what it spent today, its chain, its output and what each run fed", async () => {
  const slots = { page: web.pages?.[0]?.Page };

  const run = (id: string, outcome: string, output: object) => ({
    id,
    firedAt: "2026-11-08T08:00:00.000Z",
    cause: "schedule",
    sessionId: null,
    outcome,
    reason: `Run ${id}`,
    endedAt: "2026-11-08T08:05:00.000Z",
    output,
  });

  const detail = {
    name: "fix",
    title: "Fix issues",
    paused:
      "Paused until tomorrow: it spent 20.00 today, and its daily cap is 20.",
    pausedUntil: "2026-11-09T00:00:00.000Z",
    nextAt: null,
    lastRun: null,
    file: "{}",
    routine: {
      title: "Fix issues",
      when: [
        { kind: "schedule", cron: "0 8 * * 1-5", timeZone: "Europe/Berlin" },
        {
          kind: "event",
          event: "routines.run_ended",
          where: [{ field: "routine", is: "triage" }],
        },
      ],
      output: { bug: "boolean", issues: ["number"] },
      do: { kind: "message", prompt: "Fix it.", session: "s1" },
      limits: { dailySpend: 20 },
    },
    runs: [
      run("r1", "ok", { bug: true, issues: [1] }),
      run("r2", "ok", { bug: false, issues: [] }),
      run("r3", "failed", { bug: true, issues: [] }),
    ],
    spentToday: 20,
    createdBy: null,
    changedBy: null,
    history: [],
    fedBy: ["triage"],
    feeds: ["docs"],
  };

  const docs = {
    ...detail,
    name: "docs",
    title: "Write docs",
    routine: {
      ...detail.routine,
      title: "Write docs",
      when: [
        {
          kind: "event",
          event: "routines.run_ended",
          where: [
            { field: "routine", is: "fix" },
            { field: "outcome", is: "ok" },
            { field: "output.bug", is: true },
          ],
        },
      ],
    },
    fedBy: ["fix"],
    feeds: [],
  };

  const answers: Readonly<Record<string, unknown>> = {
    "/api/ext/routines/routines": [
      { name: "triage", title: "Triage new issues" },
      { name: "fix", title: "Fix issues" },
      { name: "docs", title: "Write docs" },
    ],
    "/api/ext/routines/routines/docs": docs,
    "/api/ext/routines/routines/fix": detail,
    "/api/ext/routines/events": [],
  };

  const asked: string[] = [];

  const page = renderPart(
    { ...web, slots },
    "page",
    { path: "fix" },
    {
      fetch: async (url) => {
        asked.push(url);

        return Promise.resolve(Response.json(answers[url] ?? []));
      },
    },
  );

  // Each answer draws before the page asks for the next.
  while (page.querySelector("[aria-label='Feeds'] a") === null) {
    await act(async () => new Promise((done) => setTimeout(done, 10)));
  }

  expect(page.textContent).toContain(
    `Paused until tomorrow: it spent 20.00 today, and its daily cap is 20. Resumes ${new Date(detail.pausedUntil).toLocaleString()}.`,
  );

  expect(page.textContent).toContain(
    "Spent today: 20.00 of its daily cap of 20",
  );

  expect(page.querySelector("[aria-label='Fed by']")?.textContent).toBe(
    "Fed byScheduleEvery weekday at 08:00 BerlinTriage new issuesWhen it ends",
  );

  expect(page.querySelector("[aria-label='This routine']")?.textContent).toBe(
    "This routineFix issuesOutput: bug, issues",
  );

  expect(page.querySelector("[aria-label='Feeds']")?.textContent).toBe(
    "FeedsWrite docsWhen it ends done and output.bug is true",
  );

  expect(page.querySelector("dl")?.textContent).toBe(
    "bugyes or noissueslist of numbers",
  );

  const then = [...page.querySelectorAll("table[aria-label='Runs'] tr")]
    .slice(1)
    .map((row) => row.querySelectorAll("td")[3]?.textContent);

  expect(then).toEqual([
    "Fed Write docs",
    "bug is no, Write docs not fed",
    "outcome is failed, Write docs not fed",
  ]);

  await act(async () => {
    [...page.querySelectorAll("button")]
      .find((button) => button.textContent === "Failed")
      ?.click();

    await Promise.resolve();
  });

  expect(
    page.querySelectorAll("table[aria-label='Runs'] tbody tr").length,
  ).toBe(1);
});

test("the list shows each routine's place, chain, schedule, last run and action, and starters that open the form filled in", async () => {
  const slots = { page: web.pages?.[0]?.Page };

  const view = {
    name: "triage",
    title: "Triage new issues",
    paused: null,
    pausedUntil: null,
    // Times within a few days show as a weekday, so the next run stays near.
    nextAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    lastRun: {
      id: "r1",
      firedAt: "2026-11-08T07:00:00.000Z",
      cause: "schedule",
      sessionId: null,
      outcome: "ok",
      reason: "Labelled 9",
      endedAt: "2026-11-08T07:05:00.000Z",
    },
  };

  const answers: Readonly<Record<string, unknown>> = {
    "/api/ext/routines/routines": [
      view,
      {
        ...view,
        name: "smoke",
        title: "Deploy smoke test",
        paused: "Paused by you",
        nextAt: null,
      },
    ],
    "/api/ext/routines/routines/triage": {
      ...view,
      file: "{}",
      routine: {
        title: "Triage new issues",
        when: [
          { kind: "schedule", cron: "0 8 * * 1-5", timeZone: "Europe/Berlin" },
        ],
        do: {
          kind: "session",
          prompt: "Triage.",
          workspace: {
            kind: "clone",
            repository: "https://github.com/acme/shop",
          },
          as: "pipoca-bot",
        },
      },
      runs: [],
      fedBy: [],
      feeds: ["fix"],
      history: [],
    },
    "/api/ext/routines/routines/smoke": {
      ...view,
      name: "smoke",
      title: "Deploy smoke test",
      paused: "Paused by you",
      file: "{}",
      routine: {
        title: "Deploy smoke test",
        when: [{ kind: "webhook" }],
        do: { kind: "message", prompt: "Smoke.", session: "s1" },
      },
      runs: [],
      fedBy: [],
      feeds: [],
      history: [],
    },
  };

  const asked: string[] = [];

  const page = renderPart(
    { ...web, slots },
    "page",
    { path: "" },
    {
      fetch: async (url, init) => {
        asked.push(`${init?.method ?? "GET"} ${url}`);

        return Promise.resolve(Response.json(answers[url] ?? []));
      },
    },
  );

  const rows = () => [
    ...page.querySelectorAll("table[aria-label='Yours'] tbody tr"),
  ];

  while (!(rows()[0]?.textContent ?? "").includes("acme/shop")) {
    await act(async () => new Promise((done) => setTimeout(done, 10)));
  }

  expect(
    [...(rows()[0]?.querySelectorAll("td") ?? [])].map(
      (cell) => cell.textContent,
    ),
  ).toEqual([
    "Triage new issuesacme/shop · feeds 1 routine · acts as pipoca-botDoneLabelled 9",
    "Every weekday at 08:00 Berlin",
    new Date(view.nextAt).toLocaleString(undefined, {
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    }),
    "DoneLabelled 9",
    "Run now",
  ]);

  expect(rows()[1]?.textContent).toBe(
    "Deploy smoke testa SessionPausedPaused by youA signed POST to its webhookon webhookPausedPaused by youResume",
  );

  await act(async () => {
    page
      .querySelector<HTMLButtonElement>(
        "button[aria-label='Resume Deploy smoke test']",
      )
      ?.click();

    await until(() => asked.some((each) => each.startsWith("POST")));
  });

  expect(asked.filter((each) => each.startsWith("POST"))).toEqual([
    "POST /api/ext/routines/routines/smoke/resume",
  ]);

  expect(
    [...page.querySelectorAll("a")]
      .filter(({ href }) => href.includes("/new"))
      .map((link) => [link.firstChild?.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["", "#plugin/routines/new"],
    ["Daily summary", "#plugin/routines/new/daily-issues"],
    ["Issue to pull request", "#plugin/routines/new/issue-to-pull-request"],
    ["CI doctor", "#plugin/routines/new/ci-doctor"],
    ["Code health", "#plugin/routines/new/code-health"],
    ["Triage", "#plugin/routines/new/triage"],
    ["After another routine", "#plugin/routines/new/after-another"],
    ["Blank", "#plugin/routines/new"],
  ]);
});

// What a route answers while there is nothing yet.
function nothingAt(url: string): unknown {
  return url.endsWith("/api/me/model-choices")
    ? { favorites: [], recent: [], hidden: [] }
    : [];
}

test("editing a routine changes it in the same card a new one is made with, and keeps the rest of it", async () => {
  const saved: unknown[] = [];

  const routine = {
    title: "Fix issues",
    when: [
      { kind: "schedule", cron: "0 8 * * 1-5", timeZone: "Europe/Berlin" },
      { kind: "webhook" },
    ],
    do: {
      kind: "session",
      prompt: "Fix it.",
      workspace: { kind: "clone", repository: "https://github.com/acme/api" },
    },
    limits: { dailySpend: 20 },
  };

  const slots = { page: web.pages?.[0]?.Page };

  const page = renderPart(
    { ...web, slots },
    "page",
    { path: "fix" },
    {
      fetch: async (url, init) => {
        if (init?.method === "PUT") {
          saved.push([url, JSON.parse(init.body as string)]);
        }

        return Promise.resolve(
          Response.json(
            url.endsWith("/routines/fix") || init?.method === "PUT"
              ? {
                  name: "fix",
                  title: "Fix issues",
                  paused: null,
                  pausedUntil: null,
                  nextAt: null,
                  lastRun: null,
                  file: "{}",
                  routine,
                  runs: [],
                  spentToday: 0,
                  createdBy: null,
                  changedBy: null,
                  history: [],
                  fedBy: [],
                  feeds: [],
                }
              : nothingAt(url),
          ),
        );
      },
    },
  );

  const press = async (label: string): Promise<void> => {
    await until(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));

      return [...page.querySelectorAll("button")].some(
        ({ textContent }) => textContent === label,
      );
    });

    await act(async () => {
      [...page.querySelectorAll("button")]
        .find(({ textContent }) => textContent === label)
        ?.click();

      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  };

  await press("Edit");

  const prompt = page.querySelector<HTMLTextAreaElement>(
    "textarea[aria-label='Instructions for each run']",
  );

  await act(async () => {
    Reflect.set(HTMLTextAreaElement.prototype, "value", "Fix it well.", prompt);
    prompt?.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });

  await press("Save");

  expect(saved).toEqual([
    [
      "/api/ext/routines/routines/fix?group=",
      { ...routine, do: { ...routine.do, prompt: "Fix it well." } },
    ],
  ]);
});

test("a starter isn't saved until its placeholders are replaced", async () => {
  const asked: string[] = [];

  const slots = { page: web.pages?.[0]?.Page };

  const page = renderPart(
    { ...web, slots },
    "page",
    { path: "new/daily-issues" },
    {
      fetch: async (url, init) => {
        asked.push(`${init?.method ?? "GET"} ${url}`);

        return Promise.resolve(Response.json(nothingAt(url)));
      },
    },
  );

  await act(async () => {
    [...page.querySelectorAll("button")]
      .find(({ textContent }) => textContent === "Save")
      ?.click();

    await Promise.resolve();
  });

  expect(page.querySelector("[role='alert']")?.textContent).toBe(
    "Replace owner/name with your own first. Change it with the chips or in the JSON.",
  );

  expect(asked.some((each) => each.startsWith("PUT"))).toBe(false);
});

test("a run's row shows what it proposed and where each stands, and a waiting one is approved there", async () => {
  const asked: string[] = [];
  const slots = { page: web.pages?.[0]?.Page };

  const proposal = {
    action: "git-hosts.comment",
    title: "Comment",
    url: null,
    proposedAt: "2026-11-08T10:00:00.000Z",
  };

  const detail = {
    name: "triage",
    title: "Triage",
    paused: null,
    pausedUntil: null,
    nextAt: null,
    lastRun: null,
    file: "{}",
    routine: {
      title: "Triage",
      when: [{ kind: "webhook" }],
      do: { kind: "message", prompt: "Triage.", session: "s1" },
      proposes: "never",
    },
    runs: [
      {
        id: "r1",
        firedAt: "2026-11-08T10:00:00.000Z",
        cause: "event",
        sessionId: "s2",
        outcome: "ok",
        reason: null,
        endedAt: null,
        proposes: true,
        dryRun: true,
        proposals: [
          {
            ...proposal,
            id: "p1",
            input: { number: 3, body: "Looks like a duplicate of #2." },
            state: "waiting",
            result: null,
          },
          {
            ...proposal,
            id: "p2",
            input: { number: 3, body: "Spam" },
            state: "refused",
            result: "the routine allows comment at most 1 time a run",
          },
        ],
      },
    ],
    spentToday: 0,
    createdBy: null,
    changedBy: null,
    history: [],
    fedBy: [],
    feeds: [],
  };

  const page = renderPart(
    { ...web, slots },
    "page",
    { path: "triage" },
    {
      fetch: async (url, init) => {
        asked.push(`${init?.method ?? "GET"} ${url}`);

        return Promise.resolve(Response.json(detail));
      },
    },
  );

  await act(async () => until(() => asked.length > 0));

  const proposals = page.querySelector("ul[aria-label='Proposals']");

  expect(proposals?.textContent).toContain("Waiting for approval");
  expect(proposals?.textContent).toContain("Looks like a duplicate of #2.");

  expect(proposals?.textContent).toContain(
    "RefusedCommentthe routine allows comment at most 1 time a run",
  );

  expect(page.textContent).toContain("Dry run");

  expect(page.textContent).toContain(
    "Its runs write directly, so text strangers write",
  );

  await act(async () => {
    [...page.querySelectorAll("button")]
      .find((button) => button.textContent === "Approve")
      ?.click();

    await until(() => asked.some((each) => each.startsWith("POST")));
  });

  expect(asked.filter((each) => each.startsWith("POST"))).toEqual([
    "POST /api/ext/routines/routines/triage/proposals/p1/approve",
  ]);
});

test("a waiting run shows its question and who it is for, and the page who made and changed the routine", async () => {
  const asked: string[] = [];
  const slots = { page: web.pages?.[0]?.Page };

  const detail = {
    name: "triage",
    title: "Triage",
    paused: null,
    pausedUntil: null,
    nextAt: null,
    lastRun: null,
    file: "{}",
    runs: [
      {
        id: "r1",
        firedAt: "2026-11-08T10:00:00.000Z",
        cause: "event",
        sessionId: "s2",
        outcome: "waiting",
        reason: null,
        endedAt: null,
        questions: [
          {
            id: "q1",
            prompts: ["Which label fits?"],
            closesAt: "2026-11-09T10:00:00.000Z",
          },
        ],
        askedFor: ["Bo"],
      },
    ],
    spentToday: 0,
    createdBy: "Ana",
    changedBy: "Bo",
    history: [
      { by: "Bo", change: "changed", at: "2026-11-08T09:00:00.000Z" },
      { by: "Ana", change: "created", at: "2026-11-07T09:00:00.000Z" },
    ],
    fedBy: [],
    feeds: [],
  };

  const page = renderPart(
    { ...web, slots },
    "page",
    { path: "triage" },
    {
      fetch: async (url) => {
        asked.push(url);

        return Promise.resolve(Response.json(detail));
      },
    },
  );

  await act(async () => until(() => asked.length > 0));

  expect(page.textContent).toContain("Waiting for a person");

  expect(
    page.querySelector("ul[aria-label='Questions']")?.textContent,
  ).toContain(
    `Which label fits?For Bo. Waits until ${new Date("2026-11-09T10:00:00.000Z").toLocaleString()}.`,
  );

  expect(page.textContent).toContain("Made by Ana. Changed last by Bo.");
  expect(page.textContent).toContain("Made by Ana");
});

const typeInto = async (
  element: HTMLInputElement | HTMLTextAreaElement | null,
  value: string,
): Promise<void> => {
  if (element === null) {
    throw new Error("no such field");
  }

  await act(async () => {
    // Past React's own value property, so it sees the change.
    Reflect.set(
      Object.getPrototypeOf(element) as object,
      "value",
      value,
      element,
    );

    element.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

test("a group's board shows its routines, what waits on someone, its work, what each cost and its memory", async () => {
  const asked: string[] = [];
  const slots = { page: web.pages?.[0]?.Page };

  const run = (id: string, outcome: string) => ({
    id,
    firedAt: "2026-11-08T10:00:00.000Z",
    cause: "event",
    sessionId: `s-${id}`,
    outcome,
    reason: null,
    endedAt: null,
  });

  const board = {
    name: "shop",
    title: "Shop",
    paused: null,
    pausedUntil: null,
    spentToday: 7.5,
    file: "{}",
    group: { title: "Shop", budget: { dailySpend: 10 } },
    routines: [
      {
        name: "fix",
        title: "Fix bugs",
        group: "shop",
        paused: null,
        pausedUntil: null,
        nextAt: null,
        lastRun: run("r1", "ok"),
      },
    ],
    work: [
      {
        routine: "fix",
        title: "Fix bugs",
        key: "acme/shop/12",
        runs: [run("r2", "failed"), run("r1", "ok")],
      },
    ],
    waiting: [
      {
        routine: "fix",
        run: {
          ...run("r3", "waiting"),
          questions: [
            {
              id: "q",
              prompts: ["Which branch?"],
              closesAt: "2026-11-09T10:00:00.000Z",
            },
          ],
          askedFor: ["Ana"],
        },
      },
    ],
    costs: [
      {
        name: "fix",
        title: "Fix bugs",
        spentToday: 7.5,
        runs: 3,
        succeeded: 1,
        failed: 1,
        successRate: 0.5,
      },
    ],
    succeeded: 1,
    failed: 1,
    successRate: 0.5,
    memory: { "decisions.md": "## 2026-11-08 10:00 UTC, fix\n\nUse staging." },
  };

  const page = renderPart(
    { ...web, slots },
    "page",
    { path: "group:shop" },
    {
      fetch: async (url) => {
        asked.push(url);

        return Promise.resolve(Response.json(board));
      },
    },
  );

  await act(async () => until(() => asked.length > 0));

  expect(asked).toContain("/api/ext/routines/groups/shop");

  const text = page.textContent;

  expect(text).toContain(
    "Running. Spent today: 7.50 of its daily budget of 10. 50% of 2 ended runs succeeded.",
  );

  expect(text).toContain("Fix bugs");
  expect(text).toContain("fix: Which branch?For Ana");
  expect(text).toContain("Fix bugs: acme/shop/12");
  expect(text).toContain("Spent today: 7.50. 50% of 2 ended runs succeeded.");
  expect(text).toContain("Use staging.");
});

test("a new group's form saves its title, repositories, budget, on-call lists and editors", async () => {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const slots = { page: web.pages?.[0]?.Page };

  const page = renderPart(
    { ...web, slots },
    "page",
    { path: "team/group:new" },
    {
      repositories: [
        {
          url: "https://github.com/acme/shop",
          name: "acme/shop",
          group: "GitHub",
          host: "github.com",
        },
        {
          url: "https://github.com/acme/api",
          name: "acme/api",
          group: "GitHub",
          host: "github.com",
        },
      ],
      fetch: async (url, init) => {
        const method = init?.method ?? "GET";

        if (method === "POST") {
          sent.push({
            url,
            method,
            body: JSON.parse(init?.body as string) as unknown,
          });
        }

        return Promise.resolve(Response.json([]));
      },
    },
  );

  const field = (label: string) =>
    page.querySelector<HTMLInputElement>(`[aria-label='${label}']`);

  await typeInto(field("Name"), "shop");
  await typeInto(field("Title"), "Shop");

  // Repositories are picked from what the team's bots reach.
  act(() => {
    field("Repositories")?.click();
  });

  for (const name of ["acme/shop", "acme/api"]) {
    await until(
      () =>
        page.querySelector(`[role='option'][aria-label='${name}']`) !== null,
    );

    act(() => {
      page
        .querySelector<HTMLElement>(`[role='option'][aria-label='${name}']`)
        ?.click();
    });
  }

  expect(
    page.querySelector("button[aria-label='Repositories']")?.textContent,
  ).toBe("shop, api");

  // A group holds only repositories, so a folder can't be typed.
  await typeInto(
    page.querySelector("input[aria-label='Repositories']"),
    "/work/shop",
  );

  expect(
    page.querySelector("[role='dialog'][aria-label='Repositories']")
      ?.textContent,
  ).toContain("Nothing matches.");

  await typeInto(field("Daily budget"), "25");
  await typeInto(field("On call"), "triage: Ana, Bo\nnights: Bo");
  await typeInto(field("Editors"), "Ana, Bo");

  await act(async () => {
    page
      .querySelector<HTMLFormElement>("form[aria-label='Group']")
      ?.requestSubmit();

    await until(() => sent.length > 0);
  });

  expect(sent).toEqual([
    {
      url: "/api/ext/routines/team/groups",
      method: "POST",
      body: {
        name: "shop",
        group: {
          title: "Shop",
          repositories: [
            "https://github.com/acme/shop",
            "https://github.com/acme/api",
          ],
          budget: { dailySpend: 25 },
          onCall: { triage: ["Ana", "Bo"], nights: ["Bo"] },
          editors: ["Ana", "Bo"],
        },
        routines: {},
      },
    },
  ]);
});
