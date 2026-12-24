import type { PiPackage } from "@pipoca/protocol";
import { useLayerNames } from "@pipoca/plugins/web";
import { useMe } from "../../data/hooks";

// A package is a source such as npm:name, or a JSON object with Pi's
// filters.
export function packageText(pkg: PiPackage): string {
  return typeof pkg === "string" ? pkg : JSON.stringify(pkg);
}

export function packageOf(text: string): unknown {
  return text.startsWith("{") ? JSON.parse(text) : text;
}

// Not Profile ids, so no Profile's page can take them.
export const layerHashes = { base: ":base", defaults: ":defaults" } as const;

export type Layer = keyof typeof layerHashes;

// Each layer's routes: the admin's base and each person's own.
export const layerRoutes = {
  base: "settings.baseProfile",
  defaults: "me.profileDefaults",
} as const;

export const chipClass =
  "flex h-7 items-center gap-1.5 rounded-full border border-line bg-elevated px-3 text-label text-fg hover:bg-hover aria-[current=page]:border-fg-strong aria-[current=page]:bg-fg-strong aria-[current=page]:text-bg";

// The colours of a layer's source tag.
export const layerMarks: Readonly<Record<Layer, string>> = {
  base: "bg-butter text-fg-strong",
  defaults: "bg-working text-bg",
};

interface Listing {
  // Beside the person's Profiles.
  readonly listed: readonly Layer[];
  // Under Advanced, and in a Profile's layers only once it holds something.
  readonly advanced: readonly Layer[];
  readonly about: Readonly<Record<Layer, string>>;
}

const listings: Readonly<Record<"team" | "solo", Listing>> = {
  team: {
    listed: ["base", "defaults"],
    advanced: [],
    about: {
      base: "Every Session on this server, personal and team, loads this under its own Profile. Give everyone skills, instructions, packages, MCP servers and prompts here, and provider extensions so every Session can use their models. People see it on their Profiles and can turn items off there.",
      defaults:
        "Yours, under every Profile of yours and over the Server base. Put what you want in every Session here, such as your instructions and the providers you use, and turn off what you don't want from the Server base.",
    },
  },
  solo: {
    listed: ["defaults"],
    advanced: ["base"],
    about: {
      base: "Loads under your Pi setup in every Session. Most installs leave it empty: it's for what the server's admins give everyone once more people use it.",
      defaults:
        "What Pi knows and can do in every Session, like your ~/.pi/agent. A Profile adds to it for some of your work.",
    },
  },
};

// How this server lists the layers under a person's Profiles.
export function useLayers(): Listing & {
  readonly names: Readonly<Record<Layer, string>>;
} {
  const { team } = useMe();
  const names = useLayerNames();

  return { ...listings[team ? "team" : "solo"], names };
}
