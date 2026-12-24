import { useViewer } from "./parts";

const layerNames = {
  team: { base: "Server base", defaults: "My defaults" },
  solo: { base: "Server base", defaults: "Your Pi setup" },
} as const;

// What the two layers under a person's Profiles are called (ADR 0074). On a
// server just for its person, their own layer is simply their Pi setup.
export function useLayerNames(): Readonly<Record<"base" | "defaults", string>> {
  return layerNames[useViewer().team ? "team" : "solo"];
}
