import { expect, test } from "bun:test";
import { renderPart, sessionWith } from "@pipoca/plugins/web/testing";
import type { Session, SessionEvent } from "@pipoca/protocol";
import type { ComponentType } from "react";
import { act, createElement } from "react";
import { web } from "./index";

const patch = `diff --git a/notes.txt b/notes.txt
--- a/notes.txt
+++ b/notes.txt
@@ -1 +1 @@
-old notes
+new notes
`;

const checkout = {
  name: "",
  pushable: true,
  files: [{ status: "M", path: "notes.txt" }],
  fileCount: 1,
  stat: " notes.txt | 2 +-",
  patch,
};

const opened = {
  name: "",
  status: "open",
  url: "https://github.com/acme/widgets/pull/7",
};

// A Session whose part published each key's data, as its stream replays it,
// with its panel open on the changes.
function rendered(
  published: readonly { plugin: string; key: string; data: unknown }[],
  fills?: Readonly<Record<string, ComponentType<never>>>,
): HTMLElement {
  const page = renderPart(
    web,
    "session.panel",
    { session: sessionWith({ published }) },
    { ...(fills && { fills }) },
  );

  act(() => {
    page.querySelector<HTMLButtonElement>("button[aria-label^=Diff]")?.click();
  });

  return page;
}

test("the panel's Changes section shows what the Session part last published under changes", () => {
  const page = rendered([
    { plugin: "changes", key: "changes", data: [] },
    { plugin: "other", key: "changes", data: [checkout, checkout] },
    { plugin: "changes", key: "changes", data: [checkout] },
  ]);

  expect(
    page.querySelector("[role=complementary]")?.getAttribute("aria-label"),
  ).toBe("Changes");

  expect(page.querySelector("[role=complementary] h3")?.textContent).toContain(
    "Changes (1 file)",
  );
});

test("the files a patch leaves out for their size are listed under it", () => {
  const page = rendered([
    {
      plugin: "changes",
      key: "changes",
      data: [
        {
          ...checkout,
          files: [
            ...checkout.files,
            {
              status: "A",
              path: "bun.lock",
              lines: { added: 9000, removed: 4 },
            },
            { status: "A", path: "logo.png" },
          ],
          fileCount: 3,
        },
      ],
    },
  ]);

  const panel = page.querySelector("[role=complementary]");

  expect(panel?.querySelector("h3")?.textContent).toContain("+9001 −5");
  expect(panel?.querySelector("summary")?.textContent).toContain("notes.txt");

  expect(
    [...(panel?.querySelectorAll("li") ?? [])].map((each) => each.textContent),
  ).toEqual(["bun.lock+9000 −4", "logo.png"]);
});

test("a Session that changed nothing has no Changes section", () => {
  const page = rendered([{ plugin: "changes", key: "changes", data: [] }]);

  expect(page.innerHTML).toBe("");
});

test("a pull request is offered only where it can be pushed from", () => {
  const offered = (
    pushable: boolean,
    archivedAt: string | null = null,
  ): boolean => {
    const session = sessionWith({
      published: [
        {
          plugin: "changes",
          key: "changes",
          data: [{ ...checkout, pushable }],
        },
      ],
    });

    const page = renderPart(web, "session.panel", {
      session: {
        ...session,
        events: (listener: (event: SessionEvent) => void) => {
          const stop = session.events(listener);

          listener({
            type: "session",
            session: { archivedAt } as unknown as Session,
          });

          return stop;
        },
      },
    });

    act(() => {
      page
        .querySelector<HTMLButtonElement>("button[aria-label^=Diff]")
        ?.click();
    });

    return page.textContent.includes("Create PR");
  };

  expect(offered(true)).toBe(true);
  expect(offered(false)).toBe(false);
  expect(offered(true, "2026-12-23T10:00:00.000Z")).toBe(false);
});

test("an open pull request's status slot is empty without a plugin to fill it", () => {
  const page = rendered([
    { plugin: "changes", key: "changes", data: [checkout] },
    { plugin: "changes", key: "pull-requests", data: [opened] },
  ]);

  const actions = page.querySelector(
    "[role=complementary] h3",
  )?.nextElementSibling;

  expect(
    [...(actions?.querySelectorAll("button, a") ?? [])].map(
      (each) => each.textContent,
    ),
  ).toEqual(["Push", "View PR"]);
});

test("another plugin fills an open pull request's status slot", () => {
  const Status = ({ url }: { readonly url: string }) =>
    createElement("span", { "data-status": url }, "Checks pass");

  const page = rendered(
    [
      { plugin: "changes", key: "changes", data: [checkout] },
      { plugin: "changes", key: "pull-requests", data: [opened] },
    ],
    { "pullRequest.status": Status as never },
  );

  expect(page.querySelector("[data-status]")?.getAttribute("data-status")).toBe(
    opened.url,
  );
});
