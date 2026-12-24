import { plural } from "@pipoca/ui";
import { request } from "../data/client";
import { useLoad } from "../data/hooks";
import { type Picked, pickedOf } from "./profile-import";

interface PiSetup {
  // Undefined until it is known, null when there is nothing to bring.
  readonly found: Picked | null | undefined;
}

// What the Pi agent folder on a solo install's own machine holds (ADR 0089).
export function usePiSetup(): PiSetup {
  const { data, error } = useLoad("pi-setup", async () => {
    const setup = await request("me.piSetup");

    const picked = await pickedOf(
      Object.entries(setup?.files ?? {}).map(([path, content]) => [
        path,
        new File([bytes(content)], path),
      ]),
    );

    return picked.items.length === 0 ? null : picked;
  });

  return { found: error === undefined ? data : null };
}

const bytes = (content: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(content), (char) => char.charCodeAt(0));

const counted = [
  ["Packages", "package"],
  ["Skills", "skill"],
  ["Prompts", "prompt"],
  ["Extensions", "extension"],
  ["MCP servers", "MCP server"],
  ["Models", "model provider"],
] as const;

export function holds({ items }: Picked): string {
  const instructions = items.some(({ group }) => group === "Instructions");

  const parts = counted.flatMap(([group, noun]) => {
    const count = items.filter((item) => item.group === group).length;

    return count === 0 ? [] : [plural(count, noun)];
  });

  return [...(instructions ? ["Instructions"] : []), ...parts].join(", ");
}
