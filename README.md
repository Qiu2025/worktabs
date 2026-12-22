# Worktabs

[简体中文](README.zh-CN.md)

An open-source Chrome extension that keeps your open tabs in sync across your
computers, with nothing to organise by hand.

![Worktabs with separate tabs, with mirrored tabs, and its list](.github/images/popup.en.png)

**Status:** young. It is tested with real browsers against an imitation of
Chrome sync, but few people use it yet.

## What it does

- Sync every open tab automatically. No projects to create, no bookmarks.
- Let you switch between two ways of working:
  - **Separate:** each computer keeps its own tabs, and you can see and open
    those of the others.
  - **Mirrored:** every computer has the same tabs and windows. Open or close one,
    and it opens or closes on the others.
- Keep windows apart. If each of your windows is for one thing, they stay so on
  the other computers, and a whole window opens with one press.
- Pick up where you left off: what you last looked at on another computer comes
  first in its list. `Alt+W` opens Worktabs.
- Keep your data yours: Chrome's own sync carries it between your computers,
  encrypted before it leaves them. There is no other account, no token and no
  server of this project.
- Keep one list of notes and tasks, the same on every computer. The page you are
  on can go on it with one press, and opens from there anywhere.
- Load a synced tab only when you look at it, and list recently closed tabs so
  you can bring them back.
- Lose nothing by accident. Windows you closed, and those that did not come back
  after a shutdown, open again with one press for 30 days. So to save memory, just
  close a window.

A change reaches the other computers within about a minute. If Google cannot be
reached, your tabs stay as they are and sync later. Tab groups, incognito
windows and pages that are not on the web are not synced. Chrome gives an
extension 100 KB, enough for about 600 tabs in all; Worktabs says so when it is
full. The question mark in Worktabs answers more questions.

## Install

1. Download the ZIP of the [latest release](https://github.com/Qiu2025/worktabs/releases/latest)
   and unpack it into a folder you will keep.
2. Open `chrome://extensions`, turn on **Developer mode**, choose **Load
   unpacked** and pick the folder.
3. Give this computer a name on the page that opens.
4. Do the same on your other computers. On all of them, Chrome must be signed in
   to the same Google account and sync extensions (`chrome://settings/syncSetup`).
5. Each of them shows a code. Open Worktabs on one that is connected already and let
   in the one with that code. This may take a minute to arrive.

A new version shows as a download arrow in Worktabs. To update, replace the
contents of the folder and press the reload button of Worktabs in
`chrome://extensions`. Versions before 0.4.0 kept the data on GitHub: remove them
and install the new one, then delete the old gist and token there. Before removing the extension, disconnect it in its
settings: that turns tabs that have not loaded yet into ordinary ones.

## Privacy

- Google stores encrypted data and can see its size and when it changes.
  Worktabs never gives it addresses, titles, notes, computer names or your
  passphrase.
- Only the current state is synced, so no history of your tabs builds up. Tabs you
  closed are kept on your own computer only, for 30 days at most.
- The first computer makes up a passphrase that cannot be guessed. Letting in another
  one hands over the key, encrypted so that only that computer can read it. Only
  let in a computer that shows you the same code.
- If you chose a passphrase yourself in an earlier version, the encryption is as
  strong as that. To replace it, start over as described below.
- In Chrome sync, only **Extensions** has to be on. If history or open tabs are on
  too, Chrome itself sends those to Google, and Worktabs does not encrypt them.
- On your own computer, the passphrase, the key, the tabs and the notes are in the
  browser profile, not encrypted. One you chose yourself is not kept. Turn on
  disk encryption if others could get at the disk.
- A name and password inside an address are never synced. Other parts of an
  address are, as is a page's title.
- Once a day the extension asks GitHub for the latest version, and sends nothing
  about you with it.
- **Lost a computer?** Remove it from another one: it disconnects the next time
  it syncs. If someone else may have it:
  1. Remove it.
  2. Disconnect one of your computers and connect it again. Instead of letting it in,
     choose **Use the passphrase instead** there and start over. Then let in the
     others from it.
  3. Sign the lost one out of your Google account last, as after that it no longer
     hears that it was removed.

  Until it has synced, whoever has it can read what was on it.
- **Need the passphrase?** Only if you connect a computer while no other one is at
  hand. If you do not have it, start over on the page that asks for it, and let in
  the others again. Your open tabs are not affected.

## Contributing

Open an issue before starting on a large change. [AGENTS.md](AGENTS.md)
describes how the project is run; `scripts/check.sh` runs the checks. Report
security problems [privately](SECURITY.md).

## License

[MIT](LICENSE)
