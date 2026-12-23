# 0089: Solo first run without a wizard, and Home starts Sessions

- Status: accepted
- Date: 2026-12-23
- Amends: [ADR 0040](0040-fewer-forms.md), [ADR 0052](0052-the-assistant-as-a-project.md), [ADR 0063](0063-settings-and-first-run-setup.md), [ADR 0072](0072-server-setup-and-personal-setup.md)

## Context

`pipoca up` and the desktop app's This Mac make a server for one person. Its first run is seven full-screen steps before a composer: two set up a server, one asks where Pi should work when the only answer is this machine, and a last one says "You're set" even with no model connected. The first message then fails, and the prompt is lost.

Home has a second problem on every server. It asks the assistant, and starting a Session in a folder is a small link under it. On a laptop, "work in this folder" is the main job, and through the assistant it takes a coordinator turn and a thread.

Earlier decisions chose both on purpose:

- The wizard came before a checklist ([ADR 0063](0063-settings-and-first-run-setup.md)), and no step is skipped behind a person's back ([ADR 0072](0072-server-setup-and-personal-setup.md)). A provider that comes from a package must be installed before it can be picked, and a checklist is easy to dismiss.
- Home stayed the assistant ([ADR 0040](0040-fewer-forms.md), [ADR 0052](0052-the-assistant-as-a-project.md)), because it is how someone new gets a Project or a Profile without learning Settings.

## Decision

On first run, ask only for what the first Session can't run without, where the person is looking, and keep every other step visible as a row they can do later.

### A solo install has no wizard

- A solo install opens on Home. The setup wizard stays for servers people share, for the admin and for each person.
- Home lists the steps left under the composer, as **Finish setting up**: connect a model, bring your Pi setup, connect a code host. Each opens its existing step in a dialog over Home. Rows leave when they're done or dismissed.
- Nothing is skipped silently. A step that isn't done shows as a row. Connecting a model can't be dismissed.
- The steps a solo install doesn't list stay in Settings: plugins, the server default Profile, and where Pi works.
- A provider Pi doesn't know is still added from the model step, so its package needs no step before it.

### The composer asks for a model

- With no model to run on, the composer's model chip says **Connect a model** and opens the model step. **Start session** is off and says why. What was typed stays.
- The chip names the model a Session will use, rather than "Default model", whenever it is known.

### Home starts a Session

- A person's Home shows the New session composer, the same component as the dialog. It remembers the last folder, model and Environment, as the dialog does.
- One line under it switches to the assistant's composer, and back. The browser remembers which one was used last, and Home starts on the Session one.
- The assistant's composer stays the `home` slot, which a plugin fills. With no plugin in it, Home shows no line to switch.
- The assistant keeps its sidebar entry and its one long conversation.
- This is the personal Home on every server. The team's Home stays its dashboard.

### Folders and models show before the first Session

- A solo install's runner starts with the server, once, and exits when idle as before. So the shared folders, the repositories inside them and the models this machine has can be picked before the first Session.
- An Environment that starts runners on demand keeps offering its last runner's models after that runner exits.
- What someone types is offered as a folder only when it looks like a path.
- **No folder** keeps its meaning: a Session in an empty folder of its own.

### When something is missing

- With no git on the machine, Home says so and how to install it, with **Check again**. A Session with no folder can still start.
- A Session that couldn't start shows a plain reason and puts its first message back in the message box.
- The desktop app starts This Mac on its first launch instead of asking which server to open. If the port is taken or the start fails, it says so in a sentence, with a way to try again and the log.

## Consequences

- Someone new on a laptop types a task on the first screen, and connects a model on the way.
- Two first runs exist, one for solo and one for shared servers. They share the same steps, so a plugin still writes a step once.
- Steps now also render in a dialog, so they can't assume the wizard's page around them.
- People used to asking the assistant from Home switch once, and their browser keeps it.
- The assistant is less prominent for someone new, who learns of it from one line and the sidebar.
