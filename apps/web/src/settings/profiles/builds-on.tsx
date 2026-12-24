import type { Profile } from "@pipoca/protocol";
import { Icon, Picker } from "@pipoca/ui";
import { Fragment, type ReactElement } from "react";
import { SourceTag } from "./inherited";
import { chipClass } from "./layers";
import { useLayersBelow } from "./targets";

// What a Profile builds on, from the bottom: the base, the person's own
// layer and, if they pick one, another Profile (ADR 0063).
export function BuildsOn({
  profile,
  profiles,
  value,
  team,
  disabled = false,
  onChange,
}: {
  readonly profile: Profile | undefined;
  readonly profiles: readonly Profile[];
  readonly value: string | null;
  readonly team: boolean;
  readonly disabled?: boolean;
  readonly onChange: (id: string | null) => void;
}): ReactElement {
  const shared = profile?.ownerId === null;
  const layers = useLayersBelow(!team);

  const options = profiles.filter(
    ({ id, ownerId }) => id !== profile?.id && (!shared || ownerId === null),
  );

  const step = <Icon name="chevron-right" className="size-3.5 text-fg-dim" />;

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-label">
      <span className="mr-1 text-fg-dim">Builds on</span>
      {layers.map((layer) => (
        <Fragment key={layer.id}>
          <a href={layer.href} className="rounded-md hover:opacity-80">
            <SourceTag name={layer.name} kind={layer.kind} />
          </a>
          {step}
        </Fragment>
      ))}
      {disabled ? (
        <span className={chipClass}>
          {profiles.find(({ id }) => id === value)?.name ?? "Nothing else"}
        </span>
      ) : (
        <Picker
          label="Builds on"
          options={[
            { value: "", label: "Nothing else" },
            ...options.map(({ id, name }) => ({ value: id, label: name })),
          ]}
          selected={[value ?? ""]}
          onChange={([id]) => {
            onChange(id === undefined || id === "" ? null : id);
          }}
        >
          {profiles.find(({ id }) => id === value)?.name ?? "Nothing else"}
        </Picker>
      )}
      {profile && (
        <>
          {step}
          <SourceTag name={profile.name} kind="own" />
        </>
      )}
    </div>
  );
}
