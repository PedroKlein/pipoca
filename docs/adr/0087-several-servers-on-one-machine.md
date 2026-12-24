# 0087: Several servers on one machine

- Status: accepted
- Date: 2026-12-17
- Amends: [ADR 0053](0053-ways-to-run-pipoca.md)

## Context

A person may run Pipoca for themselves with `pipoca up` and also join the same laptop as a runner of a server elsewhere, or of two: a personal one and a team one. Data folders were already kept apart by server ([ADR 0063](0063-settings-and-first-run-setup.md)): the solo server's runners live in `~/.pipoca/runners`, and a runner of another server in `~/.pipoca/servers/<host>` with its own token. Two things got in the way:

- `pipoca service install` wrote one unit per user. The join command on the Environments page runs `service install agent`, so joining a cloud server quietly stopped the person's own server from starting at login, and the other way round.
- The join command pins the server's version and wrote it over `~/.local/bin/pipoca`, the binary the person's own server may run.

GitHub's self-hosted runners solve the same problem with one folder and one service per runner registration, named for the repository or organization it serves ([configuring the runner as a service](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners/configuring-the-self-hosted-runner-application-as-a-service)).

## Decision

- One runner process per server. A machine that serves three servers runs three `pipoca agent` processes, each with its own data folder, token, version and crash domain. One process speaking to several servers was turned down: it would grow the protocol, and one version mismatch or crash would stop them all.
- `pipoca service` names each unit for what it runs and for which server: `up`, `connect-<ssh host>` and `agent-<server host>`, with the last folder of `--data-dir` added when an agent sets one. Installing a name again replaces only that unit. `service list` shows them, and `service uninstall <name>` removes one. The unit an older `pipoca` installed shows as `pipoca`, and is replaced by the named service that runs the same command.
- On macOS a unit is `dev.pipoca.<name>` and logs to `~/Library/Logs/pipoca-<name>.log`. On Linux it is the systemd user unit `pipoca-<name>.service`.
- `install.sh` with `PIPOCA_VERSION` set keeps a `pipoca` of another version that is already in its bin folder, and puts the pinned one in `~/.pipoca/versions/<version>`. The service it installs runs that binary, so each server's runner keeps the version its server speaks.
- Isolation between servers is the Environment's choice. With process isolation, Sessions of every server run as the person and can read each other's folders, which is fine when one person owns all of them. With container isolation, a Session sees only its workspace, its Profile, the runner's logins folder and the folders the runner shares, so not another server's token or logins. Containers stay optional.

## Consequences

- The join command on the Environments page needs no change: its service is now named for its server.
- Two Environments of the same server on one machine still need `--data-dir` to keep their folders and services apart.
- A runner that shares a folder holding `~/.pipoca`, such as the home folder, gives container Sessions that folder too. The docs say not to.
- Later: the desktop app's server connections could also run Sessions on the Mac, joining with a key as the join command does.
