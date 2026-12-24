import { request } from "../data/client";

// Does what restarts the server, and loads the page again once it is back.
export async function acrossRestart(
  restart: () => Promise<unknown>,
  onRestarting: () => void,
): Promise<void> {
  const before = await startedAt();

  await restart();
  onRestarting();
  await back(before);
  location.reload();
}

// The old server keeps answering while it stops its Sessions, so this waits
// for one that started later.
async function back(before: string | undefined): Promise<void> {
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 500));

    const now = await startedAt();

    if (now !== undefined && now !== before) {
      return;
    }
  }
}

async function startedAt(): Promise<string | undefined> {
  return request("health").then(
    ({ started }) => started,
    () => undefined,
  );
}
