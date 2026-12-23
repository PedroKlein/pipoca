import type { PluginTest } from "@pipoca/testing";

// Minutes that pass with the server up, not a jump as when it was off.
export async function minutesPass(
  t: PluginTest,
  minutes: number,
): Promise<void> {
  for (let minute = 0; minute < minutes; minute++) {
    await t.clock.advance("1m");
  }
}
