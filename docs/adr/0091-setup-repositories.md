# 0091: Setups shared and tracked as git repositories

- Status: proposed
- Date: 2026-12-24
- Amends: [ADR 0063](0063-settings-and-first-run-setup.md#repositories-carry-a-manifest)

## Context

A repository can share Profiles and Environment templates by listing them in a `pipoca.json` at its root ([ADR 0063](0063-settings-and-first-run-setup.md#repositories-carry-a-manifest)). People also want to share how they use Pipoca as a whole, and to keep their own setup in git so they can see what changed and go back.

Most of a setup is files already. Profiles, My defaults, routines and plugin switches live in the config folder ([ADR 0039](0039-plugin-config-files.md)), and an installed plugin records the commit it came from. Committing that folder as it is doesn't work, though. It holds sealed keys, folders named after people's ids, and settings that only fit one server.

Reading today's import turned up four limits:

- What a person imports follows its repository. The server checks every 15 minutes and takes whatever is there, including new Pi extensions, which run code in Sessions. That is fine for a team's own repository and risky for a stranger's.
- The server clones for a person without their git login, so a private repository over https can't be imported.
- Profiles and templates each have an import form of their own, with the same steps.
- Keys written in `models.json` are sealed ([ADR 0090](0090-a-profiles-models-json.md)), but a token written in `mcp.json` stays in the file.

Claude Code has a related format: a repository lists plugins in a marketplace file, people add the repository and install what they pick. [Marketplaces from third parties don't update by themselves](https://code.claude.com/docs/en/plugins/install#keep-plugins-updated) unless the person turns that on.

## Decision

A **setup repository** holds a Pipoca setup, or part of one. Importing, sharing and tracking use the same format, and are three tabs of one page.

### The format

The repository's `pipoca.json` keeps `profiles` and `templates` and gains more keys, all optional:

```json
{
  "name": "Review setup",
  "description": "Two Profiles for reviewing and writing docs",
  "defaults": "defaults",
  "profiles": [
    { "name": "Reviewer", "path": "profiles/reviewer" },
    {
      "name": "Team docs",
      "url": "https://github.com/acme/pi-profiles.git",
      "path": "profiles/docs"
    }
  ],
  "routines": [
    {
      "name": "Nightly dependency check",
      "path": "routines/nightly-deps.json",
      "asks": [{ "id": "repository", "label": "Which repository?" }]
    }
  ],
  "aliases": [{ "name": "Fast and careful", "path": "aliases/models.json" }],
  "templates": [{ "name": "Node 22", "path": "templates/node-22.json" }],
  "plugins": [
    {
      "id": "slack-digest",
      "url": "https://github.com/acme/slack-digest.git#v1.2.0"
    }
  ]
}
```

- `defaults` is a folder laid out like a Profile, for My defaults.
- A Profile with a `url` lives in another repository, so a setup can name a Profile it follows without copying it.
- `routines` name a routine's file or a group's folder ([ADR 0075](0075-routines-groups-coordinators-and-agents.md)). A routine names its Profile by the path in this repository.
- `asks` are the blanks a routine leaves for whoever imports it. The file writes `{{ask.repository}}` where the answer goes.
- `aliases` are files in the shape a template's `aliases` have today.
- `plugins` lists the Pipoca plugins the setup uses. A built-in one has only its `id`.

An older server reads the keys it knows and ignores the rest.

The kernel handles Profiles, My defaults, templates and the plugin list. A plugin contributes its own kind of item, with how to list, write and read it, as `routines` and `models` do. The kernel names neither.

### Where you import decides who gets it

There is no "who is this for" question. The page opens in two places, as the Profiles page does, and what is imported belongs to the owner of that place:

- **Settings**: for the person alone. Anyone can use it.
- **Team setup**: for the team. Only admins can use it.

| In the repository                  | In Settings             | In Team setup                                   |
| ---------------------------------- | ----------------------- | ----------------------------------------------- |
| Profiles, with their Pi extensions | Profiles of theirs      | Team Profiles                                   |
| My defaults                        | Their own, item by item | The Server base, with nothing picked at first   |
| Routines                           | Their own, turned off   | Team routines, turned off                       |
| Model aliases                      | Not offered             | Copied into an Environment the admin chooses    |
| Environment templates              | Not offered             | Templates everyone can use                      |
| Pipoca plugins                     | Not offered             | Not by the import. A list to install one by one |

Three rules keep this simple, here and for features like it:

1. **One import has one owner.** A setup that is partly for an admin and partly for the team is imported twice, once in each place.
2. **An import does nothing the person couldn't do by hand in that place.** It has no permissions of its own.
3. **The repository never says who a thing is for.** Whoever imports it decides, by where they do it.

Settings says in one line when a setup also holds things for a server, with a note to copy for an admin. A solo install has one owner and no Team setup, so its Settings offers everything.

The Server base starts with nothing picked because it goes under every Session, people's own ones included. A person who wants a team Profile for their own Sessions copies it, as today.

Left out: importing for named people or groups, and marking an item as required. A server has one team and two roles ([ADR 0064](0064-one-team-per-server.md)), and admins can't lock items on the base ([ADR 0074](0074-profile-layers-you-can-see-and-turn-off.md)).

**A Profile never installs a Pipoca plugin.** It brings Pi packages and extensions, which run in Sessions. A Pipoca plugin runs with the server's own access and is installed for the whole server, so only an admin installs one (decided 2026-12-24). The plugin list tells an admin what the setup uses and links each entry to the usual install, which leaves the plugin turned off, and turning it on asks again ([ADR 0022](0022-plugin-model-v2.md#installing-third-party-plugins)). Everyone else sees that an admin is needed.

### Importing

- The person pastes a URL. The server reads the repository and lists what it holds. Nothing is installed or run.
- A repository on a host the person connected is cloned with their login, so private ones work. The login goes only to that host.
- Every item can be left out, and its files can be read first. Items that bring Pi packages, extensions or MCP servers that run a command are marked as running code in Sessions.
- Nothing the person has is replaced unless they choose it. An item of My defaults with a name they already use starts unpicked.
- The server checks everything picked before it writes anything.
- A routine arrives off. It can be turned on once its `asks` are answered and the plugins it needs are on. A person's own runs as them, and a team routine acts as a technical user, as others do.
- Afterwards the page lists what is left: questions to answer, accounts to sign in to and what waits for an admin.
- This replaces the two import forms Profiles and templates have for repositories. Importing a folder or a `.tar.gz` stays on Profiles.

### Following

- Imported Profiles and templates follow their repository, as today. Everything else is copied once and is its owner's to change.
- **New commits are shown before they are taken** (decided 2026-12-24). The page lists what changed, and Sessions keep the version the person took. This changes ADR 0063, where they arrive by themselves.
- In Team setup an admin takes the changes, for everyone at once.
- Whoever imported a repository can switch it to update by itself, for one they or their team control. Anything already following when this ships keeps updating by itself.

### Sharing

- The person picks what goes in, and Pipoca writes a repository in the format above with a `README.md`. It creates a private repository with their git login, or fills an empty one they made. It never makes one public. The same content downloads as a `.tar.gz`.
- Never included: logins, keys, bots, sign-in settings, people, machines and folders, Sessions and chats, Project memory, artifacts and files.
- What only fits one person is turned into a blank. A repository in a routine becomes one of its `asks`, and an Environment is dropped.
- Before anything leaves the server, Pipoca checks what was picked:
  - A token in `mcp.json` is replaced by a name such as `${LINEAR_TOKEN}`, by the rules `models.json` already has.
  - Text elsewhere that looks like a key blocks the export until it is removed.
  - Absolute paths, email addresses and private hosts are pointed out. The person decides.
- The check can miss a secret, so the page asks the person to read what they share.

### Tracking

- **Settings stays the place to edit, and git is the history.** The other option, a repository in charge with Settings read-only for what it holds, was left out: every small change would need a commit, and most people edit in the app.
- A person connects a private repository. Pipoca commits each change they save, a minute after the last one, as them. It refuses a public repository, and pauses if the repository becomes public.
- A save in Settings never waits for git. A push that fails is tried again, and the page says so.
- The check for secrets runs before every commit. An item that fails it stays out until it is fixed, and the page says which.
- Changes made in the repository come in only when the person pulls them. The page shows them first, as for a followed repository.
- Pipoca remembers the commit each item last matched. An item changed only on one side moves to the other. One changed on both waits until the person picks a version, and the rest carry on. Pipoca never force-pushes.
- Going back to an earlier commit writes that version to Settings and commits it as a new change.
- Tracking, like sharing, covers the place it's opened from. In Settings that is the person's Profiles, My defaults and routines. In Team setup it is the Server base, shared and team Profiles, team routines, templates, aliases, and the plugins with their versions and switches, in a repository of its own. On a solo install one repository holds it all.
- Pulling never installs a plugin or turns one on.

Tracking isn't a backup. Sessions, chats, Project memory and the database stay out.

### Order

1. Import: the format, the page, private repositories, routines, My defaults, aliases and the plugin list, and showing changes first.
2. Share, with the check for secrets.
3. Track.

Each is useful without the next.

## Consequences

- One repository can show a whole way of working, and a person can start from it in a few minutes.
- Someone else's repository can't change what runs in a person's Sessions unseen, unless they asked for that. The cost is a review for each change.
- Pi extensions in a Profile still run code in Sessions as soon as it is used. Marking them and showing their files is all Pipoca does about that.
- An admin who wants a setup for themselves and for the team imports it twice, and takes its changes twice.
- A person's copy of a team Profile doesn't follow the team's later changes, so the team's updates reach team Sessions and not that copy.
- A followed Profile has to keep the files of the version taken while it shows a newer one.
- The server writes to git for the first time: it needs a person's login for pushes, and a git host that can create a repository or say whether one is private. Hosts that can't are left with an empty repository the person made, and tracking there asks them to confirm it is private.
- `asks` add a second kind of placeholder to routine files, next to `{{event.…}}`.
