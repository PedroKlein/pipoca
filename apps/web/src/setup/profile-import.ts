import { profilePath } from "@pipoca/protocol";
import { base64 } from "../settings/profiles/folder";

// One thing in a picked Pi agent folder that the person can leave out.
interface Item {
  readonly id: string;
  readonly group: Group;
  readonly label: string;
}

export const groups = [
  "Instructions",
  "Skills",
  "Prompts",
  "Extensions",
  "Packages",
  "MCP servers",
  "Models",
] as const;

type Group = (typeof groups)[number];

export const whatComes =
  "Logins and history stay behind. Keys in models.json come along and are stored encrypted.";

export interface Picked {
  // Paths inside the agent folder, with the picked folder's name left out.
  readonly files: ReadonlyMap<string, File>;
  readonly items: readonly Item[];
  readonly packages: readonly unknown[];
  readonly mcpServers: Readonly<Record<string, unknown>>;
  // The model providers in models.json, by id.
  readonly providers: Readonly<Record<string, unknown>>;
  readonly settings: Readonly<Record<string, unknown>>;
}

function packageName(entry: unknown): string {
  if (typeof entry === "string") {
    return entry;
  }

  const source =
    typeof entry === "object" && entry !== null && "source" in entry
      ? entry.source
      : undefined;

  return typeof source === "string" ? source : JSON.stringify(entry);
}

function itemOf(path: string): Item | undefined {
  if (["AGENTS.md", "SYSTEM.md", "APPEND_SYSTEM.md"].includes(path)) {
    return { id: "instructions", group: "Instructions", label: "Instructions" };
  }

  const [folder, name] = path.split("/");

  const named = {
    Skills: "skills",
    Prompts: "prompts",
    Extensions: "extensions",
  };

  for (const [group, at] of Object.entries(named)) {
    if (folder === at && name !== undefined) {
      const label = name.replace(/\.(md|ts|js)$/, "");

      return { id: `${at}/${label}`, group: group as Group, label };
    }
  }

  return undefined;
}

async function jsonFile(
  file: File | undefined,
): Promise<Readonly<Record<string, unknown>>> {
  return file === undefined ? {} : (parsed(await file.text()) ?? {});
}

// Pi reads models.json with line comments and trailing commas.
function parsed(text: string): Readonly<Record<string, unknown>> | undefined {
  const plain = text
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*/g, "$1")
    .replace(/("(?:\\.|[^"\\])*")|,(\s*[}\]])/g, "$1$2");

  try {
    return record(JSON.parse(plain));
  } catch {
    return undefined;
  }
}

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

// The providers a saved models.json has, which an import must not lose.
export function savedProviders(text: string): Existing["providers"] {
  const file = parsed(text);

  if (file === undefined) {
    throw new Error(
      "Your saved models.json isn't valid JSON, so nothing was imported. Fix it in Settings, Profiles first.",
    );
  }

  return record(file["providers"]);
}

// The files a browser's folder picker gives, by their paths inside it.
export const chosenFiles = (
  chosen: readonly File[],
): readonly (readonly [string, File])[] =>
  chosen.map((file) => [
    file.webkitRelativePath.split("/").slice(1).join("/"),
    file,
  ]);

export async function pickedOf(
  chosen: readonly (readonly [string, File])[],
): Promise<Picked> {
  const files = new Map(chosen.filter(([path]) => profilePath(path)));

  const items = new Map<string, Item>();

  for (const path of files.keys()) {
    const item = itemOf(path);

    if (item !== undefined) {
      items.set(item.id, item);
    }
  }

  const { packages, ...settings } = await jsonFile(files.get("settings.json"));
  const listed = Array.isArray(packages) ? (packages as unknown[]) : [];

  for (const entry of listed) {
    const name = packageName(entry);

    items.set(`package/${name}`, {
      id: `package/${name}`,
      group: "Packages",
      label: name,
    });
  }

  const mcpServers = record(
    (await jsonFile(files.get("mcp.json")))["mcpServers"],
  );

  const providers = record(
    (await jsonFile(files.get("models.json")))["providers"],
  );

  for (const name of Object.keys(mcpServers)) {
    items.set(`mcp/${name}`, {
      id: `mcp/${name}`,
      group: "MCP servers",
      label: name,
    });
  }

  for (const name of Object.keys(providers)) {
    items.set(`provider/${name}`, {
      id: `provider/${name}`,
      group: "Models",
      label: name,
    });
  }

  return {
    files,
    items: [...items.values()],
    packages: listed,
    mcpServers,
    providers,
    settings,
  };
}

// What the folder goes into already holds, which the import adds to.
export interface Existing {
  readonly packages: readonly unknown[];
  readonly settings: Readonly<Record<string, unknown>>;
  readonly mcpServers: Readonly<Record<string, unknown>>;
  readonly providers: Readonly<Record<string, unknown>>;
}

// The picked folder's files without what the person left out, with
// settings.json, mcp.json and models.json rewritten to match and added to what
// is there.
export async function filesToImport(
  picked: Picked,
  left: ReadonlySet<string>,
  existing: Existing,
): Promise<Record<string, string>> {
  const files: Record<string, string> = {};

  const encode = (text: string): string =>
    base64(new TextEncoder().encode(text));

  for (const [path, file] of picked.files) {
    const item = itemOf(path);

    if (
      path === "settings.json" ||
      path === "mcp.json" ||
      path === "models.json" ||
      (item !== undefined && left.has(item.id))
    ) {
      continue;
    }

    files[path] = base64(new Uint8Array(await file.arrayBuffer()));
  }

  const kept = picked.packages.filter(
    (entry) => !left.has(`package/${packageName(entry)}`),
  );

  const there = new Set(existing.packages.map(packageName));

  const packages = [
    ...existing.packages,
    ...kept.filter((entry) => !there.has(packageName(entry))),
  ];

  if (picked.files.has("settings.json")) {
    files["settings.json"] = encode(
      JSON.stringify(
        { ...existing.settings, ...picked.settings, packages },
        null,
        2,
      ),
    );
  }

  const keptOf = (
    entries: Readonly<Record<string, unknown>>,
    kind: string,
  ): Readonly<Record<string, unknown>> =>
    Object.fromEntries(
      Object.entries(entries).filter(([name]) => !left.has(`${kind}/${name}`)),
    );

  const mcpServers = {
    ...existing.mcpServers,
    ...keptOf(picked.mcpServers, "mcp"),
  };

  if (Object.keys(mcpServers).length > 0) {
    files["mcp.json"] = encode(JSON.stringify({ mcpServers }, null, 2));
  }

  const added = keptOf(picked.providers, "provider");

  if (Object.keys(added).length > 0) {
    files["models.json"] = encode(
      JSON.stringify(
        { providers: { ...existing.providers, ...added } },
        null,
        2,
      ),
    );
  }

  return files;
}
