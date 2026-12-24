import { expect, test } from "bun:test";
import { renderPart } from "@pipoca/plugins/web/testing";
import { until } from "@pipoca/testing/until";
import { act } from "react";
import { web } from "./index";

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

test("a new Project can pick a folder of its Environment, before any Session used one", async () => {
  const slots = { page: web.pages?.[0]?.Page };

  const page = renderPart(
    { ...web, slots },
    "page",
    { path: "all" },
    {
      fetch: async (url) => {
        const answer = url.endsWith("/api/environments")
          ? [{ id: "e1", name: "This machine", folders: ["/work/shop"] }]
          : [];

        return Promise.resolve(
          Response.json(
            /base-profile|profile-defaults|model-choices/.test(url)
              ? { settings: {}, favorites: [], recent: [], hidden: [] }
              : answer,
          ),
        );
      },
    },
  );

  const click = async (selector: string, text = ""): Promise<void> => {
    const found = () =>
      [...page.querySelectorAll<HTMLElement>(selector)].find(
        ({ textContent }) => textContent.includes(text),
      );

    await act(async () => until(() => found() !== undefined));

    act(() => {
      found()?.click();
    });
  };

  await click("button", "New Project");
  await click("button[aria-label='Repositories']");
  await click("[role='option'][aria-label='shop']");

  expect(
    page.querySelector("button[aria-label='Repositories']")?.textContent,
  ).toBe("shop");
});
