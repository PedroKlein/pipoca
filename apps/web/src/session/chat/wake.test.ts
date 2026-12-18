import { expect, test } from "bun:test";
import type { Session } from "@pipoca/protocol";
import { wakeLine } from "./wake";

const session = {
  status: "queued",
  archivedAt: null,
  online: true,
  waitsFor: null,
} as Session;

test("names each step of a wake", () => {
  expect(wakeLine(session, { resumes: true, seconds: 3 })).toEqual({
    title: "Waking up Pi",
    step: "waiting for a runner",
  });

  expect(
    wakeLine({ ...session, status: "starting" }, { resumes: true, seconds: 9 }),
  ).toEqual({ title: "Waking up Pi", step: "loading the Session" });
});

test("starts a new Session's Pi rather than waking it", () => {
  expect(wakeLine(session, { resumes: false, seconds: 0 })?.title).toBe(
    "Starting Pi",
  );
});

test("says why a wake waits and when it takes longer than usual", () => {
  expect(
    wakeLine(
      { ...session, waitsFor: "a runner that reaches git.acme.internal" },
      { resumes: true, seconds: 75 },
    )?.step,
  ).toBe(
    "waiting for a runner that reaches git.acme.internal, taking longer than usual",
  );

  expect(
    wakeLine({ ...session, online: false }, { resumes: true, seconds: 1 })
      ?.step,
  ).toBe("its runner is offline");
});

test("says nothing once Pi runs, or for an archived Session", () => {
  expect(
    wakeLine({ ...session, status: "idle" }, { resumes: true, seconds: 1 }),
  ).toBeUndefined();

  expect(
    wakeLine(
      { ...session, archivedAt: "2026-12-18T00:00:00Z" },
      { resumes: true, seconds: 1 },
    ),
  ).toBeUndefined();
});
