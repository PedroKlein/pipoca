# 0088: Sleeping Sessions

- Status: accepted
- Date: 2026-12-17
- Amends: [ADR 0013](0013-archive-and-workspace-lifecycle.md)

## Context

[ADR 0013](0013-archive-and-workspace-lifecycle.md) decided that an idle Session unloads only when it is archived. So every Session someone left open keeps its Pi process loaded and takes a slot on its runner for as long as it exists.

On Kubernetes this costs a pod per Session. Pods take one Session each by default, and a pod exits only after `idleSeconds` with no Session loaded, so a pod that holds an idle Session never exits. In December 2026 the Kyma server had seven pods running for days, all holding idle Sessions. On a laptop or VM it costs memory: one idle Pi process per Session.

Most of what's needed to give the slot back already exists:

- The server tells a runner to unload an attempt in its reply to the work poll ([ADR 0013](0013-archive-and-workspace-lifecycle.md)).
- A Session reloads from the server's copy of its transcript on any runner ([ADR 0006](0006-provider-protocol.md)), and one whose workspace can be made again moves to another runner once its runner's lease lapses ([ADR 0032](0032-environments-and-runners.md)).
- On pods, the files plugin saves unfinished work in each checkout as a git bundle on the server at the end of every turn and when the Session shuts down, and the next pod puts it back ([ADR 0078](0078-artifacts-and-session-files.md#unfinished-work-on-kubernetes-pods)).

GitHub Codespaces does the same for its dev containers: a codespace stops after 30 minutes without activity by default, keeps its files, and starts again when someone opens it ([idle timeout](https://docs.github.com/en/codespaces/setting-your-user-preferences/setting-your-timeout-period-for-github-codespaces)).

## Decision

### When a Session sleeps

- A Session sleeps once it has been `idle` for the Environment's sleep time and nothing holds it awake.
- When a runner is full and another Session waits for a place on it, the Session idle longest sleeps at once, unless a plugin starts more runners for the Environment or its sleep time is 0.
- Waiting on a person holds it awake: a question, a permission prompt or a plugin waiting for an answer. So does an open terminal, a running preview or work a plugin says goes on between turns, such as background subagents.
- The sleep time is an Environment setting. It defaults to 30 minutes, and 0 turns sleep off for that Environment. A laptop or VM owner who wants their Sessions loaded can keep them that way.
- Sleeping uses the existing unload. The server puts the attempt on the runner's unload list. Pi shuts down as it does for an archive, so session-shutdown hooks run, including the files plugin's last snapshot on pods.
- The Session's status becomes `sleeping`, a new status. A sleeping Session takes no slot on any runner, so a pod left with no Sessions exits after `idleSeconds` and isn't replaced.

### Waking up

- A message, a command, a terminal or a plugin request to a sleeping Session queues it, the same way Restart does. What was sent waits for the new attempt in the Session's outbox, in the database, so a server restart during the wake loses nothing.
- Placement doesn't change. A Session goes back to its runner while that runner is online. A pod's Session moves to a new pod, since its old pod is gone and its workspace can be made again there. A folder or worktree Session waits for the runner that has its folder.
- A Session resumes on the model it last used, even when that model's provider lists its models only from the network.
- The UI shows a sleeping Session as **Asleep**, in grey rather than as a problem, and its message box says the next message wakes it.
- While a Session wakes, the chat says how far it got: waiting for a runner, or loading the Session, and when that takes longer than usual. Messages sent meanwhile show as **Waiting for Pi** in send order, and can be taken back until Pi has them. More can be sent while Pi starts. A wake that fails shows why, with **Retry**.

### Queued Sessions that can't start

- A queued Session says why it waits when no runner can take it, such as "waiting for a runner that reaches github.concur.com" or "waiting for mac-1".
- A runner pool doesn't start new runners for a Session that none of the Environment's runners could take ([#878](https://github.com/PedroKlein/pipoca/pull/878)).

## Consequences

- An idle Session on Kubernetes costs nothing after the sleep time. The first message after that waits for a pod to start and the Session to reload, usually under a minute.
- A sleeping Session's gitignored files on a pod, such as `node_modules` and build output, are gone and get rebuilt. Snapshots over the files plugin's limit are skipped and the Session says so, as before.
- Background processes a tool started without a terminal stop when the Session sleeps. A long-running dev server should run in a terminal, which keeps the Session awake.
- Sessions on laptops and VMs free their memory but keep their folders, so they wake on the same machine.
- SQLite can't widen the sessions table's status check without rebuilding the table, and every Session's rows in other tables hang off it. So the store keeps a sleeping Session as a `stopped` one that isn't archived, which no other Session can be.
- Environments gain `sleep_minutes`, through a migration ([ADR 0070](0070-schema-migrations.md)).
