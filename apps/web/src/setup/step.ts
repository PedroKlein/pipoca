import type { SetupStep } from "@pipoca/plugins/web";
import { pluginClient } from "@pipoca/plugins/web/host";
import type { Environment, Profile } from "@pipoca/protocol";
import { useState } from "react";
import { useLoad } from "../data/hooks";

// The server's setup, which an admin does once, or each person's own
// (ADR 0072).
export type Phase = "server" | "person";

export type StepAbout = Omit<SetupStep, "audience" | "after"> & {
  // A kernel step draws its own footer, to say what Continue saves.
  readonly ownFooter?: boolean;
  // Its reminder stays on home until it is done, but setup goes on without it.
  readonly canWait?: boolean;
  // What it says instead on a server just for its person.
  readonly solo?: Partial<Pick<SetupStep, "summary" | "description">>;
};

export interface WizardStep {
  // The kernel step's id, or the plugin's that adds it.
  readonly id: string;
  readonly phase: Phase;
  readonly step: StepAbout;
}

export const connected = ({ online, onDemand }: Environment): boolean =>
  online || onDemand;

export function hasContent(profile: Profile): boolean {
  return (
    profile.agentsMd !== "" ||
    profile.packages.length > 0 ||
    Object.keys(profile.mcpServers).length > 0
  );
}

// Runners come online and report models without a topic, so a step that
// isn't done yet looks again every few seconds.
export function useDone(about: WizardStep | undefined): boolean | undefined {
  const [waiting, setWaiting] = useState(true);

  const { data } = useLoad(
    about === undefined ? "setup" : `setup ${about.phase} ${about.id}`,
    async () =>
      about?.step.done(pluginClient({ id: about.id })) ?? Promise.resolve(true),
    {
      enabled: about !== undefined,
      topics: [
        ...(about?.step.topics ?? []),
        ...(about?.step.changes ?? []).map(
          (name) => `${about?.id ?? ""}.${name}`,
        ),
      ],
      ...(waiting && { everyMs: 2000 }),
    },
  );

  if (waiting !== (data !== true)) {
    setWaiting(data !== true);
  }

  return data;
}
