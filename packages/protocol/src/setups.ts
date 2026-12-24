import { Type } from "typebox";
import { fileChange } from "./browser";
import { pluginPart } from "./plugins";
import type { Wire } from "./wire";

// Something in a Profile's files that runs on the machine of a Session.
const runsCode = Type.Object({
  // Remote is a place Pi talks to: an MCP server, or a provider of models.
  // Unseen is a file no page can show, such as an image.
  kind: Type.Enum([
    "package",
    "extension",
    "script",
    "server",
    "command",
    "remote",
    "unseen",
  ]),
  path: Type.String(),
  // The name of the MCP server or provider.
  name: Type.Optional(Type.String()),
  // The package, command or URL. A file has only its path.
  what: Type.Optional(Type.String()),
  // The variables of the Environment it is sent.
  sent: Type.Optional(Type.Array(Type.String())),
  // The package it fetches at whatever version is newest, as a Pi source.
  unpinned: Type.Optional(Type.String()),
});

export type RunsCode = Wire<typeof runsCode>;

const setupFile = Type.Object({ path: Type.String(), text: Type.String() });

export type SetupFile = Wire<typeof setupFile>;

const setupProfile = Type.Object({
  name: Type.String(),
  path: Type.String(),
  // The path of the Profile it builds on, which comes with it.
  buildsOn: Type.Union([Type.String(), Type.Null()]),
  // The repository whoever shared it took it from.
  from: Type.Union([Type.String(), Type.Null()]),
  files: Type.Array(setupFile),
  runs: Type.Array(runsCode),
  // Why it can't be imported, if it can't.
  problem: Type.Union([Type.String(), Type.Null()]),
});

export type SetupProfile = Wire<typeof setupProfile>;

// A Pipoca plugin a setup uses: a folder of it, or a repository of its own,
// or a folder there, which nothing is known of until someone looks inside it.
const setupPlugin = Type.Object({
  path: Type.Union([Type.String(), Type.Null()]),
  url: Type.Union([Type.String(), Type.Null()]),
  id: Type.Union([Type.String(), Type.Null()]),
  description: Type.String(),
  parts: Type.Array(pluginPart),
  // Why it can't be installed, if it can't.
  problem: Type.Union([Type.String(), Type.Null()]),
});

export type SetupPlugin = Wire<typeof setupPlugin>;

// Something people make in a plugin, such as a routine. Only that plugin
// can tell what is in it (ADR 0091).
const setupItem = Type.Object({
  plugin: Type.String(),
  name: Type.String(),
  path: Type.String(),
  files: Type.Array(setupFile),
  // What its plugin says of it, or null when that plugin isn't on here.
  found: Type.Union([
    Type.Object({
      summary: Type.String(),
      also: Type.Array(Type.String()),
      runsCode: Type.Boolean(),
      missing: Type.Array(Type.String()),
      // The paths of the Profiles it names.
      profiles: Type.Array(Type.String()),
      // What the plugin's form opens with.
      value: Type.Unknown(),
    }),
    Type.Null(),
  ]),
  // Why it can't be set up, if it can't.
  problem: Type.Union([Type.String(), Type.Null()]),
});

export type SetupItem = Wire<typeof setupItem>;

// A plugin with every file of it, read without running any.
export const pluginContents = Type.Object({
  id: Type.String(),
  description: Type.String(),
  parts: Type.Array(pluginPart),
  files: Type.Array(setupFile),
  // The files too long to show, or not text.
  unseen: Type.Array(Type.String()),
  commit: Type.String(),
});

export type PluginContents = Wire<typeof pluginContents>;

// The plugin in a folder of a repository, or at its top without a path, at
// the commit the person looked at.
export const pluginAt = Type.Object({
  url: Type.String(),
  commit: Type.String(),
  path: Type.Optional(Type.String()),
});

// What a repository, or an export someone downloaded, holds (ADR 0091).
export const setup = Type.Object({
  commit: Type.String(),
  found: Type.Boolean({ description: "Whether it has a pipoca.json" }),
  readme: Type.Union([Type.String(), Type.Null()]),
  profiles: Type.Array(setupProfile),
  plugins: Type.Array(setupPlugin),
  items: Type.Array(setupItem),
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

const nullableText = Type.Union([Type.String(), Type.Null()]);

// Something a person can export, as others would get it (ADR 0091).
const exportable = Type.Object({
  // Names it among what can be exported.
  key: Type.String(),
  kind: Type.Enum(["profile", "plugin", "item"]),
  name: Type.String(),
  // The plugin an item belongs to.
  plugin: nullableText,
  // What an item leaves behind, such as its repository.
  without: Type.String(),
  // The repository a Profile was imported from.
  from: nullableText,
  // Where a plugin comes from, for one that goes out as an address.
  address: nullableText,
  // The Profiles it names or builds on. One that can't be exported here has no
  // key.
  uses: Type.Array(Type.Object({ key: nullableText, name: Type.String() })),
  // Empty for a plugin, which is only read once picked.
  files: Type.Array(setupFile),
});

export type Exportable = Wire<typeof exportable>;

export const exportables = Type.Array(exportable);

const picks = {
  // The keys of what to export.
  picks: Type.Array(Type.String(), { minItems: 1, maxItems: 300 }),
  team: Type.Optional(Type.Boolean()),
};

// What to export, and the repository it would go to.
export const exportWanted = Type.Object({
  ...picks,
  url: Type.Optional(Type.String()),
});

// Every file an export writes, and what to look at before it does.
export const exportReview = Type.Object({
  // Of exactly these files, which is all that goes out.
  digest: Type.String(),
  files: Type.Array(setupFile),
  // The keys that names stand in for.
  replaced: Type.Array(
    Type.Object({
      key: Type.String(),
      path: Type.String(),
      server: nullableText,
      as: Type.String(),
    }),
  ),
  // What looks like a key, each to remove or to say it isn't one.
  suspects: Type.Array(
    Type.Object({
      key: Type.String(),
      path: Type.String(),
      line: Type.Integer(),
      hash: Type.String(),
    }),
  ),
  repository: Type.Union([
    Type.Object({
      // Null for one that is empty.
      commit: nullableText,
      // Null when the host didn't say.
      anyoneCanRead: Type.Union([Type.Boolean(), Type.Null()]),
      changes: Type.Array(fileChange),
    }),
    Type.Null(),
  ]),
});

export type ExportReview = Wire<typeof exportReview>;

const reviewed = {
  ...picks,
  digest: Type.String(),
  // The hashes of the suspects the person says aren't keys.
  notKeys: Type.Array(Type.String(), { maxItems: 1000 }),
};

export const exportDownload = Type.Object(reviewed);

export const exportSend = Type.Object({
  ...reviewed,
  url: Type.String(),
  commit: nullableText,
});
