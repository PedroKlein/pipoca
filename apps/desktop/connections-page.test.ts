import { expect, test } from "bun:test";
import { join } from "node:path";
import { Window } from "happy-dom";
import { until } from "@pipoca/testing/until";

const html = await Bun.file(join(import.meta.dir, "src", "index.html")).text();

const thisMac = {
  id: "this-mac",
  name: "This Mac",
  kind: "thisMac",
  folders: [],
  atLogin: false,
};

interface Page {
  readonly text: () => string;
  readonly press: (label: string) => void;
  readonly add: (place: string) => void;
  readonly tell: (event: string, payload: unknown) => void;
  // What the page asked the app to do, besides listing.
  readonly asked: unknown[][];
}

// The page as the app shows it, with the app's side answered here.
function open({
  first,
  stopped = [],
  outside = [],
  unread = null,
}: {
  readonly first: string | null;
  readonly stopped?: readonly unknown[];
  readonly outside?: readonly string[];
  readonly unread?: string | null;
}): Page {
  const window = new Window({
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
    },
  });

  const asked: unknown[][] = [];
  const hears = new Map<string, (event: { payload: unknown }) => void>();
  let connections: unknown[] = [thisMac];
  let once = first;

  const answers: Record<string, (args: never) => unknown> = {
    list: () => {
      const listing = {
        connections,
        running: outside,
        outside,
        signingIn: [],
        home: "/Users/pedro",
        update: null,
        first: once,
        stopped,
        unread,
      };

      once = null;

      return listing;
    },
    save: (args: { connections: unknown[] }) => {
      connections = args.connections;
    },
    free_port: () => 7520,
  };

  Object.assign(window, {
    __TAURI__: {
      core: {
        invoke: async (command: string, args?: unknown) => {
          if (command !== "list") {
            asked.push([command, args]);
          }

          return Promise.resolve(answers[command]?.(args as never));
        },
      },
      event: {
        listen: (
          event: string,
          hear: (event: { payload: unknown }) => void,
        ) => {
          hears.set(event, hear);
        },
      },
    },
  });

  window.document.write(html);

  const shown = (): string[] =>
    [...window.document.querySelectorAll("h1, p, button, li")]
      .filter((element) => element.closest("[hidden]") === null)
      .map((element) => element.textContent.trim());

  return {
    text: () => shown().join("\n"),
    press: (label) => {
      [...window.document.querySelectorAll("button")]
        .find(
          (button) =>
            button.closest("[hidden]") === null &&
            button.textContent.trim() === label,
        )
        ?.click();
    },
    add: (place) => {
      const input = window.document.querySelector("input[name=place]");

      if (input instanceof window.HTMLInputElement) {
        input.value = place;
      }

      window.document
        .querySelector("form")
        ?.dispatchEvent(new window.Event("submit", { cancelable: true }));
    },
    tell: (event, payload) => {
      hears.get(event)?.({ payload });
    },
    asked,
  };
}

test("starts this machine at once when there is nothing else to open", async () => {
  const page = open({ first: "this-mac" });

  await until(() => page.text().includes("Starting Pipoca on this Mac"));

  expect(page.asked).toEqual([["open", { id: "this-mac" }]]);
  expect(page.text()).not.toContain("Pick where your Sessions run.");
});

test("lists the connections when asked for them", async () => {
  const page = open({ first: null });

  await until(() => page.text().includes("Pick where your Sessions run."));

  expect(page.asked).toEqual([]);
});

test("says that a server stopped by itself while the window showed its pages", async () => {
  const page = open({
    first: null,
    stopped: [
      {
        id: "this-mac",
        error: "Pipoca stopped by itself.",
        log: "/logs/this-mac.log",
      },
    ],
  });

  await until(() => page.text().includes("Pipoca stopped by itself."));

  expect(page.text()).toContain("The whole log is in /logs/this-mac.log");
});

test("moves to another port when a program has Pipoca's", async () => {
  const page = open({ first: "this-mac" });
  await until(() => page.asked.length === 1);

  page.tell("stopped", {
    id: "this-mac",
    error:
      "Another program is using port 7420. Stop it, or pick another port with --port.",
    log: "/logs/this-mac.log",
  });

  expect(page.text()).toContain(
    "Another program is using port 7420 on this Mac. Pipoca can use a different one.",
  );

  page.press("Use another port");
  await until(() => page.asked.length === 4);

  expect(page.asked.slice(1)).toEqual([
    ["free_port", undefined],
    ["save", { connections: [{ ...thisMac, port: 7520 }] }],
    ["open", { id: "this-mac" }],
  ]);
});

test("says why it couldn't start, with its log, another try and other ways", async () => {
  const page = open({ first: "this-mac" });
  await until(() => page.asked.length === 1);

  page.tell("stopped", {
    id: "this-mac",
    error: "error: the database is from a newer Pipoca",
    log: "/logs/this-mac.log",
  });

  expect(page.text()).toContain("the database is from a newer Pipoca");

  page.press("Show the log");
  page.press("Try again");
  await until(() => page.asked.length === 3);

  expect(page.text()).toContain("Starting Pipoca on this Mac");

  page.press("Other ways to connect");
  await until(() => page.text().includes("Pick where your Sessions run."));

  expect(page.asked.slice(1)).toEqual([
    ["show_log", { id: "this-mac" }],
    ["open", { id: "this-mac" }],
    ["stop", { id: "this-mac" }],
  ]);
});

test("offers no Stop for a server the app didn't start", async () => {
  const page = open({ first: null, outside: ["this-mac"] });

  await until(() => page.text().includes("Started outside the app"));

  expect(page.text()).not.toContain("Stop");
});

test("says where a list of connections it couldn't read went", async () => {
  const page = open({ first: null, unread: "/config/connections.unread.json" });

  await until(() => page.text().includes("/config/connections.unread.json"));
});

test.each([
  { choice: "A Pipoca server", kind: "server", at: { url: "https://pi.box/" } },
  { choice: "A machine over SSH", kind: "ssh", at: { host: "pi.box" } },
])(
  "asks what an address that could be either is, and adds $choice",
  async ({ choice, kind, at }) => {
    const page = open({ first: null });
    await until(() => page.text().includes("Pick where your Sessions run."));

    page.add("pi.box");
    await until(() => page.text().includes("What is pi.box?"));

    expect(page.asked).toEqual([]);

    page.press(choice);
    await until(() => page.asked.length === 1);

    expect(page.asked).toMatchObject([
      ["save", { connections: [thisMac, { kind, ...at }] }],
    ]);
  },
);

test("adds user@host as a machine over SSH at once", async () => {
  const page = open({ first: null });
  await until(() => page.text().includes("Pick where your Sessions run."));

  page.add("ana@devbox");
  await until(() => page.asked.length === 1);

  expect(page.asked).toMatchObject([
    ["save", { connections: [thisMac, { kind: "ssh", host: "ana@devbox" }] }],
  ]);
});
