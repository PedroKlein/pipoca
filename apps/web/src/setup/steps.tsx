import type {
  PersonSetupStepId,
  ServerSetupStepId,
  SetupStep,
  WebPart,
} from "@pipoca/plugins/web";
import { request } from "../data/client";
import { enabledPlugins } from "../plugins";
import { showsFor } from "../scope";
import {
  type Phase,
  type StepAbout,
  type WizardStep,
  connected,
  hasContent,
} from "./step";
import { ProfileStepPage } from "./offered-profiles";
import { WhereStep } from "./where-step";
import { WhoStep } from "./server/who-step";
import { PluginsStep } from "./server/plugins-step";
import { BaseProfileStep, baseProfileDone } from "./server/base-profile-step";
import { ServerWhereStep } from "./server/where-step";
import { NewcomersStep } from "./server/newcomers-step";

const always = async (): Promise<boolean> => Promise.resolve(true);

const serverKernel: Readonly<Record<ServerSetupStepId, StepAbout>> = {
  who: {
    title: "Who it is for",
    summary: "Just me or a team",
    heading: "Who is this Pipoca for?",
    description:
      "This decides what we ask next. You can open it to a team later from Settings, People.",
    done: async () => (await request("settings.serverSetup")).usedBy !== null,
    topics: ["server-setup"],
    ownFooter: true,
    Step: WhoStep,
  },
  plugins: {
    title: "Plugins",
    summary: "What the server does",
    heading: "What should this server do?",
    description:
      "Everything past the basics is a plugin. Turn on what the team needs; plugins with something to set up add their own step after this one. You can change this later in Settings, Plugins.",
    wide: true,
    done: always,
    Step: PluginsStep,
  },
  "default-profile": {
    title: "Server default Profile",
    summary: "Packages and instructions under every Session",
    heading: "Server default Profile",
    description:
      "It sits under every Session on this server, personal and team, below each person's own default Profile. Add packages everyone needs, including ones that add model providers, so every model picker lists them.",
    wide: true,
    optional: true,
    done: baseProfileDone,
    topics: ["profiles"],
    Step: BaseProfileStep,
  },
  where: {
    title: "Where Sessions run",
    summary: "Templates and team machines",
    heading: "Where do Sessions run?",
    description:
      "Pick any that apply. People choose between them when they start a Session.",
    only: "team",
    done: always,
    Step: ServerWhereStep,
  },
  newcomers: {
    title: "New people",
    summary: "Their steps and invites",
    heading: "What new people get",
    description:
      "This is what someone sees the first time they sign in. Anything you've already answered for them is shown as done.",
    only: "team",
    wide: true,
    done: always,
    ownFooter: true,
    Step: NewcomersStep,
  },
};

const personKernel: Readonly<
  Record<Exclude<PersonSetupStepId, "welcome">, StepAbout>
> = {
  where: {
    title: "Where Pi works",
    summary: "This computer, another machine or a cluster",
    heading: "Where should Pi work?",
    description:
      "Each place becomes an Environment, and you choose between them when you start a Session.",
    canWait: true,
    done: async () => (await request("environments.list")).some(connected),
    topics: ["environments"],
    ownFooter: true,
    Step: WhereStep,
  },
  profile: {
    title: "Your default Profile",
    summary: "Copy a team Profile, bring your ~/.pi/agent or use Pi's defaults",
    heading: "Make Pi yours",
    description:
      "This sets up your default Profile: the instructions, skills and tools all your personal Sessions get, on top of the server's default. Team Sessions use team Profiles instead.",
    solo: {
      summary: "Bring your ~/.pi/agent, or start from a repository",
      description:
        "The instructions, skills and tools every Session of yours gets.",
    },
    optional: true,
    // Pi's defaults is an answer too, kept as the step's reminder put away.
    done: async () => {
      const [profiles, setup, defaults] = await Promise.all([
        request("profiles.list"),
        request("me.setup"),
        request("me.profileDefaults.files"),
      ]);

      return (
        setup.dismissed.includes("profile") ||
        defaults.length > 0 ||
        profiles.some(
          (profile) =>
            profile.ownerId !== null &&
            (hasContent(profile) || profile.buildsOn !== null),
        )
      );
    },
    topics: ["profiles", "setup"],
    ownFooter: true,
    Step: ProfileStepPage,
  },
};

const serverOrder = [
  "who",
  "plugins",
  "default-profile",
  "where",
  "newcomers",
] as const satisfies readonly ServerSetupStepId[];

const personOrder = [
  "welcome",
  "where",
  "profile",
] as const satisfies readonly PersonSetupStepId[];

interface Added extends WizardStep {
  readonly after: string;
}

// Each plugin adds at most one step to each setup. One without an
// audience is a personal one, as every step was before ADR 0072. A step
// goes after another plugin's only when that one is shown and itself goes
// after a kernel step, and otherwise after the kernel step it names.
function added(
  phase: Phase,
  team: boolean,
  parts: readonly WebPart[],
): readonly Added[] {
  const order: readonly string[] =
    phase === "server" ? serverOrder : personOrder;

  const kernelAnchor = (id: string | undefined): string =>
    (id !== undefined && order.includes(id)
      ? id
      : order[phase === "server" ? 1 : 0]) ?? "";

  const shown = parts.flatMap(({ plugin, setup = [] }) => {
    const ofPhase = (step: SetupStep): boolean =>
      (step.audience === "server") === (phase === "server");

    const step = setup.find(ofPhase);

    // On a server just for its person, a plugin's personal step sets up
    // what its server step would have.
    if (
      step === undefined ||
      !showsFor(team)(step) ||
      (!team && phase === "server" && setup.some((each) => !ofPhase(each)))
    ) {
      return [];
    }

    return [{ id: plugin.id, phase, step }];
  });

  const followed = new Set(
    shown.flatMap(({ id, step }) =>
      typeof step.after === "object" ? [] : [id],
    ),
  );

  const anchorOf = ({ after }: SetupStep): string => {
    if (typeof after !== "object") {
      return kernelAnchor(after);
    }

    return followed.has(after.plugin)
      ? pluginAnchor(after.plugin)
      : kernelAnchor(after.or);
  };

  return shown.map((each) => ({ ...each, after: anchorOf(each.step) }));
}

// Kept apart from kernel step ids, so a plugin named like one can't loop.
const pluginAnchor = (id: string): string => `plugin:${id}`;

function ordered(
  phase: Phase,
  order: readonly string[],
  kernel: Readonly<Record<string, StepAbout>>,
  team: boolean,
  parts: readonly WebPart[],
): readonly WizardStep[] {
  const plugins = added(phase, team, parts);

  const following = (anchor: string): readonly WizardStep[] =>
    plugins
      .filter(({ after }) => after === anchor)
      .flatMap((each) => [each, ...following(pluginAnchor(each.id))]);

  return order.flatMap((anchor) => {
    const own = kernel[anchor];

    return [
      ...(own === undefined || !showsFor(team)(own)
        ? []
        : [{ id: anchor, phase, step: team ? own : { ...own, ...own.solo } }]),
      ...following(anchor),
    ];
  });
}

// What an admin sets for the whole server (ADR 0072).
export function serverSteps(
  team: boolean,
  parts = enabledPlugins(),
): readonly WizardStep[] {
  return ordered("server", serverOrder, serverKernel, team, parts);
}

// The steps each person does, admins too, between Welcome and Ready.
export function personSteps(
  team = true,
  parts = enabledPlugins(),
): readonly WizardStep[] {
  return ordered("person", personOrder, personKernel, team, parts);
}

// The steps people may skip, which admins can make new people do.
export function skippableSteps(): readonly {
  readonly id: string;
  readonly title: string;
}[] {
  return personSteps().flatMap(({ id, step }) =>
    step.optional === true ? [{ id, title: step.title }] : [],
  );
}
