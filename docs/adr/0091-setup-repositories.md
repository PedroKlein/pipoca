# 0091: Setups shared as git repositories

- Status: proposed
- Date: 2026-12-24
- Amends: [ADR 0063](0063-settings-and-first-run-setup.md#repositories-carry-a-manifest)

## Context

Pipoca is a thin layer that people shape to their needs, so they should be able to show others how they use it, take what others made, and keep their own setup in git.

Part of this exists. A repository can list Profiles and Environment templates in a `pipoca.json` at its root ([ADR 0063](0063-settings-and-first-run-setup.md#repositories-carry-a-manifest)). Whoever imports one follows it: the copy is read-only, and the server takes new commits every 15 minutes without showing them. That is wrong for someone else's repository, since a Profile brings code and instructions that run in Sessions.

An earlier draft of this ADR covered a whole install: server settings, links between repositories with pinned commits, conflict rules and two-way sync with git. It was a lot to build and to understand, and each part was one more way to leak something or run something unseen.

Other projects that people extend keep this small:

- **VS Code** exports [a profile](https://code.visualstudio.com/docs/configure/profiles) to a file or a gist, without settings that only fit one machine. Importing makes a profile of your own. Keeping your own setup in step across machines is [another feature](https://code.visualstudio.com/docs/configure/settings-sync).
- **Home Assistant** shares [blueprints](https://www.home-assistant.io/docs/automation/using_blueprints/), one automation each. People preview one, import it and fill in its blanks. They get a newer version by importing it again, and can take control of an automation, which ends its tie to the blueprint.
- **n8n** shares [a workflow as a file](https://docs.n8n.io/build/manage-workflows/export-and-import) that holds the names of credentials and not their values.
- **Pi** has [packages](https://docs.earendil.com/pi/latest/packages) for code that several people reuse, with versions and dependencies.

They share one small thing that makes sense alone, as a copy, and leave dependencies to a package manager.

The risk is real. A [study of 3,984 published agent skills](https://snyk.io/blog/toxicskills-malicious-ai-agent-skills-clawhub/) found a critical problem in 13% of them and 76 that were malicious, some of which fetched their payload only when used.

## Decision

**People share Profiles and routines as copies, and Pipoca plugins for an admin to install.** There are two actions, import and export.

### What can be shared

A Profile already holds most of how someone uses Pipoca: instructions, skills, prompts, Pi packages, extensions and MCP servers. A routine says when to use one. A Pipoca plugin changes Pipoca itself. `pipoca.json` gains a key for each of the last two:

```json
{
  "profiles": [{ "name": "Reviewer", "path": "profiles/reviewer" }],
  "routines": [
    { "name": "Nightly check", "path": "routines/nightly-check.json" }
  ],
  "plugins": [
    { "path": "plugins/review-board" },
    { "url": "https://github.com/acme/slack-digest.git#v1.2.0" }
  ]
}
```

- My defaults and the Server base are laid out like a Profile, so they are shared as one.
- Environment templates stay as they are today, for admins.
- A plugin can live in the repository, in a folder of its own, as a Pi extension lives in a Profile. One with a repository of its own is named by its URL.
- The `README.md` says the rest in words.
- Server settings, keys, logins, people, machines, Sessions and files are never shared.
- Profiles and routines don't refer to other repositories. Code that several setups reuse belongs in a Pi package, which has versions.

### Import

1. The person pastes a URL. The server reads the repository and runs nothing. It uses their git login for a host they connected, so private repositories work.
2. A review page lists each Profile and routine with all its files, and marks what runs code: packages with their exact versions, extensions, scripts and the commands of MCP servers.
3. What they pick becomes theirs to edit. A name they already use gets a second Profile, and nothing they have is replaced.

A routine arrives turned off, without the repository, Environment and people it named. The usual form asks for those before it can be turned on.

**Where you import decides who gets it.** In Settings it is for the person alone. In Team setup, which only admins open, Profiles and routines become the team's. There is no question about who it is for, and an import does nothing the person couldn't do by hand there.

### Plugins

A Pipoca plugin runs with the server's own access, for everyone on it, so it keeps the install it has today ([ADR 0022](0022-plugin-model-v2.md#installing-third-party-plugins)):

- The review page lists plugins apart from the rest. An admin installs each one with its own button, in Team setup, or in Settings on a solo install. Importing Profiles and routines never installs one, and **a Profile never brings one**.
- An installed plugin is off and none of its code has run. Turning it on asks again, listing what it can use.
- Everyone else sees which plugins the setup uses and that an admin has to install them. A routine that needs one stays off until it's on.
- The one new part is installing from a folder of a repository. Today a plugin's `package.json` has to be at the top of its repository. `.source.json` records the folder next to the URL and commit, and **Update** looks there.

### Updates

**Nothing updates by itself.** Pipoca may say that something newer exists. A person looks at what changes, then takes it, and what they had stays in use until then.

| What                      | Who takes it                                                  | What they see first                                                         | When it applies             |
| ------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------- |
| An imported Profile       | Its owner, or an admin for a team one                         | The files that changed since their copy's commit                            | When a Session next starts  |
| A Pi package              | Whoever can edit the Profile, My defaults or Server base      | The old and new version, the files that changed and any new install scripts | When a Session next starts  |
| An installed plugin       | An admin                                                      | The files that changed, new dependencies and new parts                      | When the server restarts    |
| Pi and the built-in parts | Whoever upgrades the server, since they come with the release | The release notes, which name the Pi version                                | When the server is upgraded |

- **A Pi package** that a Profile inherits is updated where it is listed. A person who can't edit that layer can put their own version in their Profile, and the nearer one wins, as today. Going back is choosing the older version.
- **A plugin's** Update button swaps the files at once today and leaves the plugin on. It now shows the changes first. A plugin written in place has no newer version to fetch.
- **Pi** is a library inside Pipoca's binary, at an exact version ([ADR 0010](0010-session-host-on-bun.md)). Runner pods get the server's binary, and other machines have to be upgraded too, as today. Nobody picks another version for one server or Profile. New Pi versions reach people through Pipoca releases, after its tests pass with them.

An imported Profile or routine remembers its repository, path and commit. **Check for updates** compares it with the repository:

- If the person hasn't edited their copy, they can take the new version.
- If they have, they can replace theirs or add the new version as a second Profile. Pipoca doesn't merge.

This replaces following a repository, for Profiles and templates. What follows one today stays at the commit it has and becomes editable, and `server.repositorySyncMinutes` goes away.

### Export

The person picks what to export, sees every file that would be written, and sends them to a git repository or downloads them. This is how to share a setup and also how to keep one's own in git, in a private repository. Exporting to the same repository again shows what changed and adds a commit.

- A token in `mcp.json` is replaced by a name such as `${LINEAR_TOKEN}`, as `models.json` already does ([ADR 0090](0090-a-profiles-models-json.md)). Other text that looks like a key blocks the export until it is removed.
- A repository Pipoca creates is private. Making it public is done on the git host.
- Pipoca never force-pushes, and leaves files it didn't write alone.
- An admin can export plugins too. One written in place goes out as files, without its settings, `node_modules` or build. One installed from a URL goes out as that URL at its commit, so its author's fixes still reach people.
- A Profile that was imported goes out as files, and its entry in `pipoca.json` names where it came from.

### Packages, in every Profile

These hold for every Profile, imported or not:

- **A package has an exact version.** Adding one without a version writes down the newest at that moment, and a newer one waits for the person to update it. Today such a package installs at whatever is newest on every new pod.
- **Install scripts are off.** A package that needs one is allowed by name.

### Order

1. Exact versions, install scripts off, and no updates that arrive by themselves.
2. Import: one page for Profiles, routines and plugins, with the review, and plugins from a folder of a repository.
3. Export.

## Left out

- **Server settings.** An install that has to be set up the same way twice has its config file, with secrets named as environment variables, and the Helm chart's `lockedConfig` ([Settings and the config file](../admin/settings-and-config.md)). That is for whoever runs the server, and isn't something to take from a stranger.
- **Links between repositories for Profiles.** They need pins, rules for conflicts and a plan for repositories that disappear.
- **Two-way sync.** Git and Settings would both be in charge. Going back to an earlier version means importing that commit.
- **A lock file for everything a package depends on.** An exact version doesn't fix the versions of its own dependencies. Pi's installer keeps to an npm lock file, so this can be added without changing what people see.

## Consequences

- The design is a review page, a copy and an export. Nothing resolves versions or merges.
- A whole install can't be shared in one step. The `README.md` covers what is left, such as server settings.
- A repository can hold everything someone made for Pipoca, plugins included. Reading a plugin's code before turning it on matters most, since nothing sandboxes it.
- Copies go stale. A fix in someone's setup reaches others only when they check, and a team that kept its Profiles in a repository now takes changes by hand.
- A review shows what would run, and doesn't make it safe. Few people read every file, and instructions in a skill can do harm without any code.
- Editing a copy makes later updates harder to take. Building a Profile on top of an untouched copy avoids that.
