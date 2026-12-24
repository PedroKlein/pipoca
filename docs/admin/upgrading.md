---
title: Upgrading
description: Move a server to a new version, and what to do coming from before the rebuild.
sidebar:
  order: 8
---

At start the server brings the database up to date in place, so data survives an upgrade ([ADR 0070](../adr/0070-schema-migrations.md)). It refuses a database a newer Pipoca made, such as after going back to an older image: run the newer version again, or restore a backup taken before the upgrade. A plugin whose tables can't be upgraded shows as failed on the Plugins page, with its data kept until an admin resets it.

Pipoca is young, and versions can still break things. Read the [release notes](https://github.com/PedroKlein/pipoca/releases) before you upgrade, and back up the database, its key and the config folder first.

## Hear of a new release

The server asks GitHub for new releases once a day. Admins see a newer one in Settings, **Updates**, with its release notes and how to update a server that was installed like theirs, and can ask the assistant about it ([ADR 0092](../adr/0092-server-updates.md)). The request says nothing about your server. To turn it off, set `checkForUpdates` to `false` under `server` in the [config file](settings-and-config.md#the-config-file).

A patch release, such as 0.1.8 after 0.1.7, never asks you to do anything besides update. One that does raises the minor version, and its notes say what to do.

## How

- **A service** that `pipoca service install up` set up, on a VM or your computer: Settings, **Updates**, **Update**. See [below](#the-update-button).
- **Homebrew**: `brew upgrade pipoca`, then start `pipoca up` again, or restart the service.
- **The desktop app** offers each new release itself. See [The desktop app](../run/desktop-and-phone.md#updates-and-logs).
- **A VM without the button**, one older than 0.2.0: run the install script, then restart the service. See [On a VM](../run/vm.md#update-it).
- **Kubernetes**: `helm upgrade` with a new `image.tag`. For the Kyma chart, run `helm dependency build deploy/helm/pipoca-kyma` first, or Helm uses the copy of the base chart it packed last time. The server replaces runner pods that run an older binary by itself ([Runner pods](environments.md#runner-pods)).

Update `pipoca` on the machines that run agents too. Running Sessions are interrupted by the restart and reload from their transcript; a tool that was running is recorded as interrupted by a restart, and the chat says that Pi was cut off.

## The Update button

It says how many Sessions are running, and asks. Then the server:

1. downloads the release for its system and checks that Pipoca's key signed its checksum
2. copies the database, the config folder and its own binary into `update-backup`, next to the database, which needs room for a second copy of each
3. moves the new binary into place and restarts

If a step fails, nothing has changed and the page says why. The user the service runs as must be able to write to the folder of the binary, as it can when the install script put it there.

To go back, run this on the server's machine:

```sh
pipoca service rollback
```

It puts back the binary, the database and the config folder from before the last update, and starts the server again. **What happened in Pipoca since the update is lost**, so it asks first. If the new `pipoca` doesn't start at all, run the old one: `~/.pipoca/update-backup/pipoca service rollback`.

Installed plugins stay at the version they have, and files Sessions made stay where they are.

## Coming to 0.2.0

- **Install scripts of packages no longer run.** If a Session says a package's script was left out, allow that package by name on its Profile's **Overview**, under **Packages**.
- **Nothing follows a repository any more.** A Profile or Environment template that took changes from one by itself stays as it is, and you can edit it. Its page shows what is newer, for you to take.
- **Packages without a version show as "No version".** They install whatever is newest until you press **Set a version**. New ones get an exact version when you add them.
- **Routine groups move in a setup.** The group archive is gone: export the group under **Import and export** instead ([Sharing setups](../use/sharing-setups.md)).
- **The server reads GitHub's release list once a day.** Turn it off with [`checkForUpdates`](#hear-of-a-new-release).

A server older than 0.2.0 has no Update button, so this one goes by hand as in [How](#how). An older `pipoca` can't open the database once 0.2.0 has: keep a backup of the database, its key and the config folder.

## Upgrading from before the rebuild

The rebuild ([ADR 0068](../adr/0068-clean-rebuild.md)) changed the database, the plugin SDK and the HTTP API with no way back and no migration. A server started on a database that older code made stops with `this database was made by another Pipoca version; move it aside to start fresh`.

1. Stop the server. Move `server.db`, and any `server.db-wal` and `server.db-shm` beside it, into another folder. In Kubernetes the database is `/data/server.db` on the data volume: move it with `kubectl exec deploy/pipoca -- …` before the `helm upgrade`, since the new server won't start while it is there.
2. Keep `server.db.key`, or `PIPOCA_SECRET_KEY` and the chart's Secret, and the config folder. Secrets sealed in `pipoca.json` need the same key. One the server can't open is reported with its field; save it again in Settings.
3. Start the new server and open the setup link it logs to create the first user again. `pipoca up` signs you in as before.
4. Update the callback URLs registered outside Pipoca, below.

What starts over: people and their sign-ins, Sessions and transcripts, Environments with their keys, secrets and runners, logins, access tokens, Projects, git host connections and every plugin's data. Make each Environment again and start its agents with the new key. Plugin settings saved before the rebuild were in the database: set them again, including each template's Kubernetes runner pods. Installed plugins start turned off, since `plugins/enabled.json` is no longer read, and should be ported to the plugin SDK v2 ([ADR 0069](../adr/0069-plugin-sdk-v2.md)).

What stays: `pipoca.json` and the config folder, with Profiles, the Server base, templates and routines. A key that no longer fits is logged and takes its default; an OIDC provider's `clientSecretEnv` is now `"clientSecret": { "env": "NAME" }`. People get new ids, so Profiles, My defaults and routines that belonged to someone point at their old id. To give them back, set `owner` in each Profile's `profile.json` to the person's new id (`GET /api/people` lists them), and rename `people/<old id>/` and `routines/<old id>/` in the config folder.

Plugin routes moved from `/api/plugins/<id>/` to `/api/ext/<id>/`, and nothing answers the old paths. Change each registration, on every host people use, including a port-forward URL:

| Where                                                      | Old                                        | New                                    |
| ---------------------------------------------------------- | ------------------------------------------ | -------------------------------------- |
| OIDC provider, such as IAS: the application's redirect URI | `<url>/api/plugins/oidc/callback`          | `<url>/api/ext/oidc/callback`          |
| GitHub or GitHub Enterprise OAuth app: callback URL        | `<url>/api/plugins/git-hosts/callback`     | `<url>/api/ext/git-hosts/callback`     |
| GitHub App made from the manifest: webhook URL             | `<url>/api/plugins/git-hosts/hooks/<hook>` | `<url>/api/ext/git-hosts/hooks/<hook>` |
| Routine webhooks called from outside                       | `<url>/api/plugins/routines/hooks/<id>`    | `<url>/api/ext/routines/hooks/<id>`    |
| MCP server OAuth client registered with Pipoca's callback  | `<url>/api/plugins/logins/callback`        | `<url>/api/ext/logins/callback`        |

A routine's webhook also gets a new id and secret, since hooks live in the database: copy both from the routine's page. The `oidc` plugin now builds its redirect URI from the server's `--url` (the chart's public host), not from the host the browser used, so a port-forward signs in only when its URL is the server's. The Kyma chart's APIRule already lets `/api/ext` through, so the gateway needs no change.
