# 0092: Updating a server from Pipoca

- Status: accepted
- Date: 2026-12-24

## Context

The desktop app offers each new release and installs it ([ADR 0055](0055-desktop-app.md)). A server says nothing. An admin has to follow the releases on GitHub, and a server on a VM is updated by running the install script over ssh ([On a VM](../run/vm.md#update-it)). New Pi versions come only with Pipoca releases, so a server nobody updates falls behind on both.

An update isn't harmless. It restarts the server, which cuts off running Sessions, and it may migrate the database, which an older Pipoca then refuses to open ([ADR 0070](0070-schema-migrations.md)).

## Decision

### Every server says when there is a new release

The server asks GitHub for the newest release once a day, and admins see its version and release notes in Settings. `server.checkForUpdates: false` turns that off, for servers that shouldn't reach GitHub. The request carries nothing about the install.

### Pipoca updates itself only where it owns its binary

| How it runs                                                      | What an admin gets         |
| ---------------------------------------------------------------- | -------------------------- |
| The desktop app                                                  | Its own update, as today   |
| A service `pipoca service install` set up, on a VM or a computer | An **Update** button       |
| Homebrew, as a service too                                       | The `brew upgrade` command |
| Kubernetes or another container                                  | The version to deploy      |
| `pipoca up` by hand                                              | The install command        |

Homebrew and Helm each keep track of what they installed, and a server that replaced itself would leave them wrong. In a cluster it would also need permission to change its own deployment.

### What the button does

1. It shows the release notes and how many Sessions are running, and asks.
2. It downloads the binary and checks its signature.
3. It backs up the database, the config folder and the old binary in `update-backup`, next to the database. The backup before it goes away.
4. It moves the new binary into place and restarts, as **Restart now** does.

A step that fails before the restart changes nothing.

The assistant can say that a release is out and what it changes, and open this page. A person presses the button.

Going back is a command on the machine, `pipoca service rollback`, which puts back the old binary and the backup. What happened since the update is lost, and the command says so. It isn't automatic: a binary that doesn't start can't undo its own update, and a second program to watch it is more to go wrong.

### Breaking changes

A patch release, such as 0.1.8 after 0.1.7, never needs an admin to do anything besides update. A release that does raises the minor version, and its notes say what to do. The page shows those notes, and the button asks the admin to confirm they did what the notes ask.

### Signed releases

The release lists checksums in `SHA256SUMS`, next to the files they cover, so whoever could change one could change both. The release workflow signs that file with the key that signs the desktop app's updates, which is kept in the `release` environment and needs an approval. Pipoca's binary carries the public half. The signature names the version, so an older release can't pass for a new one. The button refuses a release that isn't signed.

### Order

1. Say when there is a new release.
2. Sign releases.
3. The button and the rollback command.

## Left out

- **Updates with nobody asking.** They would cut off Sessions, and people decide what runs on their server.
- **Updating other machines.** Runner pods get the server's binary already. Other machines that run agents are updated as today.

## Consequences

- The button works only from the first signed release on.
- Losing the signing key means one update by hand for every server and desktop app.
- The rule for patch releases binds every release from now on.
- A backup needs room for a second copy of the database.
