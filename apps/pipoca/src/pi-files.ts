import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Log } from "@pipoca/protocol";
import { dataFolder } from "./data-folder";
import { piArchive, piVersion } from "./pi-archive";

// Pi reads its themes, export page, changelog and docs from a folder beside
// its binary, and a deployed pipoca is one file. build.ts points Pi here.
// Pi does without most of them, so a home that can't hold them stops nothing.
export async function unpackPiFiles(log: Log): Promise<void> {
  const folder = join(dataFolder(), "pi", piVersion);

  if (piArchive === undefined || existsSync(folder)) {
    return;
  }

  try {
    await unpack(piArchive, folder);
  } catch (error) {
    log("Pi's own files not unpacked", { folder, error: String(error) });
  }
}

async function unpack(path: string, folder: string): Promise<void> {
  await mkdir(dirname(folder), { recursive: true });
  const partial = await mkdtemp(`${folder}-`);

  try {
    const archive = new Bun.Archive(await Bun.file(path).bytes());
    await archive.extract(partial);
    await rename(partial, folder);
  } catch (error) {
    await rm(partial, { recursive: true, force: true });

    // Another Session unpacked them in the meantime.
    if (!existsSync(folder)) {
      throw error;
    }
  }
}
