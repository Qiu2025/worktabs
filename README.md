# Worktabs

[简体中文](README.zh-CN.md)

An open-source Chrome extension that keeps your open tabs in sync across your
computers, with nothing to organise by hand.

![Worktabs with separate tabs, with the same tabs everywhere, and its list](.github/images/popup.en.png)

**Status:** young. It is tested with real browsers against an imitation of
GitHub, but few people use it yet.

## What it does

- Sync every open tab automatically. No projects to create, no bookmarks.
- Let you switch between two ways of working:
  - **Same tabs everywhere:** close a tab on one computer and it closes on the
    others.
  - **Separate tabs:** each computer keeps its own, and you can see and open the
    tabs of the others.
- Pick up where you left off: what you last looked at on another computer comes
  first in its list. `Alt+W` opens Worktabs.
- Keep your data yours: it is stored in a secret gist of your own GitHub account,
  encrypted before it leaves your computer. The project runs no server.
- Keep one list of notes and tasks, the same on every computer. The page you are
  on can go on it with one press, and opens from there anywhere.
- Load a synced tab only when you look at it, and list recently closed tabs so
  you can bring them back.

A change reaches the other computers within about a minute. If GitHub cannot be
reached, your tabs stay as they are and sync later. Tab groups, incognito
windows and pages that are not on the web are not synced.

## Install

1. Download the ZIP of the [latest release](https://github.com/Qiu2025/worktabs/releases/latest)
   and unpack it into a folder you will keep.
2. Open `chrome://extensions`, turn on **Developer mode**, choose **Load
   unpacked** and pick the folder.
3. Follow the page that opens. You need a GitHub account and a passphrase.
4. Install it on your other computers too. There, paste the code that the
   settings of the first one give you, and enter the same passphrase.

A new version shows as a download arrow in Worktabs. To update, replace the
contents of the folder and press the reload button of Worktabs in
`chrome://extensions`. Before removing the extension, disconnect it in its
settings: that turns tabs that have not loaded yet into ordinary ones.

## Privacy

- GitHub sees encrypted files, their size and when they change. It never sees
  addresses, titles, notes, computer names or your passphrase.
- The data moves to a new gist every day of use and the old one is deleted, so
  no history of your tabs builds up.
- A name and password inside an address are never synced. Other parts of an
  address are, as is a page's title.
- Once a day the extension asks GitHub for the latest version, and sends nothing
  about you with it.
- **Lost a computer?** Remove it from another one: it disconnects the next time
  it syncs. If someone else may have it, also delete the token on GitHub,
  disconnect your computers and set them up with a new passphrase.
- **Forgot the passphrase?** Delete the Worktabs gist on GitHub, then connect
  every computer again with a new one. Your open tabs are not affected.
- The code for adding a computer holds the token, encrypted with your
  passphrase. It is useless without it, so any chat or mail will do to send it.

## Contributing

Open an issue before starting on a large change. [AGENTS.md](AGENTS.md)
describes how the project is run; `scripts/check.sh` runs the checks. Report
security problems [privately](SECURITY.md).

## License

[MIT](LICENSE)
