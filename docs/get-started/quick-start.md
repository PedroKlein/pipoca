---
title: Quick start
description: Install Pipoca, run it on your laptop and start a first Session.
sidebar:
  order: 2
---

This gets Pipoca running on your own laptop, for you alone, and starts a first Session. It takes a few minutes. You need macOS or Linux and an account with a model provider Pi supports, such as a subscription you sign in to or an API key.

## 1. Install it

On macOS or Linux, such as Ubuntu:

```sh
curl -fsSL https://pipoca.dev/install.sh | sh
```

The script downloads the latest [release](https://github.com/PedroKlein/pipoca/releases) for your system, checks it against the release's `SHA256SUMS` and puts it in `~/.local/bin`. It needs `curl`. Set `PIPOCA_VERSION` for another release, which goes in `~/.pipoca/versions` when a `pipoca` of another version is there already, `PIPOCA_BIN_DIR` for another folder, or `PIPOCA_RELEASES` to download from a mirror. Run it again to update.

Or with [Homebrew](https://brew.sh):

```sh
brew install pedroklein/pipoca/pipoca
```

Or take the binary for your system from a release yourself. To build from source instead, see [Contributing](https://github.com/PedroKlein/pipoca/blob/main/CONTRIBUTING.md).

### Or use the desktop app

The desktop app for macOS and Linux does steps 1 and 2 without a terminal. Install it with Homebrew on a Mac, or take the disk image, `.deb` or AppImage from a [release](https://github.com/PedroKlein/pipoca/releases):

```sh
brew install --cask pedroklein/pipoca/pipoca-app
```

Builds aren't signed with an Apple Developer ID yet, so on a Mac clear the quarantine flag once before the first open:

```sh
xattr -dr com.apple.quarantine /Applications/Pipoca.app
```

Open it, and the window opens signed in to Pipoca on this machine. Go on with step 3. [The desktop app](../run/desktop-and-phone.md) also covers SSH machines, team servers and updates.

`pipoca --help` lists the commands, and `pipoca <command> --help` explains one.

## 2. Start it in the folder with your code

```sh
cd ~/code && pipoca up
```

`pipoca up` starts a server just for you and opens your browser signed in. Sessions can work in the folder you ran it in and in any folder inside it. Pass `--folder <path>` once or more to share other folders instead.

There is no runner to start by hand: the server starts one on this machine when it starts and when a Session needs it, and stops it after five idle minutes. Run `pipoca up` again later to open it again, or `pipoca link` to print a one-time sign-in link, say for another browser.

## 3. Connect a model

Pi needs a model to answer. Unless this machine already has one, choose **Connect a model** in the message box, and sign in to a provider with your account or paste its key.

The rest is optional and waits under **Finish setting up** on the home screen: what your default Profile starts from (your own `~/.pi/agent`, a git repository, or Pi's defaults) and the code hosts Pi clones from and pushes to. Dismiss what you don't need, and change any of it later in Settings.

## 4. Start a Session

On the home screen, type what Pi should do, pick a checkout in the folder chip and press Enter. **New session** opens the same message box from anywhere. Pi works in its own Git worktree on a branch named `pipoca/…`, so your checkout stays as it is.

- Enter while Pi works queues your message for when it finishes its turn. Ctrl+Enter (⌘Enter on a Mac) sends it now.
- **Changes** in the header shows the diff, where you can comment on lines and open a pull request.
- The **Pi** tab shows Pi's own terminal UI for the same Session, and **Terminal** opens a shell in its folder.

Close the tab whenever you like. The Session keeps working, and the browser can tell you when it finishes: turn on notifications in Settings > Notifications.

To sign in to another provider later, type `/login` in a Session. The login is kept on the server, so every later Session uses it.

## Next

- Keep it running at every login with `pipoca service install up`. See [On your laptop](../run/solo.md).
- Run the server on an always-on VM and keep your laptop as a runner. See [On a VM](../run/vm.md).
- Bring your Pi setup along as a [Profile](../use/profiles.md).
- Learn the words in [Concepts](concepts.md).
