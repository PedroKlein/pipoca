import type { Profile } from "@pipoca/protocol";
import { buttonClass, Card, ErrorText, FileButton, Section } from "@pipoca/ui";
import type { ReactElement } from "react";
import { request } from "../../data/client";
import { useAction } from "../../data/hooks";
import { href, navigate } from "../../router";
import { whatComes } from "../../setup/profile-import";
import { profileFolder, upload } from "./folder";

export function Import(): ReactElement {
  const action = useAction(async (work: () => Promise<Profile>) => {
    const profile = await work();

    navigate(href("settings", { page: "profiles", rest: profile.id }));
  });

  const imported = (work: () => Promise<Profile>): void => {
    void action.run(work);
  };

  const error = action.error;

  const fromFile = async (file: File): Promise<Profile> => {
    if (file.name.endsWith(".json")) {
      return request("profiles.create", {
        body: JSON.parse(await file.text()),
      });
    }

    const name = file.name.replace(/\.(tar\.gz|tgz)$/, "");

    return request("profiles.archives.create", {
      query: { name },
      headers: { "content-type": "application/gzip" },
      body: file,
    });
  };

  const fromFolder = async (picked: readonly File[]): Promise<Profile> => {
    const name = picked[0]?.webkitRelativePath.split("/")[0] ?? "Imported";
    const profile = await request("profiles.create", { body: { name } });

    await upload(profileFolder(profile.id), picked, { picked: true });

    return profile;
  };

  return (
    <Section title="Import a Profile">
      <Card padding="none" className="flex flex-col gap-4 p-5">
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-label font-medium text-fg">
              From a folder
            </span>
            <span className="text-caption text-fg-dim">
              Such as your ~/.pi/agent. {whatComes}
            </span>
          </div>
          <FileButton
            multiple
            {...{ webkitdirectory: "" }}
            onFiles={(picked) => {
              imported(async () => fromFolder(picked));
            }}
          >
            Choose a folder
          </FileButton>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-label font-medium text-fg">
            From an exported .tar.gz
          </span>
          <FileButton
            accept=".gz,.tgz,.json,application/gzip,application/json"
            onFiles={([file]) => {
              if (file) {
                imported(async () => fromFile(file));
              }
            }}
          >
            Choose a file
          </FileButton>
        </div>
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-label font-medium text-fg">
              From a repository, or a whole setup
            </span>
            <span className="text-caption text-fg-dim">
              See every file in it first, then pick what to take.
            </span>
          </div>
          <a
            href={href("settings", { page: "import" })}
            className={buttonClass()}
          >
            Look inside one
          </a>
        </div>
        <ErrorText size="caption">{error}</ErrorText>
      </Card>
    </Section>
  );
}
