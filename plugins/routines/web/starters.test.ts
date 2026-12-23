import { expect, test } from "bun:test";
import { allowedActions, routineOf } from "../src/routine";
import { starters } from "./starters";

// What the git hosts plugin offers a routine's runs.
const offered = ["pullRequest", "comment", "labels"].map((name) => ({
  type: `git-hosts.${name}` as const,
  title: name,
  input: {},
}));

test("a starter whose runs may only propose lists the actions its prompt asks for", () => {
  const asked = starters
    .filter(({ routine }) => JSON.stringify(routine).includes("git-hosts."))
    .map(({ name, routine }) => ({
      name,
      actions: allowedActions(routineOf(routine), offered).map(
        ({ action }) => action.type,
      ),
    }));

  expect(asked).toEqual([
    {
      name: "issue-to-pull-request",
      actions: ["git-hosts.pullRequest", "git-hosts.comment"],
    },
    { name: "ci-doctor", actions: ["git-hosts.pullRequest"] },
    { name: "triage", actions: ["git-hosts.labels", "git-hosts.comment"] },
  ]);
});
