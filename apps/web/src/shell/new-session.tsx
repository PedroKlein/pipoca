import {
  availability,
  type ApiInput,
  type Environment,
  modelRefOf,
  profileModel,
  privateHostOf,
  recentPlaces,
  thinkingLevels,
} from "@pipoca/protocol";
import {
  Button,
  Checkbox,
  cn,
  Dialog,
  ErrorText,
  Icon,
  sendsOnEnter,
  Picker,
  Segmented,
} from "@pipoca/ui";
import {
  type Attachment,
  AttachedCard,
  ModelField,
  pickerModels,
  RepositoryField,
} from "@pipoca/plugins/web";
import {
  type ReactElement,
  type ReactNode,
  type SubmitEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { request } from "../data/client";
import { useAction, useMe, useQuery } from "../data/hooks";
import { layerHashes } from "../settings/profiles/layers";
import { branchesOf } from "../plugins";
import { href, navigate, scopedHref } from "../router";
import { useDone, type WizardStep } from "../setup/step";
import { StepDialog } from "../setup/step-dialog";
import { personSteps } from "../setup/steps";
import { useGit } from "./git-missing";
import { accessLabels } from "../session/team-access";
import {
  type Choices,
  remembered,
  remember,
  isRepository,
  lastSegment,
  workspaceRequest,
} from "./workspace";

type Steer = "team" | "view";

// The branches of the one repository picked, which Start from offers.
function useBranches(
  where: readonly string[],
  team: boolean,
): readonly string[] {
  const [only] = where;

  const url =
    where.length === 1 && only !== undefined && isRepository(only) ? only : "";

  const [listed, setListed] = useState<{
    url: string;
    branches: readonly string[];
  }>();

  useEffect(() => {
    if (url === "") {
      return;
    }

    let current = true;

    void branchesOf(url, team).then((branches) => {
      if (current) {
        setListed({ url, branches });
      }
    });

    return () => {
      current = false;
    };
  }, [url, team]);

  return listed?.url === url ? listed.branches : [];
}

const steerLabels = {
  team: "Team can steer",
  view: accessLabels.view,
} as const satisfies Record<Steer, string>;

export function NewSessionDialog({
  open,
  team = false,
  text = "",
  attachments = [],
  onClose,
}: {
  readonly open: boolean;
  // Starts on team work, on the team's Environments and Profiles
  // (ADR 0064).
  readonly team?: boolean;
  // What the message box starts with, and what goes with it.
  readonly text?: string;
  readonly attachments?: readonly Attachment[];
  readonly onClose: () => void;
}): ReactElement {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      labelledBy="new-session-title"
      size="lg"
      sheet
      initialFocus="textarea"
    >
      <Starter team={team} first={{ text, attachments }} onClose={onClose} />
    </Dialog>
  );
}

// On a server with a team, whose work it is switches between the person's
// own and the team's, which the team owns (ADR 0064).
function Starter({
  team,
  first,
  onClose,
}: {
  readonly team: boolean;
  readonly first: First;
  readonly onClose: () => void;
}): ReactElement {
  const [forTeam, setForTeam] = useState(team);
  const hasTeam = useMe().team;

  const header = (
    <header className="flex flex-col gap-2 pt-3 pr-3 pb-1 pl-5">
      <div className="flex items-center gap-2">
        <h2
          id="new-session-title"
          className="flex-1 text-ui font-semibold text-fg-strong"
        >
          {forTeam ? "Start team work" : "New session"}
        </h2>
        <Button variant="ghost" iconOnly aria-label="Close" onClick={onClose}>
          <Icon name="x" />
        </Button>
      </div>
      {hasTeam && (
        <Segmented
          label="Whose work"
          value={forTeam ? "team" : "mine"}
          options={[
            { value: "mine", label: "Just me" },
            { value: "team", label: "The team" },
          ]}
          onChange={(whose) => {
            setForTeam(whose === "team");
          }}
        />
      )}
    </header>
  );

  return forTeam ? (
    <TeamForm first={first} onStarted={onClose}>
      {header}
    </TeamForm>
  ) : (
    <OwnForm first={first} onStarted={onClose}>
      {header}
    </OwnForm>
  );
}

function OwnForm({
  first,
  onStarted,
  children,
}: {
  readonly first: First;
  readonly onStarted: () => void;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <NewSessionForm
      formId="create"
      first={first}
      placeholder="What should Pi do? Leave it empty to start idle."
      onStarted={onStarted}
    >
      {children}
    </NewSessionForm>
  );
}

function TeamForm({
  first,
  onStarted,
  children,
}: {
  readonly first: First;
  readonly onStarted: () => void;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <NewSessionForm
      formId="create"
      team
      first={first}
      placeholder="What should the team's Pi do? Anyone on the team can follow it."
      onStarted={onStarted}
    >
      {children}
    </NewSessionForm>
  );
}

// What the message box starts with, and what goes with it, such as a
// template to start from.
interface First {
  readonly text: string;
  readonly attachments: readonly Attachment[];
  // Instead of the last ones made in this browser.
  readonly choices?: Choices;
  readonly startPoint?: string;
  readonly steer?: Steer;
}

const noFirst: First = { text: "", attachments: [] };

// The composer that starts a Session: what Pi should do, where, and with
// which model and Profile.
export function NewSessionForm({
  formId,
  team = false,
  first = noFirst,
  placeholder,
  boxed = false,
  action = team ? "Start" : "Start session",
  onStarted,
  children,
}: {
  readonly formId?: string;
  readonly team?: boolean;
  readonly first?: First;
  readonly placeholder: string;
  // On a page of its own rather than in a dialog.
  readonly boxed?: boolean;
  readonly action?: string;
  readonly onStarted?: () => void;
  readonly children?: ReactNode;
}): ReactElement {
  const { admin } = useMe();
  const scope = team ? { query: { scope: "team" } as const } : undefined;
  const listed = useQuery("environments.list", scope).data;
  const environments = listed ?? [];
  const privateHosts = useQuery("settings.privateHosts").data?.hosts ?? [];
  const profiles = useQuery("profiles.list", scope).data ?? [];

  const sessions =
    useQuery("sessions.list", {
      query: team ? { scope: "team" } : { archived: false, plugins: true },
    }).data ?? [];

  const messageId = useId();
  const message = useRef<HTMLTextAreaElement>(null);

  const [choices, setChoices] = useState(
    () => first.choices ?? remembered(team),
  );

  const [text, setText] = useState(first.text);

  // A team Session takes none of the person's own.
  const [attached, setAttached] = useState(() =>
    first.attachments.filter((each) => !team || each.personal !== true),
  );

  const left = team
    ? first.attachments.filter((each) => each.personal === true)
    : [];

  const [startPoint, setStartPoint] = useState(first.startPoint ?? "");
  const branches = useBranches(choices.where, team);
  const [invalid, setInvalid] = useState<string>();
  const [connecting, setConnecting] = useState<WizardStep>();
  const connected = useDone(connecting) === true;
  const [steer, setSteer] = useState<Steer>(first.steer ?? "team");

  const start = useAction(
    async (body: ApiInput<"sessions.create">["body"], access: Steer) => {
      const started = await request("sessions.create", { body });

      if (access === "view") {
        await request("sessions.update", {
          params: { id: started.id },
          body: { access: { kind: "view" } },
        });
      }

      setText("");
      setAttached([]);
      setStartPoint("");
      onStarted?.();
      navigate(href("session", { id: started.id }));
    },
  );

  const submitting = start.pending;

  const error =
    invalid ??
    (start.error === undefined
      ? undefined
      : `Couldn't start the session. ${start.error}`);

  const setError = (reason: string): void => {
    start.clear();
    setInvalid(reason);
  };

  const choose = (change: Partial<Choices>): void => {
    setChoices((current) => ({ ...current, ...change }));
  };

  // A repository on a private host narrows Environments to those that
  // reach it (ADR 0080).
  const privateHost = choices.where
    .filter(isRepository)
    .map((repository) => privateHostOf(repository, privateHosts))
    .find((host) => host !== undefined);

  const reaches = (environment: Environment): boolean =>
    privateHost === undefined ||
    environment.reaches.some(
      (each) => each.reached && each.host === privateHost,
    );

  const chosen =
    environments.find(({ id }) => id === choices.environment) ??
    environments.find(reaches) ??
    environments[0];

  const profile =
    profiles.find(({ id }) => id === choices.profile) ??
    profiles.find(({ isDefault }) => isDefault) ??
    (team ? profiles[0] : undefined);

  const base = useQuery("settings.baseProfile").data;
  const myDefaults = useQuery("me.profileDefaults").data;

  const profileDefault = profileModel(
    profile,
    profiles,
    [team ? undefined : myDefaults, base].filter(
      (layer) => layer !== undefined,
    ),
  );

  const recent = recentPlaces(sessions, chosen?.id);

  const models = pickerModels(chosen?.models ?? [], {
    hidden: chosen?.hiddenModels ?? [],
    unavailable: chosen?.unavailableModels ?? [],
  });

  // Runners that haven't been heard from may have models of their own.
  const steps = team ? [] : personSteps();

  const modelStep = steps.find(({ step }) => step.connectsModel === true);

  const noModel =
    useDone(modelStep) === false && (chosen?.runners.length ?? 0) > 0;

  const machineStep = steps.find(({ id }) => id === "where");

  // What Pi can't start without, asked for in place of the model.
  const [needs] = [
    { what: "a machine", step: machineStep, missing: listed?.length === 0 },
    { what: "a model", step: modelStep, missing: noModel },
  ].flatMap(({ what, step, missing }) =>
    missing && step ? [{ what, step }] : [],
  );

  // Pods share no folders, so only repositories are offered there.
  const withFolders =
    chosen?.runnersFrom?.sharesFolders === false ? undefined : chosen;

  const sharing =
    withFolders !== undefined &&
    choices.share &&
    choices.where.length === 1 &&
    !choices.where.some(isRepository);

  const git = useGit();
  // Nothing makes a team Environment, so an admin has to add the first one.
  const teamHasNoPlace = team && listed?.length === 0;

  // A package or a secret can bring a model no runner has listed yet.
  const teamHasNoModel =
    team &&
    chosen !== undefined &&
    chosen.runners.length > 0 &&
    chosen.models.length === 0 &&
    chosen.secrets.length === 0 &&
    [base, profile].every((layer) => (layer?.packages.length ?? 0) === 0);

  const needsGit = git.missing && choices.where.length > 0 && !sharing;

  const submit = (event?: SubmitEvent<HTMLFormElement>): void => {
    event?.preventDefault();

    if (submitting || needsGit || teamHasNoPlace || teamHasNoModel) {
      return;
    }

    if (needs) {
      setConnecting(needs.step);

      return;
    }

    if (choices.where.length > 1 && !choices.where.every(isRepository)) {
      setError("Several repositories need their URLs, not folders.");

      return;
    }

    const model = choices.model === "" ? null : modelRefOf(choices.model);

    const said = [text.trim(), ...attached.map((each) => each.text)]
      .filter((each) => each !== "")
      .join("\n\n");

    setInvalid(undefined);
    remember(choices, team);

    void start.run(
      {
        ...(team && { team }),
        ...(chosen && { environment: chosen.id }),
        workspace: workspaceRequest(choices.where, choices.share, startPoint),
        ...(model && { model }),
        ...(profile && { profile: profile.id }),
        ...(choices.thinking !== "" && { thinking: choices.thinking }),
        ...(said !== "" && { firstMessage: said }),
      },
      team ? steer : "team",
    );
  };

  const form = (
    <form
      id={formId}
      onSubmit={submit}
      className={cn(
        "flex flex-col",
        boxed &&
          "rounded-xl border border-line bg-elevated pt-3 shadow-card transition-[border-color,box-shadow] duration-150 focus-within:border-line-focus focus-within:ring-4 focus-within:ring-focus",
      )}
    >
      {children}

      <label htmlFor={messageId} className="sr-only">
        What should Pi do?
      </label>
      <textarea
        ref={message}
        id={messageId}
        rows={4}
        value={text}
        placeholder={placeholder}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onKeyDown={(event) => {
          if (sendsOnEnter(event)) {
            event.preventDefault();
            submit();
          }
        }}
        className="max-h-80 min-h-24 resize-none field-sizing-content bg-transparent px-5 py-2 text-prose text-fg placeholder:text-fg-dim focus:outline-none"
      />

      {left.length > 0 && (
        <p className="px-5 pb-2 text-caption text-fg-dim">
          {`${left.map(({ title }) => title).join(", ")} ${left.length === 1 ? "is" : "are"} yours alone, so ${left.length === 1 ? "it goes" : "they go"} only with your own work, not the team's.`}
        </p>
      )}

      {attached.length > 0 && (
        <ul aria-label="Attached" className="flex flex-wrap gap-2 px-5 pb-2">
          {attached.map((each) => (
            <li key={each.key} className="min-w-0">
              <AttachedCard
                icon={each.icon}
                title={each.title}
                detail={each.detail}
                onRemove={() => {
                  setAttached((now) =>
                    now.filter(({ key }) => key !== each.key),
                  );

                  message.current?.focus();
                }}
              />
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-1.5 px-4 pb-3">
        <RepositoryField
          label="Folder or repository"
          selected={choices.where}
          recent={recent}
          team={team}
          repositoriesOnly={withFolders === undefined}
          {...(withFolders && {
            folders: {
              label: `Folders on ${withFolders.name}`,
              paths: withFolders.folders,
            },
            placeholder: "Search, or paste a path or repository URL",
            ...(choices.where.some((where) => !isRepository(where)) && {
              footer: (
                <Checkbox
                  label="Share the folder instead of a worktree of it"
                  checked={choices.share}
                  onChange={(event) => {
                    choose({ share: event.target.checked });
                  }}
                />
              ),
            }),
          })}
          hint={
            <span>
              {team
                ? "Only repositories the team's bots reach."
                : "Only repositories your logins reach."}{" "}
              <a
                className="text-fg underline"
                href={href("settings", { page: "accounts" })}
              >
                Connect another host
              </a>
            </span>
          }
          onChange={(where) => {
            choose({ where });
          }}
        >
          {choices.where.length === 0 ? (
            <span className="text-fg-dim">
              {withFolders === undefined
                ? "Choose a repository"
                : "Choose a folder"}
            </span>
          ) : (
            choices.where.map(lastSegment).join(", ")
          )}
        </RepositoryField>

        {choices.where.length > 0 && !sharing && (
          <Picker
            label="Start from"
            options={[
              { value: "", label: "Current branch" },
              ...branches.map((branch) => ({ value: branch, label: branch })),
            ]}
            selected={[startPoint]}
            placeholder="Branch, tag or commit"
            create={(query) => ({ value: query, label: query })}
            onChange={([value]) => {
              setStartPoint(value ?? "");
            }}
          >
            <span className="text-fg-dim">from </span>
            {startPoint === "" ? "current branch" : startPoint}
          </Picker>
        )}

        {(environments.length > 1 || privateHost !== undefined) && (
          <Picker
            label="Environment"
            options={environments.map((environment) => ({
              value: environment.id,
              label: environment.name,
              detail: availability(environment).toLowerCase(),
              ...(privateHost !== undefined && {
                group: reaches(environment)
                  ? `Reaches ${privateHost}`
                  : "Can't reach it",
              }),
            }))}
            selected={chosen ? [chosen.id] : []}
            onChange={([environment]) => {
              choose({ environment: environment ?? "", model: "" });
            }}
            {...(privateHost !== undefined && {
              footer: (
                <a
                  className="text-label text-fg underline"
                  href={href("settings", { page: "environments", rest: "" })}
                >
                  Connect a machine that reaches {privateHost}
                </a>
              ),
            })}
          >
            <span className="text-fg-dim">on </span>
            {chosen?.name}
          </Picker>
        )}

        {needs ? (
          <button
            type="button"
            onClick={() => {
              setConnecting(needs.step);
            }}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-fg-strong bg-hover px-3 text-label font-medium text-fg-strong"
          >
            <Icon name="plus" className="size-3" />
            Connect {needs.what}
          </button>
        ) : (
          <ModelField
            label="Model"
            models={models}
            selected={choices.model}
            none="Environment default"
            create
            reasoning={{
              levels: (["", ...thinkingLevels] as const).map((level) => ({
                value: level,
                label: level === "" ? "default" : level,
              })),
              value: choices.thinking,
              onChange: (level) => {
                const thinking = (["", ...thinkingLevels] as const).find(
                  (known) => known === level,
                );

                if (thinking !== undefined) {
                  choose({ thinking });
                }
              },
            }}
            onPick={(model) => {
              choose({ model });
            }}
          >
            {choices.model === ""
              ? (models.find(({ value }) => value === profileDefault)?.name ??
                profileDefault ??
                "Default model")
              : (models.find(({ value }) => value === choices.model)?.name ??
                choices.model)}
            {choices.thinking !== "" && ` · ${choices.thinking}`}
          </ModelField>
        )}

        {(team ? profiles.length > 0 : profiles.length > 1) && (
          <Picker
            label="Profile"
            options={profiles.map(({ id, name, isDefault }) => ({
              value: id,
              label: name,
              ...(team
                ? { group: "Team Profiles, set up by admins" }
                : isDefault && { detail: "default" }),
            }))}
            selected={profile ? [profile.id] : []}
            onChange={([id]) => {
              choose({ profile: id ?? "" });
            }}
          >
            {profile?.name}
          </Picker>
        )}

        {team && (
          <Picker
            label="Who steers"
            options={[
              {
                value: "team",
                label: steerLabels.team,
                detail: "anyone on the team",
              },
              {
                value: "view",
                label: steerLabels.view,
                detail: "only you and admins steer",
              },
            ]}
            selected={[steer]}
            onChange={([kind]) => {
              setSteer(kind === "view" ? "view" : "team");
            }}
          >
            {steerLabels[steer]}
          </Picker>
        )}

        <Button
          variant="primary"
          type="submit"
          disabled={
            submitting ||
            needs !== undefined ||
            needsGit ||
            teamHasNoPlace ||
            teamHasNoModel
          }
          title={needs && `Connect ${needs.what} first`}
          className="ml-auto max-sm:mt-1 max-sm:w-full"
        >
          {action}
        </Button>
      </div>

      {privateHost !== undefined &&
        chosen !== undefined &&
        !reaches(chosen) && (
          <p className="border-t border-line px-5 py-2 text-caption text-fg-dim">
            {`${chosen.name} can't reach ${privateHost}, which is private. `}
            <a
              className="text-accent underline"
              href={href("settings", { page: "environments", rest: "" })}
            >
              Connect a machine that reaches {privateHost}
            </a>
          </p>
        )}
      {teamHasNoPlace && (
        <p className="border-t border-line px-5 py-2 text-caption text-fg-dim">
          The team has no place to run yet.{" "}
          {admin ? (
            <a
              className="text-accent underline"
              href={scopedHref(true, "environments")}
            >
              Add a team Environment
            </a>
          ) : (
            "An admin adds one in Team setup."
          )}
        </p>
      )}
      {teamHasNoModel && (
        <p className="border-t border-line px-5 py-2 text-caption text-fg-dim">
          The team has no model yet.{" "}
          {admin ? (
            <a
              className="text-accent underline"
              href={href("settings", {
                page: "profiles",
                rest: layerHashes.base,
              })}
            >
              Add a shared key
            </a>
          ) : (
            "An admin adds a shared key in Settings."
          )}
        </p>
      )}
      <ErrorText size="caption" className="border-t border-line px-5 py-2">
        {error}
      </ErrorText>
    </form>
  );

  return (
    <div className="flex flex-col gap-2.5">
      {form}
      {boxed && (
        <p className="text-center text-caption text-fg-dim">
          {needs ? (
            `Connect ${needs.what} to start`
          ) : (
            <>
              <span className="pointer-coarse:hidden">Enter starts · </span>
              {worksIn(choices)}
            </>
          )}
        </p>
      )}
      {git.notice}
      {connecting && !connected && (
        <StepDialog
          step={connecting}
          onClose={() => {
            setConnecting(undefined);
            message.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function worksIn({ where, share }: Choices): string {
  if (where.length === 0) {
    return "Pi starts in an empty folder";
  }

  if (where.some(isRepository)) {
    return "Pi works in a fresh clone";
  }

  return share
    ? "Pi works in the folder itself"
    : "Pi works in its own copy of the folder, so your checkout stays as it is";
}
