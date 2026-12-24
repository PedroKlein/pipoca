import {
  errorText,
  type Profile,
  type RepositorySource,
} from "@pipoca/protocol";
import { Button, Notice } from "@pipoca/ui";
import type { ReactElement } from "react";
import { request } from "../../data/client";
import { useLoad, useMe, useQuery } from "../../data/hooks";
import { navigate, scopedHref } from "../../router";
import { dayOf, Newer, statusOf } from "../came-from";
import { repositoryName } from "./plugins";

type Imported = Profile & { readonly source: RepositorySource };

// The newer versions of the Profiles someone imported, by the repository they
// came from (ADR 0091).
export function Updates({
  team,
}: {
  readonly team: boolean;
}): ReactElement | null {
  const { admin } = useMe();

  const profiles = useQuery(
    "profiles.list",
    team ? { query: { scope: "team" } } : undefined,
  ).data;

  const imported = (profiles ?? []).filter(
    (each): each is Imported =>
      each.source !== null &&
      (team || each.ownerId !== "team") &&
      (admin || (!team && each.ownerId !== null)),
  );

  const urls = new Set(imported.map(({ source }) => source.url));

  return (
    <>
      {[...urls].map((url) => (
        <FromRepository
          key={url}
          url={url}
          profiles={imported.filter(({ source }) => source.url === url)}
          team={team}
        />
      ))}
    </>
  );
}

function FromRepository({
  url,
  profiles,
  team,
}: {
  readonly url: string;
  readonly profiles: readonly Imported[];
  readonly team: boolean;
}): ReactElement {
  const at = profiles.map(({ id, source }) => `${id} ${source.commit}`);

  const newer = useLoad(
    `newer from ${url} ${at.join(" ")}`,
    async () =>
      Promise.all(
        profiles.map(async (profile) => ({
          profile,
          ...(await request("profiles.newer", {
            params: { id: profile.id },
          }).then(
            (found) => ({ found, error: undefined }),
            (reason: unknown) => ({
              found: undefined,
              error: errorText(reason),
            }),
          )),
        })),
      ),
    { topics: ["profiles"] },
  );

  const error =
    newer.error ?? newer.data?.find((each) => each.error !== undefined)?.error;

  const days = new Set(
    profiles.map(({ source: { takenAt } }) =>
      takenAt === undefined ? "" : ` on ${dayOf(takenAt)}`,
    ),
  );

  return (
    <section aria-label={`From ${repositoryName(url)}`} className="mt-9">
      <Notice
        action={
          error !== undefined && (
            <Button size="sm" onClick={newer.reload}>
              Try again
            </Button>
          )
        }
      >
        You took {namesOf(profiles)} from {repositoryName(url)}
        {days.size === 1 && days}.{" "}
        {statusOf(
          newer.data?.flatMap(({ found }) => found ?? []),
          error,
        )}
      </Notice>
      {newer.data?.map(
        ({ profile, found }) =>
          found && (
            <Newer
              key={profile.id}
              title={profile.name}
              name={profile.name}
              kind="Profile"
              found={found}
              take={async (version) => {
                const taken = await request("profiles.newer.take", {
                  params: { id: profile.id },
                  body: version,
                });

                if (version.second) {
                  navigate(scopedHref(team, "profiles", taken.id));
                }
              }}
            />
          ),
      )}
    </section>
  );
}

function namesOf(profiles: readonly Profile[]): string {
  return new Intl.ListFormat("en").format(profiles.map(({ name }) => name));
}
