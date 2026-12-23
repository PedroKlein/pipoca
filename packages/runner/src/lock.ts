import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { JoinRefused } from "./client";

const sqliteBusy = 5;

// Holds the agent's data folder until released. An SQLite lock, which the
// system drops with the process however it ends, where a file with a pid
// would outlive a killed agent.
export function holdFolder(dataDir: string): () => void {
  mkdirSync(dataDir, { recursive: true });
  const held = new DatabaseSync(join(dataDir, "agent.lock"));

  try {
    held.exec("pragma busy_timeout = 0; begin exclusive");
  } catch (error) {
    // A file system without locks, such as some network ones, holds nothing.
    if ((error as { errcode?: number }).errcode === sqliteBusy) {
      held.close();

      throw new JoinRefused(
        `another pipoca agent already runs from ${dataDir}; stop it, or give this one its own --data-dir`,
        { cause: error },
      );
    }
  }

  return () => {
    held.close();
  };
}
