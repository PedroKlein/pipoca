# 0091: Setups shared and tracked as git repositories

- Status: proposed
- Date: 2026-12-24
- Amends: [ADR 0063](0063-settings-and-first-run-setup.md#repositories-carry-a-manifest)

## Context

A repository can share Profiles and Environment templates by listing them in a `pipoca.json` at its root ([ADR 0063](0063-settings-and-first-run-setup.md#repositories-carry-a-manifest)). People also want to share how they use Pipoca as a whole, and to keep their own setup in git so they can see what changed and go back.

Most of a setup is files already. Profiles, My defaults, routines and plugin switches live in the config folder ([ADR 0039](0039-plugin-config-files.md)), and an installed plugin records the commit it came from. Committing that folder as it is doesn't work, though. It holds sealed keys, folders named after people's ids, and settings that only fit one server.

Reading today's code turned up six limits:

- What a person imports follows its repository. The server checks every 15 minutes and takes whatever is there, including new Pi extensions, which run code in Sessions. That is fine for a team's own repository and risky for a stranger's.
- The server clones for a person without their git login, so a private repository over https can't be imported.
- Profiles and templates each have an import form of their own, with the same steps.
- A package without an exact version, such as `npm:pi-linear`, is installed at whatever is newest. A machine keeps what it installed, but every new pod installs again, so it can run code nobody has seen with no change to the Profile.
- An exact version doesn't fix the packages it depends on, and npm runs the install scripts of all of them.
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
      "commit": "77c1e0d5b0a94f7e8f0f3c1d2a6b9e4c5d8f7a10",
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
  "server": "server.json",
  "plugins": [
    {
      "id": "slack-digest",
      "url": "https://github.com/acme/slack-digest.git#v1.2.0",
      "commit": "e02b7c4419d35a6f8c1b0d7e9f2a4c6b8d0e1f35"
    }
  ]
}
```

- `defaults` is a folder laid out like a Profile, for My defaults.
- A Profile with a `url` lives in another repository ([References](#references)).
- A Profile's `buildsOn` names another Profile in the same list.
- `routines` name a routine's file or a group's folder ([ADR 0075](0075-routines-groups-coordinators-and-agents.md)). A routine names its Profile by the path in this repository.
- `asks` are the blanks a routine leaves for whoever imports it. The file writes `{{ask.repository}}` where the answer goes.
- `aliases` are files in the shape a template's `aliases` have today.
- `server` is a file with some of the server's own settings, in the shape of its config file ([Server settings](#server-settings)).
- `plugins` lists the Pipoca plugins the setup uses. A built-in one has only its `id`.

An older server reads the keys it knows and ignores the rest.

The kernel handles Profiles, My defaults, templates and the plugin list. A plugin contributes its own kind of item, with how to list, write and read it, as `routines` and `models` do. The kernel names neither.

### References

A setup can use Profiles from other repositories without copying them. Three rules keep that from turning into a tree of dependencies:

1. **Only `pipoca.json` refers to other repositories, and only one level deep.** A Profile's own files never do. When a setup names a Profile in another repository, Pipoca reads that Profile's folder and its name there, and follows nothing else that repository refers to. If that Profile builds on one the setup doesn't list, the page says which is missing, and it can't be picked until the setup lists it.
2. **Every reference has an exact commit.** Pipoca writes it when it shares or tracks. For one written by hand without a commit, the page shows the commit it found, and that is the one taken. A branch or tag only says where to look for newer commits.
3. **Each thing has one identity**, however its address is written: a Profile is its repository and path, a package its npm name or git repository, and a plugin its `id`. The same thing named twice is listed once.

The cost is that an author lists everything a setup needs. In return, `pipoca.json` shows all of it, and there is no dependency solver.

A conflict is shown and the person settles it. Pipoca never picks a version for them:

| Conflict                                          | What happens                                                                                        |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| A Profile they already follow, at another commit  | Shown once, with both commits. Theirs stays unless they take the other, after seeing what changes   |
| Two different Profiles with one name              | Both are kept, and each shows its repository                                                        |
| Two Profiles with different versions of a package | No conflict: each Profile has its own. Where one builds on the other, the nearer one wins, as today |
| An item of My defaults or the base they have      | Theirs stays unless they pick the other                                                             |
| A plugin already installed at another version     | The installed one stays. The list shows both versions, and updating it is the usual step on Plugins |
| An edit in Settings and one in the tracked repo   | They pick one ([Tracking](#tracking))                                                               |

### Server settings

A server's config file mixes ways of working with facts about one company. Each setting is one of three kinds, and whoever declares it says which: the kernel for its own keys, and a plugin for its config in `definePlugin`. **A setting that says nothing is tracked and never shared.**

| Kind    | Shared | Tracked in a private repository | Examples                                                                                                                                  |
| ------- | ------ | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Open    | Yes    | Yes                             | Hub pages, plugin switches, hidden models, model prices, size limits, how long things are kept                                            |
| Private | No     | Yes                             | Team name, budgets, sign-in providers and their groups, git hosts, mailboxes, bots, private hosts, script hosts, what newcomers must do   |
| Secret  | No     | Never                           | Client secrets, bot tokens, passwords, App keys. A blank is left, to fill in on the new server. A name of an environment variable is kept |

- People, roles, invites, logins, access tokens, machines, Sessions and usage live in the database, not in the config, and are in neither.
- A shared setup says what kind of thing it needs instead, such as a git host or a Slack bot, and the page lists that as a step for the admin.
- Only Team setup offers server settings. Each one shows its value now and the new one, and nothing is picked at first. A plugin's switch is only shown, since an admin turns each plugin on.
- A setting that decides who gets in or what the server may reach is never taken from a shared setup, even if someone writes it in the file by hand. From the admin's own tracked repository it goes through the review, marked as changing access.
- A key set by the locked config file stays as it is, and the page says so.

### Nothing installs by itself

**Nothing new runs until someone has seen it and said yes** (decided 2026-12-24). An import, a followed repository's new commits and a pull into a tracked setup all go through one review page:

- It lists what comes from every repository involved, with the commit of each, and the files or what changed in them.
- It lists every package with its exact version and how many others it brings, every install script, every extension, and every command an MCP server runs.
- It points out what it can't fix to a version, such as an MCP server started with `npx` and no version, or a skill's script that downloads something.
- It says so when a repository's history was rewritten and the commit in use is gone from it.

What the person takes is what runs:

- **Packages are locked.** Taking a Profile settles each package to an exact version or commit and writes a lock file that covers everything it depends on, with npm's checksums. Runners install from the lock and stop if something doesn't match. Working out the lock runs none of the packages' code.
- **Install scripts are off.** A package that needs one, to build a native module for example, says so on the review page, and the person allows it for that package.
- **This covers every Profile, My defaults and the Server base**, not only imported ones. Adding a package by hand locks it, and a newer version waits behind its Update button.
- **No repository updates by itself**, and there is no switch for it.

When this ships, whatever already follows a repository stays at the commit it has, and packages without a lock are locked at the version that is newest then. Settings lists those once.

On a team, an admin's yes covers the team, and the Server base covers everyone. People see on each Profile who took it and at which commit.

### Where you import decides who gets it

There is no "who is this for" question (decided 2026-12-24). The page opens in two places, as the Profiles page does, and what is imported belongs to the owner of that place:

- **Settings**: for the person alone. Anyone can use it.
- **Team setup**: for the team. Only admins can use it.

| In the repository                  | In Settings             | In Team setup                                   |
| ---------------------------------- | ----------------------- | ----------------------------------------------- |
| Profiles, with their Pi extensions | Profiles of theirs      | Team Profiles                                   |
| My defaults                        | Their own, item by item | The Server base, with nothing picked at first   |
| Routines                           | Their own, turned off   | Team routines, turned off                       |
| Model aliases                      | Not offered             | Copied into an Environment the admin chooses    |
| Environment templates              | Not offered             | Templates everyone can use                      |
| Server settings                    | Not offered             | One by one, with nothing picked at first        |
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
- A repository on a host the person connected is cloned with their login, so private ones work. The login goes only to that host. A Profile in a repository they can't open is listed as needing access, and the rest can still be imported.
- Every item can be left out, and its files can be read first. Items that bring Pi packages, extensions or MCP servers that run a command are marked as running code in Sessions.
- Nothing the person has is replaced unless they choose it. An item of My defaults with a name they already use starts unpicked.
- The server checks everything picked before it writes anything.
- A routine arrives off. It can be turned on once its `asks` are answered and the plugins it needs are on. A person's own runs as them, and a team routine acts as a technical user, as others do.
- Afterwards the page lists what is left: questions to answer, accounts to sign in to and what waits for an admin.
- This replaces the two import forms Profiles and templates have for repositories. Importing a folder or a `.tar.gz` stays on Profiles.

### Following

- Imported Profiles and templates follow their repository, as today. Everything else is copied once and is its owner's to change.
- A followed Profile is read-only. To add to it, a person builds a Profile of their own on top, which keeps the link, or makes a copy, which ends it.
- A copy remembers the repository, path and commit it came from. That is a note for credit, and nothing updates from it.
- **New commits are shown before they are taken** (decided 2026-12-24). The server still looks every 15 minutes, and only says that there is something new. Sessions keep the version the person took. This changes ADR 0063, where commits arrive by themselves.
- Taking them goes through [the same review](#nothing-installs-by-itself) as an import. In Team setup an admin takes them, for everyone at once.
- A setup and the repositories it refers to change separately. When a setup moves a reference to a newer commit, that is one of its changes. When only the other repository has new commits, whoever follows that Profile sees them as they would for any other.

### Sharing

- The person picks what goes in, and Pipoca writes a repository in the format above with a `README.md`. It creates a private repository with their git login, or fills an empty one they made. It never makes one public. The same content downloads as a `.tar.gz`.
- Never included: logins, keys, bots, sign-in settings, people, machines and folders, Sessions and chats, Project memory, artifacts and files.
- A Profile that follows another repository goes in as a reference with its commit, and everything else as files. A copy is theirs, so it goes in as files too, with the note of where it came from. The page points out a reference to a private repository, since others may not be able to open it.
- References always point at the repository a Profile lives in, never at the setup it was found through. Someone who starts from two setups, adds a Profile on top of one of theirs and shares the result gives out their own files and links to the originals, still one level deep.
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
- Tracking, like sharing, covers the place it's opened from. In Settings that is the person's Profiles, My defaults and routines. In Team setup it is the Server base, shared and team Profiles, team routines, templates, aliases, server settings, and the plugins with their versions, in a repository of its own. On a solo install one repository holds it all.
- What the person owns is committed as files. What follows another repository is committed as a reference with its commit, and a plugin as its source and commit, so the tracked repository says exactly what was in use without copying other people's work. Lock files are committed too. If a repository it refers to disappears, the server still has the files it took, and offers to turn the Profile into the person's own copy.
- A pull goes through the same review, and never installs a plugin or turns one on. So does starting a new server from a tracked setup.

Tracking isn't a backup. Starting a new server from a tracked repository brings back how it was set up, with secrets to fill in and people to invite again. Sessions, chats, Project memory and the rest of the database stay out.

### Order

1. Lock packages, turn install scripts off, and stop followed repositories from updating by themselves. This protects what people already use, so it goes first.
2. Import: the format, references, the page, private repositories, routines, My defaults, aliases, server settings and the plugin list.
3. Share, with the check for secrets.
4. Track.

Each is useful without the next.

## Consequences

- One repository can show a whole way of working, and a person can start from it in a few minutes.
- Someone else's repository can't change what runs in a person's Sessions unseen. The cost is a review for each change, and a Profile nobody reviews goes stale, security fixes included.
- A review and a lock stop code from changing after someone said yes. They don't make the first version safe: few people read a package and everything it depends on, and once taken, an extension can do whatever the Session can.
- Some packages stop installing until their install script is allowed.
- The server has to work out npm locks, and Pi's installer has to follow them. npm keeps to a lock file already in the folder, so Pi needs no change for npm packages. Packages from git, and how the locks of stacked Profiles combine, have to be tried first.
- An admin who wants a setup for themselves and for the team imports it twice, and takes its changes twice.
- A person's copy of a team Profile doesn't follow the team's later changes, so the team's updates reach team Sessions and not that copy.
- A followed Profile has to keep the files of the version taken while it shows a newer one.
- The server writes to git for the first time: it needs a person's login for pushes, and a git host that can create a repository or say whether one is private. Hosts that can't are left with an empty repository the person made, and tracking there asks them to confirm it is private.
- `asks` add a second kind of placeholder to routine files, next to `{{event.…}}`.
