import { defineWeb, useLoaded, useApi, useViewer } from "@pipoca/plugins/web";
import {
  Badge,
  Button,
  ErrorText,
  Icon,
  initialsOf,
  Row,
  Rows,
  Section,
} from "@pipoca/ui";
import { type ReactElement, useState } from "react";
import { type Profile, errorText } from "@pipoca/protocol";
import { logins } from "../plugin";
import type { Account } from "../src/model";
import { ConnectForm, ConnectionCard } from "./connect";
import { useLayerName } from "./layers";
import { ProfileLogins } from "./profile";
import { modelStep, sharedKeysStep } from "./setup";
import { SharedKeysStep } from "./shared-keys";
import { TeamCredentials } from "./team";

export const web = defineWeb(logins, {
  setup: [sharedKeysStep, modelStep],
  pages: [
    {
      path: "credentials",
      label: "Credentials",
      area: "setup",
      group: "runs-on",
      Page: TeamCredentials,
    },
  ],
  slots: {
    "settings.accounts": Accounts,
    "settings.profile": ProfileLogins,
    "settings.base-profile": SharedKeys,
  },
});

// The keys everyone inherits, on the Server base's page, for admins.
function SharedKeys(): ReactElement | null {
  const api = useApi(logins);

  const { value } = useLoaded(
    async () => api.get<Account>("account"),
    "account",
    { changes: ["logins"] },
  );

  if (value?.admin !== true) {
    return null;
  }

  return (
    <Section
      title="Shared keys"
      description="API keys everyone inherits until they sign in themselves"
    >
      <SharedKeysStep />
    </Section>
  );
}

function layerPlace(
  layer: Account["logins"][number]["layer"],
  name: string,
  team: boolean,
): string {
  if (layer === "base" && team) {
    return `from the ${name}, for everyone`;
  }

  return layer === "base" || layer === "defaults"
    ? "in every Profile"
    : `only in ${name}`;
}

const typeLabels = {
  oauth: "Signed in with your account",
  api_key: "API key",
} as const;

function Accounts(): ReactElement | null {
  const api = useApi(logins);

  const { value, reload } = useLoaded(
    async () => api.get<Account>("account"),
    "account",
    { changes: ["logins"] },
  );

  const { value: profiles = [] } = useLoaded(
    async () => api.get<readonly Profile[]>("/api/profiles"),
    "profiles",
    { topics: ["profiles"] },
  );

  const { team } = useViewer();
  const layerName = useLayerName(profiles);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string>();

  if (value === undefined) {
    return null;
  }

  // The servers of the person's Profiles, and any other they signed in to
  // from a Session.
  const stored = new Set(
    value.mcp
      .filter(({ layer }) => layer === "defaults")
      .map(({ server }) => server),
  );

  const mcpServers = [
    ...new Set([...value.servers.map(({ key }) => key), ...stored]),
  ]
    .sort()
    .map((key) => ({ key, signedIn: stored.has(key) }));

  const send = (call: Promise<unknown>): void => {
    call.then(
      () => {
        setChoosing(false);
        setError(undefined);
        reload();
      },
      (reason: unknown) => {
        setError(errorText(reason));
        reload();
      },
    );
  };

  return (
    <>
      <Section
        title="Providers"
        actions={
          value.connection === undefined &&
          !choosing && (
            <Button
              onClick={() => {
                setChoosing(true);
              }}
            >
              <Icon name="plus" />
              Add provider
            </Button>
          )
        }
      >
        {value.connection !== undefined && (
          <ConnectionCard connection={value.connection} send={send} />
        )}
        {value.connection === undefined && choosing && (
          <ConnectForm
            send={send}
            admin={value.admin}
            onClose={() => {
              setChoosing(false);
            }}
          />
        )}
        <ErrorText size="caption">{error}</ErrorText>
        <Rows label="Your model logins">
          {value.logins.length === 0 && (
            <Row
              title="No model provider yet"
              description="Add one here, or use /login in any Session."
            />
          )}
          {value.logins.map((login) => (
            <Row
              key={`${login.provider} ${login.layer}`}
              initials={initialsOf(login.provider)}
              title={
                <>
                  {login.provider}
                  <Badge state="done">
                    {login.type === "oauth" ? "Signed in" : "Key saved"}
                  </Badge>
                </>
              }
              description={`${typeLabels[login.type]}, ${layerPlace(login.layer, layerName(login.layer), team)}`}
            >
              {(login.layer !== "base" || value.admin) && (
                <Button
                  variant="ghost"
                  aria-label={`Log out of ${login.provider} in ${layerName(login.layer)}`}
                  onClick={() => {
                    void api
                      .delete(
                        `credentials/${encodeURIComponent(login.provider)}?layer=${login.layer}`,
                      )
                      .then(reload, reload);
                  }}
                >
                  Log out
                </Button>
              )}
            </Row>
          ))}
        </Rows>
      </Section>
      <Section
        title="Tools"
        description="MCP servers in your Profiles that sign in"
      >
        <Rows label="Your MCP logins">
          {mcpServers.length === 0 && (
            <Row
              title="No MCP server signs in"
              description="None of your Profiles has an MCP server that needs a login."
            />
          )}
          {mcpServers.map(({ key, signedIn }) => {
            const [name = key, address = ""] = key.split(" ");

            return (
              <Row
                key={key}
                initials={initialsOf(name)}
                title={
                  <>
                    {name}
                    {signedIn && <Badge state="done">Signed in</Badge>}
                  </>
                }
                description={address}
              >
                {signedIn ? (
                  <Button
                    variant="ghost"
                    aria-label={`Log out of ${name}`}
                    onClick={() => {
                      send(api.delete(`mcp/${encodeURIComponent(key)}`));
                    }}
                  >
                    Sign out
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    aria-label={`Sign in to ${name}`}
                    disabled={value.connection?.state === "running"}
                    onClick={() => {
                      send(api.post("connect-mcp", { server: key }));
                    }}
                  >
                    Sign in
                  </Button>
                )}
              </Row>
            );
          })}
        </Rows>
      </Section>
    </>
  );
}
