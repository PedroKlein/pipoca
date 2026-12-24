# 0091: Setups shared as git repositories

- Status: accepted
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

**A repository can hold Profiles, Pipoca plugins, and what people make in plugins, such as routines. People import copies, after seeing what is in them.** There are two actions, import and export.

### What a repository holds

`pipoca.json` gains two keys, `plugins` and `items`, and a Profile can name the one it builds on:

```json
{
  "profiles": [
    { "name": "House rules", "path": "profiles/house-rules" },
    {
      "name": "Reviewer",
      "path": "profiles/reviewer",
      "buildsOn": "profiles/house-rules"
    }
  ],
  "plugins": [
    { "path": "plugins/review-board" },
    { "url": "https://github.com/acme/slack-digest.git#v1.2.0" }
  ],
  "items": [
    {
      "plugin": "routines",
      "name": "Nightly check",
      "path": "routines/nightly-check"
    }
  ]
}
```

- **A Profile** holds most of how someone uses Pipoca: instructions, skills, prompts, Pi packages, extensions and MCP servers. My defaults and the Server base are laid out the same way, so they are shared as Profiles.
- **A plugin** has a folder in the repository or a repository of its own.
- **An item** is a folder that belongs to the plugin it names. Pipoca doesn't know what is in it.
- Environment templates stay as they are today, for admins. The `README.md` says the rest in words.
- Keys, logins, people, machines, Sessions and the server's own settings are never shared.
- Profiles and items don't refer to other repositories. Code that several setups reuse belongs in a Pi package, which has versions.

### What plugins share

The kernel knows no plugin by name ([ADR 0069](0069-plugin-sdk-v2.md)), so it knows nothing about routines either. A plugin that has something to share says so in its server part, with `provide.sharing`:

- **List** what a person, or the team, can export.
- **Export** one as files, without what fits only this server, such as its people and machines.
- **Read** those files back without saving anything, and return what the review page shows: a summary, what runs code, and what is left to fill in.

Its web part adds the form that **Set up** opens. The kernel does the rest for every plugin: the repository, the review page, the check for keys, and swapping a Profile's id for its path in the repository, and back.

A plugin decides what makes sense elsewhere. It leaves out what is secret, and the check for keys below runs over what it gives as well. Settings of the whole server are for admins only, to share and to set up. A plugin that declares nothing shares nothing. An installed plugin can use this as a built-in one does.

`routines` is the first to use it, for routines and groups. It replaces the group archive that plugin has today, so there is one way to move a group. An item whose plugin is missing or off is listed with the plugin it needs, and can't be set up.

### Import

The person pastes a URL, or chooses an export someone downloaded. The server reads it, with their git login on a host they connected, and runs nothing. One page then shows every file, and marks what runs code: packages with their exact versions, extensions, scripts, the commands of MCP servers and values that run a command (`!command`). It also names every host Pi would send to, such as a remote MCP server or a provider of models, and the variables that go there.

- **Profiles** are picked from a list and become the person's own, to edit. Picking one brings the Profile it builds on. Nothing they have is replaced: a name they already use gets a second Profile.
- **Items** each have a **Set up** button, which opens the plugin's usual form filled in. An item exists once the person saves it. For a routine, the repository, Environment, git user and people are left empty for them to choose, and so is its Profile if they didn't import it.
- **Plugins** each have an **Install** button, for admins only.

**Where you import decides who gets it.** In Settings it is for the person alone. In Team setup, which only admins open, Profiles and items become the team's. An import does nothing the person couldn't do by hand there.

### Plugins

A Pipoca plugin runs with the server's own access, for everyone on it, so it keeps the install it has today ([ADR 0022](0022-plugin-model-v2.md#installing-third-party-plugins)). Installed, it is off and none of its code has run. Turning it on asks again, listing what it can use. **A Profile never brings one.** People who aren't admins see which plugins a setup uses.

The new part is installing from a folder of a repository. Today a plugin's `package.json` has to be at the top. `.source.json` records the folder next to the URL and commit.

### Export

The person picks Profiles and items, and an admin plugins too. The page offers the Profile an item uses. They see every file that would be written, then send them to a git repository they already have, or download them. This is how to share a setup, and also how to keep one's own in git, in a private repository. Exporting there again shows what changed and adds a commit.

- A token in `mcp.json` is replaced by a name such as `${LINEAR_TOKEN}`, which Pi reads from the Environment's variables. Keys in `models.json` are handled already ([ADR 0090](0090-a-profiles-models-json.md)). For other text that looks like a key, the person removes it or says it isn't one.
- The page says so when anyone can read the repository.
- Pipoca never force-pushes. A folder it exports to holds what was picked and nothing else, and it leaves the rest of the repository alone.
- A plugin written in place goes out as files, without its settings, `node_modules` or build. One installed from a git URL goes out as that URL, at the tag or branch it names or else at its commit, so its author's fixes still reach people.
- A Profile that was imported goes out as files, and its entry in `pipoca.json` names where it came from.

### Updates

**Nothing updates by itself.** Pipoca says that something newer exists. A person sees what changes, then takes it.

| What                | Who takes it                                             | When it applies                       |
| ------------------- | -------------------------------------------------------- | ------------------------------------- |
| An imported Profile | Its owner, or an admin for a team one                    | When a Session next starts            |
| A Pi package        | Whoever can edit the Profile, My defaults or Server base | When a Session next starts            |
| A plugin            | An admin                                                 | When the server restarts              |
| Pi                  | Whoever upgrades the server                              | With a Pipoca release that bundles it |

- **An imported Profile** keeps its repository, path, commit and a hash of the files it came with. The page compares the person's files with the newest ones. If theirs are as they came, they can take the new version. If they edited them, they replace theirs or add a second Profile. Pipoca doesn't merge.
- **An item** has no updates. It is set up again from the repository.
- **A plugin's** Update button swaps the files at once today. It shows the changes first.
- **Pi** is a library in Pipoca's binary, at an exact version ([ADR 0010](0010-session-host-on-bun.md)). Nobody picks another version for one server or Profile.

This replaces following a repository. A Profile or template that follows one today stays at the commit it has, becomes editable and gets the same update button. `server.repositorySyncMinutes` goes away.

### The assistant

The assistant helps with all of this and confirms none of it. Its tools can:

- read a repository and say what is in it, what runs code and how it differs from what the person has
- say what has an update, and what changes
- open the import or export page with things already picked, and say where an update is. The import page then looks inside the repository, which runs nothing

**The person presses the button on that page.** The assistant has no tool that imports, exports, updates, installs a plugin or allows an install script. A permission card ([ADR 0050](0050-assistant-permission-prompts.md)) can't show every file, and can be allowed for the rest of a Session. An MCP client gets a link to the page.

The core doesn't know the assistant, which stays in the `projects` plugin. The import, export and update routes describe themselves as tools, as the Profile routes do today, so the assistant and MCP clients find the same ones.

The assistant can still build a Profile or plugin in its workspace and ask to install it, as today.

### Packages, in every Profile

These hold for every Profile, imported or not:

- **A package has an exact version**, or a commit for one from git, since a tag can move. Adding one without a version writes down the newest at that moment. Today such a package installs at whatever is newest on every new pod.
- **Install scripts are off.** A package that needs one is allowed by name, and its scripts run after the install.

### Order

1. Packages at exact versions, install scripts off, and no updates that arrive by themselves.
2. Import, with plugins from a folder, `provide.sharing` and routines.
3. Export. The group archive goes away.
4. The assistant's tools.

## Left out

- **Server settings.** An install that has to be set up the same way twice has its config file and the Helm chart's `lockedConfig` ([Settings and the config file](../admin/settings-and-config.md)). That is for whoever runs the server.
- **Links between repositories for Profiles.** They need pins, rules for conflicts and a plan for repositories that disappear.
- **Two-way sync.** Git and Settings would both be in charge. Going back to an earlier version means importing that commit.
- **Creating repositories.** Each git host does it differently, and making an empty one takes a minute.
- **A lock file for everything a package depends on.** An exact version doesn't fix the versions of its own dependencies. npm keeps to a lock file it finds, so this can be added later.

## Consequences

- The design is a review page, a copy and an export. Nothing resolves versions or merges.
- Copies go stale. A fix in someone's setup reaches others only when they check, and a team that kept its Profiles in a repository now takes changes by hand.
- A review shows what would run, and doesn't make it safe. Few people read every file, and instructions in a skill can do harm without any code. It matters most for a plugin, since nothing sandboxes it.
- The assistant reads text a stranger wrote, which can try to steer what it says. The page is what counts.
- `provide.sharing` is one more thing in the plugin SDK, with one plugin using it at first.
- Editing a copy makes later updates harder to take. Building a Profile on top of an untouched copy avoids that.
- Some packages stop working until their install script is allowed.
- A setup can name a model the person has no login for. They pick another in the Profile.
