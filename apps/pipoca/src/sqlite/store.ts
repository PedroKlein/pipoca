import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { type Clock, systemClock } from "@pipoca/protocol";
import type { CredentialStore, EnvironmentStore } from "@pipoca/environments";
import type { PeopleStore } from "@pipoca/people";
import type { ScheduleStore } from "@pipoca/pluginhost";
import type { PluginDb } from "@pipoca/pluginhost";
import type { KeyBox, ProfileFolders, ProfileStore } from "@pipoca/profiles";
import type { SessionStore } from "@pipoca/sessions";
import type { BaseListingStore } from "../base-providers";
import { baseListingStore } from "./base-providers";
import { credentialStore, environmentStore } from "./environments";
import { openDatabase, resetPlugin, type Schema } from "./database";
import { peopleStore } from "./people";
import { pluginStore } from "./plugin-data";
import { scheduleStore } from "./schedules";
import { kernelSchema } from "./schema";
import { fileSecretKey, SecretBox } from "./secret-box";
import { profileStore, sessionStore } from "./sessions";

export interface Store {
  readonly sessions: SessionStore;
  readonly environments: EnvironmentStore;
  readonly profiles: ProfileStore;
  readonly people: PeopleStore;
  readonly credentials: CredentialStore;
  readonly plugin: (name: string) => PluginDb;
  readonly schedules: ScheduleStore;
  // Seals the keys of Profiles, which live in files (ADR 0090).
  readonly profileKeys: KeyBox;
  readonly baseProviders: BaseListingStore;
  // Why a plugin's tables can't be used, if they can't.
  readonly pluginFailure: (name: string) => string | undefined;
  // Drops a plugin's tables and makes them again, or says why it couldn't.
  readonly resetPlugin: (name: string) => string | undefined;
  readonly check: () => void;
  readonly close: () => void;
}

interface DeclaredTables {
  readonly name: string;
  readonly schema?: string;
  readonly migrations?: readonly string[];
}

function schemaOf({ name, schema, migrations = [] }: DeclaredTables): Schema[] {
  return schema === undefined ? [] : [{ owner: name, sql: schema, migrations }];
}

// SQLite gives the files it adds beside a database the database's own mode.
function keepPrivate(path: string): void {
  closeSync(openSync(path, "a", 0o600));

  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    try {
      chmodSync(file, 0o600);
    } catch {
      // It isn't there, or another user owns it and only they can change it.
    }
  }
}

export function openStore(
  path: string,
  secretKey?: Buffer,
  profiles?: ProfileFolders,
  clock: Clock = systemClock,
  plugins: readonly DeclaredTables[] = [],
): Store {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    keepPrivate(path);
  }

  const box = new SecretBox(
    secretKey ??
      (path === ":memory:" ? randomBytes(32) : fileSecretKey(`${path}.key`)),
  );

  const { db, failures } = openDatabase(
    path,
    kernelSchema,
    plugins.flatMap(schemaOf),
    clock.now,
  );

  // A key that doesn't open what is sealed stops the start.
  const sealed = db
    .prepare(
      "select id, secrets_sealed from environments where secrets_sealed is not null limit 1",
    )
    .get() as { id: string; secrets_sealed: string } | undefined;

  if (sealed !== undefined) {
    box.open(sealed.secrets_sealed, sealed.id);
  }

  const selectAnySession = db.prepare("select 1 from sessions limit 1");
  const pluginStores = new Map<string, PluginDb>();

  return {
    sessions: sessionStore(db, clock, profiles),
    environments: environmentStore(db, clock, box),
    profiles: profileStore(db, clock),
    people: peopleStore(db, clock),
    credentials: credentialStore(db, clock),
    plugin: (name) => {
      const failure = failures.get(name);

      if (failure !== undefined) {
        throw new Error(failure);
      }

      const found = pluginStores.get(name) ?? pluginStore(db, name, box);
      pluginStores.set(name, found);

      return found;
    },
    schedules: scheduleStore(db),
    profileKeys: {
      seal: (text, context) => box.seal(text, `profile:${context}`),
      open: (text, context) => box.open(text, `profile:${context}`),
    },
    baseProviders: baseListingStore(db, clock),
    pluginFailure: (name) => failures.get(name),
    resetPlugin: (name) => {
      const [declared] = plugins
        .filter((each) => each.name === name)
        .flatMap(schemaOf);

      const failure =
        declared === undefined
          ? undefined
          : resetPlugin(db, declared, clock.now());

      if (failure === undefined) {
        failures.delete(name);
      } else {
        failures.set(name, failure);
      }

      return failure;
    },
    check: () => {
      selectAnySession.get();
    },
    close: () => {
      db.close();
    },
  };
}
