import type { SetupFile } from "@pipoca/protocol";
import { holds } from "../../setup/pi-setup";
import { pickedOf } from "../../setup/profile-import";

// What Profiles hold in a few words each, by the keys given.
export async function summariesOf(
  profiles: readonly {
    readonly key: string;
    readonly files: readonly SetupFile[];
  }[],
): Promise<ReadonlyMap<string, string>> {
  return new Map(
    await Promise.all(
      profiles.map(
        async ({ key, files }) =>
          [
            key,
            holds(
              await pickedOf(
                files.map((file) => [
                  file.path,
                  new File([file.text], file.path),
                ]),
              ),
            ),
          ] as const,
      ),
    ),
  );
}
