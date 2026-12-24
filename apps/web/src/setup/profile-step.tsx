import {
  Button,
  ChoiceCard,
  ErrorText,
  FileButton,
  Icon,
  plural,
} from "@pipoca/ui";
import { useLayerNames } from "@pipoca/plugins/web";
import { type ReactElement, useState } from "react";
import { request } from "../data/client";
import { seed, useAction } from "../data/hooks";
import { ImportSetup } from "../settings/setups/import";
import { StepFooter } from "./footer";
import {
  chosenFiles,
  type Existing,
  groups,
  type Picked,
  pickedOf,
  filesToImport,
  savedProviders,
  whatComes,
} from "./profile-import";

type Choice = "team" | "folder" | "git" | "clean";

// Starts the person's own setup from a team Profile, an existing Pi setup
// item by item into their own layer, or a repository (ADR 0063). Pi's defaults is an
// answer too, so the step always has one and no Skip (ADR 0072).
export function ProfileStep({
  found: own,
  team,
}: {
  // The Pi setup found on this machine.
  readonly found?: Picked | undefined;
  // The team Profiles on offer, drawn as chips to pick.
  readonly team?: ReactElement | undefined;
}): ReactElement {
  const [choice, setChoice] = useState<Choice>(
    own === undefined ? "clean" : "folder",
  );

  const into = useLayerNames().defaults;
  const [picked, setPicked] = useState(own);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [done, setDone] = useState<string>();

  const toggle = (id: string): void => {
    const next = new Set(left);

    if (!next.delete(id)) {
      next.add(id);
    }

    setLeft(next);
  };

  const action = useAction(async (work: () => Promise<string>) => {
    setDone(undefined);
    const said = await work();
    setDone(said === "" ? undefined : said);
  });

  const run = (work: () => Promise<string>): void => {
    void action.run(work);
  };

  const kept = picked?.items.filter(({ id }) => !left.has(id)).length ?? 0;

  const option = (
    value: Choice,
    title: string,
    description: string,
    body?: ReactElement,
  ): ReactElement => (
    <ChoiceCard
      as="li"
      name="profile-start"
      checked={choice === value}
      onChange={() => {
        setChoice(value);
      }}
      title={title}
      description={description}
    >
      {body}
    </ChoiceCard>
  );

  return (
    <div className="flex flex-col gap-7">
      <ul
        role="radiogroup"
        aria-label="Starting Profile"
        className="flex flex-col gap-2.5"
      >
        {team !== undefined &&
          option(
            "team",
            "Copy a team Profile",
            "Start from one your team offers. Yours is yours to change; the team Profile stays as it is for team Sessions.",
            team,
          )}
        {option(
          "folder",
          "Bring my Pi setup",
          own === undefined
            ? `Pick your ~/.pi/agent folder. Click anything to leave it out. ${whatComes}`
            : `Found in ~/.pi/agent. Click anything to leave it out. ${whatComes}`,
          <div className="flex flex-col gap-3">
            <FileButton
              className="self-start"
              {...{ webkitdirectory: "" }}
              onFiles={(files) => {
                void pickedOf(chosenFiles(files)).then((next) => {
                  setPicked(next);
                  setLeft(new Set());
                });
              }}
            >
              {picked === undefined ? "Pick the folder" : "Pick another folder"}
            </FileButton>
            {picked !== undefined && (
              <ul
                aria-label="What the folder holds"
                className="flex flex-col rounded-lg border border-line bg-bg"
              >
                {picked.items.length === 0 && (
                  <li className="px-4 py-3 text-label text-fg-dim">
                    This folder holds no instructions, skills, packages, MCP
                    servers or models.
                  </li>
                )}
                {groups.map((group) => {
                  const items = picked.items.filter(
                    (item) => item.group === group,
                  );

                  if (items.length === 0) {
                    return null;
                  }

                  return (
                    <li
                      key={group}
                      className="flex flex-col gap-2 border-t border-line px-4 py-3 first:border-t-0"
                    >
                      <span className="text-ui font-medium text-fg-strong">
                        {group}
                        {items.length > 1 &&
                          ` · ${String(items.filter(({ id }) => !left.has(id)).length)} of ${String(items.length)}`}
                      </span>
                      <span className="flex flex-wrap gap-1.5">
                        {items.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={!left.has(item.id)}
                            onClick={() => {
                              toggle(item.id);
                            }}
                            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-elevated px-2.5 text-label text-fg-dim line-through aria-pressed:text-fg aria-pressed:no-underline"
                          >
                            {!left.has(item.id) && (
                              <Icon name="check" className="size-3.5" />
                            )}
                            {item.label}
                          </button>
                        ))}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {picked !== undefined && (
              <>
                <p className="text-label text-fg-dim">
                  Goes into <span className="font-medium text-fg">{into}</span>,
                  yours alone, under every Profile of yours. Packages, MCP
                  servers and models are added to what's there. An MCP server or
                  model provider with the same name is replaced.
                </p>
                <Button
                  variant="primary"
                  className="self-start"
                  onClick={() => {
                    run(async () => {
                      const existing = {
                        ...(await request("me.profileDefaults")),
                        providers: await providersThere(),
                      };

                      await request("me.profileDefaults.files.upload", {
                        body: {
                          files: await filesToImport(picked, left, existing),
                        },
                      });

                      return `Imported ${plural(kept, "item")} into ${into}.`;
                    });
                  }}
                >
                  Import {plural(kept, "item")} into {into}
                </Button>
              </>
            )}
          </div>,
        )}
        {option(
          "git",
          "Start from a git repository",
          "A repository with a pipoca.json at its root that says where its Pi config is.",
          <div>
            <ImportSetup
              onImported={([first]) => {
                if (first !== undefined) {
                  run(async () => {
                    await request("profiles.update", {
                      params: { id: first.id },
                      body: { isDefault: true },
                    });

                    return `Made ${first.name} your default Profile.`;
                  });
                }
              }}
            />
          </div>,
        )}
        {option(
          "clean",
          "Pi's defaults",
          "Nothing to bring. Add skills and tools later in Settings, Profiles.",
        )}
      </ul>
      {done !== undefined && (
        <p role="status" className="text-label text-done">
          {done}
        </p>
      )}
      <ErrorText>{action.error}</ErrorText>
      <StepFooter
        answer={
          choice === "clean"
            ? async () => {
                seed(
                  "me.setup",
                  await request("me.setup.update", {
                    body: { dismiss: "profile" },
                  }),
                );
              }
            : undefined
        }
      />
      <p className="-mt-4 text-caption text-fg-dim">
        This is only your default. Make more Profiles any time in Settings,
        Profiles: from scratch, a copy of a team Profile, a folder or a
        repository.
      </p>
    </div>
  );
}

async function providersThere(): Promise<Existing["providers"]> {
  const path = "models.json";
  const files = await request("me.profileDefaults.files");

  if (!files.some((file) => file.path === path)) {
    return {};
  }

  const saved = await request("me.profileDefaults.file", { params: { path } });

  return savedProviders(await saved.text());
}
