import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

type Providers = Readonly<Record<string, unknown>>;

// The models.json Pi reads for a Profile's folder: the Profile's providers
// over the machine's own (ADR 0090). One of the Profile's that can't be read
// is left for Pi to report.
export async function modelsFile(
  agentDir: string,
  machine: string,
): Promise<string> {
  const own = join(agentDir, "models.json");
  const profile = await providersIn(own);

  if (profile === undefined) {
    return existsSync(own) ? own : machine;
  }

  const path = join(agentDir, ".pipoca-models.json");

  const content = JSON.stringify({
    providers: { ...(await providersIn(machine)), ...profile },
  });

  const before = await readFile(path, "utf8").catch(() => undefined);

  // Sessions on one Profile share its folder, even from their containers.
  if (before !== content) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, content, { mode: 0o600 });
    await rename(temporary, path);
  }

  return path;
}

// The providers a Profile's models.json sets up, by id.
export async function profileProviders(agentDir: string): Promise<Providers> {
  return (await providersIn(join(agentDir, "models.json"))) ?? {};
}

async function providersIn(path: string): Promise<Providers | undefined> {
  try {
    const text = (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
    const file = Bun.JSONC.parse(text) as { readonly providers?: unknown };

    return typeof file.providers === "object" && file.providers !== null
      ? { ...file.providers }
      : undefined;
  } catch {
    return undefined;
  }
}
