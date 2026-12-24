import { existsSync, realpathSync } from "node:fs";

// The file behind links, or the path itself when nothing is there.
export function realPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : path;
}
