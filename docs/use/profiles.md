---
title: Profiles
description: Bring your Pi setup to every Session, in layers you can see and override.
sidebar:
  order: 5
---

![A Profile with Pi packages, an AGENTS.md and a file tree](../images/profiles-light.png)

A Profile is a Pi agent folder, like your `~/.pi/agent`: packages, instructions, skills, prompts, extensions, MCP servers and settings, with no credentials ([ADR 0041](../adr/0041-profiles-as-folders.md)). Every Session runs with one, on any machine, so a runner never reads its own `~/.pi/agent`. Settings > Profiles lists yours.

## Make one

- **Import** from a folder, such as your `~/.pi/agent` (logins and Session history stay behind, while [keys in `models.json`](#keys-in-modelsjson) come along), or from a [git repository or a downloaded file](#profiles-from-a-repository), after you see what is in it.
- **New Profile** starts empty: plain Pi.
- **Ask the assistant** to build one. A thread builds it as a folder in its workspace and installs it once you allow it ([The assistant](assistant.md)).

Then edit it on its page. Each tab is a part of the folder:

| Tab              | What it holds                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Overview**     | What the Profile is for and its Pi packages, from npm, git or a folder.                                                                          |
| **Instructions** | `AGENTS.md`, added to Pi's prompt, and `APPEND_SYSTEM.md` or `SYSTEM.md` for Pi's system prompt.                                                 |
| **Skills**       | Folders with a `SKILL.md`. `/skill:name` runs one.                                                                                               |
| **Prompts**      | Prompt templates. `prompts/review.md` becomes `/review`.                                                                                         |
| **Extensions**   | TypeScript files or folders that add tools, commands or model providers.                                                                         |
| **MCP**          | MCP servers in `mcp.json`. `${NAME}` in a value reads an Environment secret, and OAuth sign-ins are [logins](../admin/models-and-logins.md).     |
| **Models**       | Pi's `models.json`: endpoints that speak an API Pi knows, such as Ollama or a proxy. A key you write is [stored encrypted](#keys-in-modelsjson). |
| **Settings**     | Pi's `settings.json`, such as `defaultModel` and `defaultThinkingLevel`.                                                                         |
| **Files**        | Every file in the folder, as Pi reads them from `~/.pi/agent`, such as `themes/`.                                                                |

An extension or skill folder with npm dependencies in its `package.json` gets them installed on each machine, so its `node_modules` stays out of the Profile. A script needs a `#!` line to be run by its path.

Every package has an exact version, or a commit for one from git, so each Session gets the one you added. Add one without a version and Pipoca writes down the newest at that moment. When a later one is out, **Overview** shows it with an **Update** button; nothing updates by itself. A package marked **No version**, such as one from a file you edited by hand, installs whatever is newest on each machine until you press **Set a version**.

npm install scripts don't run, since a package or one of its dependencies can put any code in one. When an extension needs a package that builds itself that way, such as `better-sqlite3`, allow that package by name on **Overview**, under **Packages**. Its script then runs after the install, and again for each new version. If an extension doesn't load, the Session's error names the packages whose scripts were left out. Two limits: this works with npm, not with a `npmCommand` of another package manager, and a package can't depend on another one from git, since npm runs that one's scripts whatever the setting. An import never brings names it allows: allow them yourself ([ADR 0091](../adr/0091-setup-repositories.md)).

Overview also lists the subagents in `agents/` and the workflows in `workflows/` ([Subagents](subagents.md)).

Settings a Session changes from inside Pi, such as with `/settings`, last until its next start: the Profile on the server is what every start uses.

### Keys in models.json

When you save or import a `models.json`, Pipoca stores each key written in it encrypted and leaves a name in the file, such as `$MODEL_KEY_OLLAMA`. A machine gets the key only when it starts a Session on the Profile. To replace a key, write the new one over its name. A key can also name an Environment secret as `$NAME`, and an Environment secret called `MODEL_KEY_OLLAMA` is used there instead of the Profile's ([ADR 0090](../adr/0090-a-profiles-models-json.md)).

Anyone who runs a Session on the Profile can read its keys in that Session. A key the team should use but not see belongs in [team keys](../admin/models-and-logins.md#team-keys-usage-and-budgets), which stay on the server. An exported Profile has the names and not the keys.

## Layers

A Session's Profile sits on layers ([ADR 0063](../adr/0063-settings-and-first-run-setup.md#profiles-in-layers), [ADR 0074](../adr/0074-profile-layers-you-can-see-and-turn-off.md)):

1. **Server base**: the admins' Profile under every Session on the server, personal and team ([ADR 0044](../adr/0044-base-profile.md)). Everyone else sees it read-only.
2. **My defaults**: your own layer under all your personal Sessions. Setup's "Make Pi yours" fills it.
   On a personal install it's called **Your Pi setup** and opens first in Settings > Profiles. The Server base is under **Advanced** there, and shows in a Profile's layers only once it holds something.
3. **The Profiles it builds on**, if any. A Profile can build on another one.
4. **The Profile itself.**

Items from every layer add up, and the nearer layer wins when two have the same name:

| Item                        | From every layer       | Same name in two layers                        |
| --------------------------- | ---------------------- | ---------------------------------------------- |
| Skills, prompts, extensions | All load               | The nearer one replaces it                     |
| Packages                    | All install            | The nearer entry replaces it, filters included |
| MCP servers                 | All connect            | The nearer entry's fields win, as in Pi        |
| Providers in `models.json`  | All load               | The nearer entry's fields win                  |
| `AGENTS.md`                 | Joined, the base first | —                                              |
| `APPEND_SYSTEM.md`          | Joined, the base first | —                                              |
| `SYSTEM.md`                 | Only the nearest one   | The nearer one wins                            |
| Other `settings.json` keys  | Merged key by key      | The nearer value wins                          |
| Other files, such as themes | All copied             | The nearer file wins                           |

Each section of a Profile's page lists everything the Session will get from every layer, labelled with the layer it comes from, and shows whether it's on, off in this Profile, or replacing one from below. **Preview what Pi gets** shows the folder a runner would receive, with each file's source, and downloads it as a `.tar.gz`.

### Turn off what a Profile inherits

A Profile, or My defaults, can turn off any item it inherits, for itself only: a skill, prompt, extension, package or MCP server, or one layer's `AGENTS.md` or `APPEND_SYSTEM.md` text. A package that is off isn't installed. To change an inherited item instead, copy it into the Profile; the copy replaces it, and doesn't follow later changes to the original. Settings such as the default model have no off switch: set a value of the Profile's own, and remove it to go back to the inherited one.

## Shared and team Profiles

- A Profile is yours or shared with everyone from the moment it's made. A shared one is changed only by admins, and an admin can switch a Profile of their own between the two from its page.
- A team Profile belongs to the team and runs team Sessions. Admins manage it, and the Server base sits under it, never anyone's My defaults ([Team work](team.md)).

## Profiles from a repository

A repository can share Profiles with a `pipoca.json` at its root that lists them, each a folder of the repository laid out like `~/.pi/agent` ([ADR 0063](../adr/0063-settings-and-first-run-setup.md#repositories-carry-a-manifest)):

```json
{
  "profiles": [
    { "name": "Team review", "path": "profiles/review" },
    { "name": "Team docs", "path": "profiles/docs" }
  ]
}
```

Open it in Settings, **Import and export**, by its https or ssh URL, or choose a `.tar.gz` of it that you downloaded. Looking inside runs nothing. You see the README, every file of each Profile, and what in the ones you pick would run in your Sessions: packages, extensions, scripts, MCP servers and commands. It also names every host Pi would send to, with the variables of the Environment that go there. A package or MCP server without an exact version is marked, and **Set a version** shows and keeps the one that installs now. Import does the same for a package you leave without one, and stops when it can't find a version. Files no page can show are listed too, invisible characters are spelled out, and a Profile with over 1 MB of text in one file isn't imported. Each Profile you import becomes one of yours to edit. Admins import for the team in Team setup, **Import and export**.

An entry can name the Profile it builds on by its path, such as `"buildsOn": "profiles/house-rules"`, and that one is imported with it.

It can also list what people made in plugins, such as routines and routine groups, each a folder that belongs to the plugin it names:

```json
{
  "items": [
    {
      "plugin": "routines",
      "name": "Nightly check",
      "path": "routines/nightly-check"
    }
  ]
}
```

**Set up** opens that plugin's usual form, filled in, and nothing exists until you save it. A routine comes without its repository, Environment, git user, people and where its results go, which you choose. Its runs ask you before each action they may take, and an event of a git host starts it only for members of the repository, whatever its author allowed. It keeps the Profile it names if you import that Profile first. An item whose plugin is off is listed with the plugin it needs.

The server reads the repository with your own git login on a host you connected, and reaches a private address only there.

A Profile keeps where it came from. Its page looks for a newer version in that repository, as **Import** does for everything you took, and shows every changed file, marking a version that runs or connects to something new. **Take the new version** puts it in place of yours. If you edited yours, choose: **Replace mine** loses your edits, and **Add as a second Profile** keeps both. Pipoca doesn't merge the two, and nothing reaches your Sessions until you take it ([ADR 0091](../adr/0091-setup-repositories.md)).

### Sharing your own

Settings, **Import and export**, **Export** puts your Profiles, My defaults and what you made in plugins, such as routines, in a setup like this, to share it or to keep your own in git. Admins can add the server's own plugins, and export what is the team's in Team setup.

Pick what goes, and Pipoca offers the Profiles it uses. A key of an MCP server or model provider is written as a name, such as `${LINEAR_TOKEN}`, which whoever imports it adds to their Environment's secrets. Other text that looks like a key stops the export until you remove it or say it isn't one. That check knows common forms of keys and can miss one, so read what goes out.

Then choose where it goes, and look at every file first:

- **Review and export** adds a commit to an `https://` repository you already have, which can be empty, on a git host you connected in Accounts. It shows what the commit changes, and says when anyone can read the repository. Add `#branch` to the address for another branch than the default one. Exporting again updates the folders of what you picked and leaves everything else there alone. It knows them by the `id` in `pipoca.json`, also after you rename one here. Pipoca never force-pushes.
- **Download** gives a `.tar.gz`, which **Choose a file** under Import reads. It reads the `.tar.gz` of a single Profile too.

Server settings, logins, people, machines and Sessions are never exported.

This `pipoca.json` is a different file from the server's config file of the same name. It can also list [Environment templates](../admin/environments.md#templates-from-a-repository).
