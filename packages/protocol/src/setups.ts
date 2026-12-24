import { Type } from "typebox";
import type { Wire } from "./wire";

// Something in a Profile's files that runs on the machine of a Session.
const runsCode = Type.Object({
  kind: Type.Enum(["package", "extension", "script", "server", "command"]),
  path: Type.String(),
  // The package, command or MCP server. A file has only its path.
  what: Type.Optional(Type.String()),
  // The package it fetches at whatever version is newest, as a Pi source.
  unpinned: Type.Optional(Type.String()),
});

export type RunsCode = Wire<typeof runsCode>;

const setupProfile = Type.Object({
  name: Type.String(),
  path: Type.String(),
  // The path of the Profile it builds on, which comes with it.
  buildsOn: Type.Union([Type.String(), Type.Null()]),
  files: Type.Array(Type.Object({ path: Type.String(), text: Type.String() })),
  runs: Type.Array(runsCode),
});

export type SetupProfile = Wire<typeof setupProfile>;

// What a repository, or an export someone downloaded, holds (ADR 0091).
export const setup = Type.Object({
  commit: Type.String(),
  found: Type.Boolean({ description: "Whether it has a pipoca.json" }),
  readme: Type.Union([Type.String(), Type.Null()]),
  profiles: Type.Array(setupProfile),
});

export type Setup = Wire<typeof setup>;

// Which Profiles to take, at the commit the person looked at.
export const importSetup = Type.Object({
  url: Type.String(),
  commit: Type.String(),
  profiles: Type.Array(Type.String(), { minItems: 1, maxItems: 100 }),
  team: Type.Optional(Type.Boolean()),
  // The exact version the person set for a package without one, by source.
  versions: Type.Optional(Type.Record(Type.String(), Type.String())),
});

export type ImportSetup = Wire<typeof importSetup>;
