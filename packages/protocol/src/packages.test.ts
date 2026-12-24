import { expect, test } from "bun:test";
import { hasExactVersion, packageRepository, packageVersion } from "./packages";

test.each([
  ["npm:pi-lint", "npm:pi-lint", undefined, false],
  ["npm:pi-lint@1.2.3", "npm:pi-lint", "1.2.3", true],
  ["npm:@me/lint@^1.2", "npm:@me/lint", "^1.2", false],
  ["npm:@me/lint@1.2.3-beta.1", "npm:@me/lint", "1.2.3-beta.1", true],
  ["git:github.com/me/kit", "git:github.com/me/kit", undefined, false],
  ["git:github.com/me/kit@feat/x", "git:github.com/me/kit", "feat/x", false],
  ["git:github.com/me/kit#v1", "git:github.com/me/kit", "v1", false],
  ["git:git@h.test:me/kit@v1", "git:git@h.test:me/kit", "v1", false],
  ["ssh://git@h.test/me/kit", "ssh://git@h.test/me/kit", undefined, false],
  [
    "https://h.test/me/kit.git@0123abc",
    "https://h.test/me/kit.git",
    "0123abc",
    true,
  ],
  ["./tools@2", "./tools@2", undefined, true],
])("splits %s", (source, unversioned, version, exact) => {
  const parts = packageVersion(source);

  expect(parts.unversioned).toBe(unversioned);
  expect(parts.version).toBe(version);
  expect(hasExactVersion(source)).toBe(exact);
});

test.each([
  ["git:github.com/me/kit@v1", "https://github.com/me/kit"],
  ["git:git@h.test:me/kit", "https://h.test/me/kit"],
  ["git:https://h.test:8443/me/kit.git", "https://h.test:8443/me/kit.git"],
  ["ssh://git@h.test:22/me/kit", "https://h.test/me/kit"],
  ["npm:kit", undefined],
])("reads %s over https", (source, url) => {
  expect(packageRepository(source)).toBe(url);
});
