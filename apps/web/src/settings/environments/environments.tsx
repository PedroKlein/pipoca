import {
  type Environment,
  type EnvironmentTemplate,
  hostPortText,
} from "@pipoca/protocol";
import {
  Avatar,
  Badge,
  Button,
  Chip,
  cn,
  EmptyState,
  ErrorText,
  Icon,
  linkCardClass,
  Notice,
  Page,
  plural,
  Select,
  TextInput,
} from "@pipoca/ui";
import { type ReactElement, type SubmitEvent, useState } from "react";
import { AvailabilityBadge } from "../../shell/availability";
import { request } from "../../data/client";
import { useAction, useQuery } from "../../data/hooks";
import { navigate, scopedHref } from "../../router";
import { Templates } from "./templates";
import { kindIcon, kindName } from "./kinds";
import { Editor } from "./editor";

// A person's Environments in Settings, or with team the team's in Team
// setup.
export function EnvironmentsPage({
  team = false,
  selected,
}: {
  readonly team?: boolean;
  readonly selected: string;
}): ReactElement {
  const environments =
    useQuery(
      "environments.list",
      team ? { query: { scope: "team" } } : undefined,
    ).data ?? [];

  const environment = environments.find(({ id }) => id === selected);
  const root = scopedHref(team, "environments");
  const templates = useQuery("environmentTemplates.list").data ?? [];
  const [adding, setAdding] = useState(false);

  // A key shows once, right after it is made (ADR 0033).
  const [madeKey, setMadeKey] = useState<{
    readonly environmentId: string;
    readonly key: string;
  }>();

  if (environment) {
    return (
      <Page id="environments-page">
        <a
          href={root}
          className="mb-3 inline-flex items-center gap-1 text-label text-fg-dim hover:text-fg"
        >
          <Icon name="chevron-left" className="size-3.5" />
          {team ? "Team Environments" : "Environments"}
        </a>
        <Editor
          key={environment.id}
          environment={environment}
          template={templates.find(({ id }) => id === environment.templateId)}
          madeKey={
            madeKey?.environmentId === environment.id ? madeKey.key : undefined
          }
          onKey={(key) => {
            setMadeKey({ environmentId: environment.id, key });
          }}
        />
      </Page>
    );
  }

  return (
    <Page
      id="environments-page"
      title={team ? "Team Environments" : "Environments"}
      description={
        team
          ? "Where team work runs. Everyone can start team work on these, and only admins change them. Their secrets reach the runner of every team Session."
          : "Where your Sessions run: a machine you connect, a Docker image on one, or runners a plugin starts. Each has the tools and secrets its Sessions need, and it is yours alone."
      }
      actions={
        <Button
          variant="primary"
          onClick={() => {
            setAdding(!adding);
          }}
        >
          <Icon name="plus" />
          New Environment
        </Button>
      }
    >
      {adding && (
        <NewEnvironment
          templates={templates}
          team={team}
          onCreated={(environmentId, key) => {
            setMadeKey({ environmentId, key });
            setAdding(false);
            navigate(scopedHref(team, "environments", environmentId));
          }}
        />
      )}
      <ul
        aria-label={team ? "Team Environments" : "Your Environments"}
        className="mt-6 flex flex-col gap-2.5"
      >
        {environments.length === 0 && (
          <li>
            <EmptyState>
              {team
                ? "No team Environment yet. Team work can't start until there is one."
                : "No Environment yet. Make one to connect a machine."}
            </EmptyState>
          </li>
        )}
        {environments.map((each) => (
          <li key={each.id}>
            <EnvironmentCard
              environment={each}
              template={templates.find(({ id }) => id === each.templateId)}
            />
          </li>
        ))}
      </ul>
      {environments.some(({ reaches }) => reaches.length > 0) && (
        <Notice className="mt-6">
          {team
            ? "The team's calls to a private host go through a team Environment that reaches it. People's own calls never do."
            : "Calls Pipoca makes for you to a private host go through one of your Environments that reaches it while it's online. Nobody else's calls ever use your Environments."}
        </Notice>
      )}
      {!team && <Templates templates={templates} />}
    </Page>
  );
}

function EnvironmentCard({
  environment,
  template,
}: {
  readonly environment: Environment;
  readonly template: EnvironmentTemplate | undefined;
}): ReactElement {
  const plain =
    environment.runnersFrom === null && environment.isolation !== "container";

  const running = environment.runners.reduce(
    (total, { running: count }) => total + count,
    0,
  );

  const summary = summaryOf(
    environment,
    environment.image ?? template?.image ?? "the default image",
  );

  return (
    <a
      href={scopedHref(
        environment.ownerId === "team",
        "environments",
        environment.id,
      )}
      className={cn(linkCardClass, "flex items-center gap-4 p-4")}
    >
      <Avatar name={environment.name} square size="lg">
        <Icon name={kindIcon(environment)} className="size-5" />
      </Avatar>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2 text-prose font-medium text-fg-strong">
          {environment.name}
          {!plain && <Badge>{kindName(environment)}</Badge>}
          {template !== undefined && <Badge>From a template</Badge>}
        </span>
        <span className="truncate text-label text-fg-dim">{summary}</span>
        {environment.reaches.length > 0 && (
          <span
            aria-label="Private hosts"
            className="flex flex-wrap gap-1.5 text-caption"
          >
            {environment.reaches.map(({ host, port, reached }) => (
              <Chip key={`${host}:${String(port)}`}>
                {reached ? "Reaches" : "Doesn't reach"}{" "}
                <span className="font-mono">
                  {hostPortText({ host, port })}
                </span>
              </Chip>
            ))}
          </span>
        )}
      </span>
      <AvailabilityBadge environment={environment} />
      <span className="hidden w-32 text-right text-label text-fg-dim sm:block">
        {running === 0 ? "Idle" : `${plural(running, "Session")} open`}
      </span>
      <Icon name="chevron-right" className="size-4 text-fg-dim" />
    </a>
  );
}

function summaryOf(environment: Environment, image: string): string {
  if (environment.isolation === "container") {
    return `${image} · one container, Sessions share it`;
  }

  if (environment.folders.length > 0) {
    return `Folders ${environment.folders.join(", ")}`;
  }

  return environment.runnersFrom === null
    ? `${plural(environment.runners.length, "machine")} joined`
    : `${image} · a runner starts when a Session needs one`;
}

function NewEnvironment({
  templates,
  team,
  onCreated,
}: {
  readonly templates: readonly EnvironmentTemplate[];
  readonly team: boolean;
  readonly onCreated: (environmentId: string, key: string) => void;
}): ReactElement {
  const create = useAction(async (form: HTMLFormElement) => {
    const fields = new FormData(form);
    const template = fields.get("template");
    const name = fields.get("name");

    const created = await request("environments.create", {
      body: {
        name: typeof name === "string" ? name : "",
        ...(typeof template === "string" && template !== "" && { template }),
        ...(team && { team: true }),
      },
    });

    form.reset();
    onCreated(created.id, created.key);
  });

  const submit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void create.run(event.currentTarget);
  };

  return (
    <form
      onSubmit={submit}
      aria-label="New Environment"
      className="mt-4 flex flex-wrap items-center gap-2"
    >
      <TextInput
        name="name"
        required
        aria-label="New Environment name"
        placeholder="laptops"
        className="w-48 font-mono"
      />
      {templates.length > 0 && (
        <Select name="template" aria-label="Template" defaultValue="">
          <option value="">Machines I join</option>
          {templates.map(({ id, name }) => (
            <option key={id} value={id}>
              From {name}
            </option>
          ))}
        </Select>
      )}
      <Button type="submit">Create</Button>
      <p className="basis-full text-caption text-fg-dim">
        Letters, digits, dots, dashes and underscores, no spaces. Any name works
        once it&apos;s made.
      </p>
      <ErrorText size="caption">{create.error}</ErrorText>
    </form>
  );
}
