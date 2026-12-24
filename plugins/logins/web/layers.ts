import { useLayerNames } from "@pipoca/plugins/web";
import type { Profile } from "@pipoca/protocol";
import type { LoginLayer } from "../src/model";

export function useLayerName(
  profiles: readonly Profile[],
): (layer: LoginLayer) => string {
  const names = useLayerNames();

  return (layer) => {
    if (layer === "base" || layer === "defaults") {
      return names[layer];
    }

    const id = layer.slice("profile:".length);

    return profiles.find((profile) => profile.id === id)?.name ?? id;
  };
}

// Where a person's own API keys go when they don't pick a layer. On a server
// just for its person that is the base, so the server's own work runs on them
// too.
export function ownKeyLayer(team: boolean): "base" | "defaults" {
  return team ? "defaults" : "base";
}
