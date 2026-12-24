import type { Profile } from "@pipoca/protocol";
import {
  Badge,
  buttonClass,
  EmptyState,
  ErrorText,
  Icon,
  initialsOf,
  Menu,
  Page,
  plural,
  Row,
  Rows,
  Section,
  useConfirm,
} from "@pipoca/ui";
import { type ReactElement, useState } from "react";
import { request } from "../../data/client";
import { useAction, useMe, useQuery } from "../../data/hooks";
import { href, navigate, scopedHref } from "../../router";
import { CameFrom } from "../came-from";
import { layerFolder, profileFolder } from "./folder";
import { LayerOverview, ProfileOverviewOf } from "./targets";
import { SettingsSlot } from "../settings-slot";
import { layerHashes, type Layer, useLayers, chipClass } from "./layers";
import { Editor } from "./editor";
import { ProfileTabs } from "./tabs";
import { BuildsOn } from "./builds-on";
import { Import } from "./import";

// A person's Profiles in Settings, or with team the team's in Team setup.
export function ProfilesPage({
  team = false,
  selected,
}: {
  readonly team?: boolean;
  readonly selected: string;
}): ReactElement {
  const { admin } = useMe();

  const profiles =
    useQuery("profiles.list", team ? { query: { scope: "team" } } : undefined)
      .data ?? [];

  const { names, listed, advanced, about } = useLayers();
  const landing = selected === "" && !team;

  const [id = "", tab = "overview"] = (
    landing ? layerHashes.defaults : selected
  ).split("/");

  const profile = profiles.find((each) => each.id === id);
  const root = scopedHref(team, "profiles");

  const editable =
    admin || (profile?.ownerId !== null && profile?.ownerId !== "team");

  const layer = team
    ? undefined
    : (Object.keys(layerHashes) as Layer[]).find(
        (each) => layerHashes[each] === id,
      );

  const chips =
    layer === undefined || listed.includes(layer) ? listed : [...listed, layer];

  // The editor starts again when its files change, so it doesn't keep this.
  const [savedId, setSavedId] = useState<string>();

  const buildOn = useAction(
    async (profileId: string, buildsOn: string | null) =>
      request("profiles.update", {
        params: { id: profileId },
        body: { buildsOn },
      }),
  );

  return (
    <Page
      id="profiles-page"
      title={team ? "Team Profiles" : "Profiles"}
      description={
        team
          ? "The team owns these. Everyone can pick them for team work, and only admins change them. They build on the Server base and never load anyone's My defaults."
          : `How Pi behaves in a Session: what it knows, the skills and tools it has. A Profile is a Pi agent folder, like your ~/.pi/agent. Every Profile sits on ${listed.map((each) => names[each]).join(" and ")}. Edits reach a Session the next time it starts.`
      }
      actions={
        <a
          href={`${root}/new`}
          aria-current={selected === "new" ? "page" : undefined}
          className={buttonClass({ variant: "primary" })}
        >
          <Icon name="plus" />
          {team ? "New team Profile" : "New Profile"}
        </a>
      }
    >
      {(!team || selected !== "") && (
        <nav aria-label="Profiles" className="flex flex-wrap gap-2">
          {!team &&
            chips.map((each) => (
              <a
                key={each}
                href={href("settings", {
                  page: "profiles",
                  rest: layerHashes[each],
                })}
                aria-current={id === layerHashes[each] ? "page" : undefined}
                className={chipClass}
              >
                {each === "base" && !admin && (
                  <Icon name="lock" className="size-3.5" />
                )}
                {names[each]}
              </a>
            ))}
          {profiles.map((each) => (
            <a
              key={each.id}
              href={`${root}/${each.id}`}
              aria-current={each.id === id ? "page" : undefined}
              className={chipClass}
            >
              {each.name}
              {each.isDefault && <Badge state="done">Default</Badge>}
              {each.ownerId === null && <Badge state="offline">Shared</Badge>}
            </a>
          ))}
        </nav>
      )}
      <ErrorText size="caption">{buildOn.error}</ErrorText>
      {profile && (
        <ProfileTabs
          folder={profileFolder(profile.id)}
          base={`${root}/${profile.id}`}
          tab={tab}
          overview={
            <>
              {profile.source && editable && (
                <CameFrom
                  key={profile.id}
                  id={profile.id}
                  name={profile.name}
                  kind="Profile"
                  source={profile.source}
                  load={async () =>
                    request("profiles.newer", { params: { id: profile.id } })
                  }
                  take={async (version) => {
                    const taken = await request("profiles.newer.take", {
                      params: { id: profile.id },
                      body: version,
                    });

                    navigate(`${root}/${taken.id}`);
                  }}
                />
              )}
              <ProfileOverviewOf
                profile={profile}
                profiles={profiles}
                editable={editable}
                buildsOn={
                  <BuildsOn
                    profile={profile}
                    profiles={profiles}
                    value={profile.buildsOn}
                    team={team}
                    onChange={(buildsOn) => {
                      void buildOn.run(profile.id, buildsOn);
                    }}
                  />
                }
              >
                {!team && (
                  <SettingsSlot slot="Profile" profileId={profile.id} />
                )}
              </ProfileOverviewOf>
              <Editor
                key={`${profile.id}:${JSON.stringify(profile.packages)}:${profile.buildsOn ?? ""}`}
                profile={profile}
                profiles={profiles}
                saved={savedId === profile.id}
                onSaved={() => {
                  setSavedId(profile.id);
                }}
              />
            </>
          }
        />
      )}
      {layer && (
        <ProfileTabs
          key={layer}
          folder={layerFolder(layer)}
          base={href("settings", {
            page: "profiles",
            rest: layerHashes[layer],
          })}
          tab={tab}
          overview={<LayerOverview layer={layer} />}
        />
      )}
      {selected === "new" && (
        <Editor key="new" profiles={profiles} team={team} />
      )}
      {landing && <Import />}
      {landing && advanced.length > 0 && (
        <Section title="Advanced">
          <Rows label="Advanced">
            {advanced.map((each) => (
              <Row key={each} title={names[each]} description={about[each]}>
                <a
                  href={href("settings", {
                    page: "profiles",
                    rest: layerHashes[each],
                  })}
                  className={buttonClass({})}
                >
                  Open
                </a>
              </Row>
            ))}
          </Rows>
        </Section>
      )}
      {selected === "" && team && profiles.length > 0 && (
        <TeamProfiles profiles={profiles} root={root} admin={admin} />
      )}
      {selected === "" && team && profiles.length === 0 && (
        <EmptyState>
          No team Profile yet. The first team Session makes a Default one.
        </EmptyState>
      )}
    </Page>
  );
}

// The team's Profiles, the default first, each with what uses it and what an
// admin can do with it.
function TeamProfiles({
  profiles,
  root,
  admin,
}: {
  readonly profiles: readonly Profile[];
  readonly root: string;
  readonly admin: boolean;
}): ReactElement {
  const sessions =
    useQuery("sessions.list", { query: { scope: "team" } }).data ?? [];

  const [ask, asking] = useConfirm();

  const act = useAction(async (go: () => Promise<unknown>) => go());

  const remove = (profile: Profile): void => {
    void ask({
      title: `Delete the Profile "${profile.name}"?`,
      confirm: "Delete",
      danger: true,
    }).then((yes) => {
      if (yes) {
        void act.run(async () =>
          request("profiles.remove", { params: { id: profile.id } }),
        );
      }
    });
  };

  return (
    <>
      <ErrorText size="caption">{act.error}</ErrorText>
      <Rows label="Team Profiles">
        {profiles.map((each) => {
          const used = sessions.filter(
            ({ profileId }) => profileId === each.id,
          ).length;

          return (
            <Row
              key={each.id}
              title={
                <span className="flex items-center gap-2">
                  {each.name}
                  {each.isDefault && <Badge state="done">Team default</Badge>}
                </span>
              }
              initials={initialsOf(each.name)}
              description={
                each.description ||
                `Builds on ${profiles.find(({ id: under }) => under === each.buildsOn)?.name ?? "the Server base"}`
              }
            >
              <span className="ml-auto text-caption text-fg-dim">
                {plural(used, "Session", "Sessions")}
              </span>
              {admin ? (
                <Menu
                  label={`${each.name} actions`}
                  align="end"
                  items={[
                    ...(each.isDefault
                      ? []
                      : [
                          {
                            label: "Make team default",
                            icon: "star" as const,
                            run: () => {
                              void act.run(async () =>
                                request("profiles.update", {
                                  params: { id: each.id },
                                  body: { isDefault: true },
                                }),
                              );
                            },
                          },
                        ]),
                    {
                      label: "Edit",
                      icon: "settings",
                      run: () => {
                        navigate(`${root}/${each.id}`);
                      },
                    },
                    {
                      label: "Duplicate",
                      icon: "git-fork",
                      run: () => {
                        void act.run(async () =>
                          request("profiles.create", {
                            body: { from: each.id },
                          }),
                        );
                      },
                    },
                    ...(each.isDefault
                      ? []
                      : [
                          {
                            label: "Delete",
                            icon: "trash" as const,
                            danger: true,
                            run: () => {
                              remove(each);
                            },
                          },
                        ]),
                  ]}
                />
              ) : (
                <a href={`${root}/${each.id}`} className={buttonClass({})}>
                  Open
                </a>
              )}
            </Row>
          );
        })}
      </Rows>
      {asking}
    </>
  );
}
