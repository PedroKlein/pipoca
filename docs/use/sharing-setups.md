---
title: Sharing setups
description: Share how you use Pipoca through a git repository, take what others made, and keep your own setup in git.
sidebar:
  order: 6
---

A setup is a git repository that holds how someone uses Pipoca: Profiles, what they made in plugins such as routines, and the plugins themselves. Settings, **Import and export**, takes things from one and puts yours in one ([ADR 0091](../adr/0091-setup-repositories.md)). What you import is a copy, yours to edit. Nothing in a repository runs or changes here by itself.

Admins do the same for the team in Team setup, **Import and export**.

## Look inside and import

Paste the repository's https or ssh URL and choose **Look inside**, or choose a `.tar.gz` you downloaded. Looking inside runs nothing. The server reads the repository with your own git login on a host you connected, and reaches a private address only there.

The page shows the README and everything the setup lists:

- **Profiles** you pick from a list. Each becomes a Profile of yours, and one it builds on comes with it. If you already have one with that name, you get a second.
- **Routines** and other things people made in plugins. **Set up** opens the usual form, filled in, and nothing exists until you save it.
- **Pipoca plugins**, which change the whole server, so only an admin installs them. Each is added turned off ([Plugins](../admin/plugins.md)). Others get a note to send to an admin.

Read before you import. **See files** has every file of a Profile, and **What would run in your Sessions** lists the packages, extensions, scripts, MCP servers and commands in what you picked. It also names every host Pi would send to, with the variables of the Environment that go there. Invisible characters are spelled out, files no page can show are listed, and a Profile with over 1 MB of text in one file isn't imported.

A package or MCP server without an exact version is marked, and **Set a version** shows and keeps the one that installs now. Import does the same for a package you leave without one, and stops when it can't find a version. Install scripts stay off, whatever the setup says ([Profiles](profiles.md#make-one)).

A routine comes without its repository, Environment, git user, people and where its results go, which you choose. Its runs ask you before each action they may take, and an event of a git host starts it only for members of the repository, whatever its author allowed. It keeps the Profile it names if you import that Profile first. An item whose plugin is off is listed with the plugin it needs.

## Take a newer version

A Profile, plugin or Environment template keeps where it came from. **Import** looks in those repositories for every Profile you took, and each thing's own page looks for itself. You see every changed file, and a version that runs or connects to something new is marked.

**Take the new version** puts it in place of yours. If you edited yours, choose: **Replace mine** loses your edits, and **Add as a second Profile** keeps both. Pipoca doesn't merge the two, and nothing reaches your Sessions until you take it.

A routine has no such link. Set it up again to get a newer one.

## Export your own

**Export** puts your Profiles, My defaults and what you made in plugins in a setup, to share it or to keep your own in git. Admins can add the server's own plugins, and export what is the team's in Team setup.

Pick what goes, and Pipoca offers the Profiles it uses. A key of an MCP server or model provider is written as a name, such as `${LINEAR_TOKEN}`, which whoever imports it adds to their Environment's secrets. Other text that looks like a key stops the export until you remove it or say it isn't one. That check knows common forms of keys and can miss one, so read what goes out.

Then choose where it goes, and look at every file first:

- **Review and export** adds a commit to an `https://` repository you already have, which can be empty, on a git host you connected in Accounts. It shows what the commit changes, and says when anyone can read the repository. Add `#branch` to the address for another branch than the default one. Exporting again updates the folders of what you picked and leaves everything else there alone. It knows them by the `id` in `pipoca.json`, also after you rename one here. Pipoca never force-pushes.
- **Download** gives a `.tar.gz`, which **Choose a file** under Import reads. It reads the `.tar.gz` of a single Profile too.

Server settings, logins, people, machines and Sessions are never exported.

## Ask the assistant

The [assistant](assistant.md) can read a setup for you, say what is in it and what runs code, compare a newer version with yours, and open the import or export page with things picked. You press the button.

## Write one by hand

Export writes this for you. A setup is any repository with a `pipoca.json` at its root that lists what is in it:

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
  "items": [
    {
      "plugin": "routines",
      "name": "Nightly check",
      "path": "routines/nightly-check"
    }
  ],
  "plugins": [
    { "path": "plugins/review-board" },
    { "url": "https://github.com/acme/slack-digest.git#v1.2.0" }
  ]
}
```

- A Profile is a folder laid out like `~/.pi/agent`.
- An item is a folder that belongs to the plugin it names. [Routines](routines.md) says what its own hold.
- A plugin is a folder of the repository, or a repository of its own.
- `templates` lists [Environment templates](../admin/environments.md#templates-from-a-repository), which are imported on the Environments page.

This `pipoca.json` is a different file from the server's config file of the same name.
