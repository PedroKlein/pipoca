# 0090: A Profile's models.json, with its keys sealed

- Status: accepted
- Date: 2026-12-23
- Amends: [ADR 0041](0041-profiles-as-folders.md), [ADR 0044](0044-base-profile.md), [ADR 0074](0074-profile-layers-you-can-see-and-turn-off.md)

## Context

Pi reads `models.json` for endpoints it doesn't know, such as Ollama or a company proxy. A Profile's page has a Models tab for it, but saving was refused and an import left the file out ([ADR 0074](0074-profile-layers-you-can-see-and-turn-off.md)). The file often has API keys written in it. A Profile is files that people read on its page, export, copy to other machines and may keep in git, so it holds no credentials ([ADR 0041](0041-profiles-as-folders.md)).

## Decision

### The file travels like the rest of the Profile

- `models.json` is a Profile file like `mcp.json`: people edit it, import it and export it, and every layer can have one. Across layers the nearer entry's fields win, provider by provider.
- On a machine, the Profile's providers go over the ones in the machine's own `models.json`. A provider in both is the Profile's whole, so a key set on the machine never goes to an address a Profile names.
- A plugin's Profile, such as the assistant's, gets the base's `models.json` with its extensions and packages.
- Pickers offer the models a `models.json` lists as soon as it's saved, before any machine has the Profile.

### Keys are sealed and the file keeps a name

- When the file is saved, imported or synced, a key written in it is replaced by a name, such as `$MODEL_KEY_OLLAMA`, and stored encrypted with the server's key ([ADR 0034](0034-v2-deployment-and-credentials.md)). This covers `apiKey` and headers whose name says they are secret, such as `Authorization` or `X-Api-Key`.
- The sealed keys are in `model-keys.json` in the Profile's folder on the server. It never shows on the Profile's page or in an export, and no machine gets it.
- A key that already names a variable (`$NAME`) or runs a command (`!command`) stays as it is.
- A machine gets the keys only when it starts a Session on the Profile, as variables of that Session, like an Environment's secrets. An Environment that sets a variable of the same name wins, so one Environment can use another key.
- When a solo install offers to bring the person's `~/.pi/agent`, the browser gets each key in its `models.json` encrypted. The server opens it again when the import saves the file.
- A copy of a Profile made on the server keeps its keys. An export doesn't: whoever imports it writes a key again or sets a variable of that name.
- A `models.json` that isn't valid JSON is refused, since a key in it couldn't be found.

## Consequences

- Someone's `~/.pi/agent` imports with its Ollama or proxy models, and they work in the first Session.
- Anyone who runs a Session on a Profile can read its keys inside that Session, as they can read an Environment's secrets. A key the team should use but not see belongs in the team's logins, which stay on the server ([ADR 0066](0066-team-credentials-and-usage.md)).
- Comments in `models.json` are lost on the save that seals a key in it, because the file is written again.
- A file edited by hand on the server isn't sealed until it is saved through Pipoca.
