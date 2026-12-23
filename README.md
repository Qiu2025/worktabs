# Worktabs

Worktabs is an open-source Chrome extension that automatically syncs your open tabs
across your computers.

![Worktabs showing another computer's tabs, recently closed tabs and notes](.github/images/popup.png)

**Status:** early development. Worktabs is tested in real browsers with a mock of
Chrome sync, but it doesn't have many users yet.

## Features

- **Automatic sync:** all your open tabs sync by themselves. There are no projects
  to create or bookmarks to manage.
- **Two modes**, which you can switch between at any time:
  - **Separate:** each computer keeps its own tabs, and you can see and open the
    tabs from your other computers.
  - **Mirrored:** all your computers have the same tabs and windows. When you open
    or close a tab on one, it opens or closes on the others too.
- **Windows:** tabs from your other computers are grouped by window, and you can
  open a whole window with one click.
- **Recent tabs first:** the tabs you used last on another computer are at the top
  of its list. Press `Alt+W` to open Worktabs.
- **Search:** just start typing in Worktabs to search the open and recently closed
  tabs on all your computers.
- **Restore closed tabs:** closed tabs and windows are kept for 30 days. If Chrome
  doesn't reopen your tabs after a restart, Worktabs offers to restore them. You
  can also close a window to free up memory and restore it later.
- **Notes and tasks:** one list, shared by all your computers.
- **Files (optional):** send files from one computer to another. Attach, paste or
  drop a file in Notes, and you can download it on your other computers seconds
  after it's uploaded. Any type of file works, up to 1 GB each. Files are stored in
  your own Google Drive and deleted after 7 days, or as soon as you delete them in
  Notes.
- **Loads tabs on demand:** synced tabs only load when you view them.
- **Private:** your data is encrypted on your computer and synced through your own
  Chrome account. You don't need another account or an access token, and the
  project doesn't run any servers.

Changes usually sync within a few seconds. If Google can't be reached, your tabs
stay as they are and sync later.

Tab groups, incognito windows, local files and Chrome's internal pages aren't
synced. Chrome limits each extension to 100 KB of synced data, which is enough for
about 600 tabs across all your computers. Worktabs tells you when you reach the
limit. To learn more, click the help icon in Worktabs.

## Installation

1. Download the ZIP file of the [latest
   release](https://github.com/Qiu2025/worktabs/releases/latest) and extract it
   to a permanent folder.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked** and select the folder.
3. On the page that opens, enter a name for the computer.
4. Repeat these steps on your other computers. On each one, Chrome must be signed
   in to the same Google Account, with sync turned on for extensions
   (`chrome://settings/syncSetup`).
5. Each new computer shows a code, and your connected computers show a request.
   Check that the codes match, then click **Approve** on any of them. The request
   can take up to a minute to appear.

### Updating

Worktabs doesn't update itself, but shows a download icon when there's a new
version. To update, replace the contents of the folder and click the reload button
for Worktabs on `chrome://extensions`.

Versions before 0.4.0 stored data on GitHub. To update from one of these, remove
it, install the latest version, and then delete the old gist and token on GitHub.

### Uninstalling

Disconnect the computer in the Worktabs settings before you remove the extension.
This turns tabs that haven't loaded yet into regular tabs.

## Privacy and security

- **Encryption:** your tabs, notes and computer names are encrypted before they're
  uploaded. Google can only see how large the encrypted data is and when it
  changes. Your passphrase is never uploaded in readable form.
- **Files:** if you turn on files in the settings, each file is encrypted on your
  computer with its own key before it's uploaded to your Google Drive. Worktabs can
  only access files it created itself. Google can see a file's size and when it was
  uploaded, but not its name or contents.
- **Tab history:** only your current tabs are synced, not your browsing history.
  Closed tabs are kept for up to 30 days. In Separate mode, they're stored only on
  that computer. In Mirrored mode, they're part of the encrypted synced data.
- **Passphrase:** your first computer generates a random passphrase. When you
  approve another computer, it receives the encryption key in a form that only it
  can decrypt. Only approve a computer if it shows the same code.
- **Passphrases from earlier versions:** if you chose your own passphrase, the
  encryption is only as strong as that passphrase. To replace it, reset Worktabs
  as described below.
- **Chrome sync:** Worktabs only needs sync to be on for **Extensions**. If you
  also sync your history or open tabs, Chrome sends those to Google itself, and
  Worktabs doesn't encrypt them.
- **Local data:** the encryption key, a generated passphrase, your tabs and your
  notes are stored unencrypted in your browser profile. A passphrase you chose
  yourself isn't stored. Use disk encryption if other people could access your
  disk.
- **Web addresses:** user names and passwords in web addresses aren't synced. The
  rest of the address and the page title are.
- **Update check:** Worktabs checks GitHub for a new version once a day. The
  request doesn't include your tabs or any other personal data.

### Lost or stolen computers

On another computer, open the Worktabs settings and remove the lost one. It is
disconnected the next time it syncs. If someone else may have access to it, also
replace the encryption key:

1. Remove the lost computer.
2. Disconnect one of your other computers and connect it again. Instead of waiting
   for approval, click **Use passphrase instead** and then **Reset**. Then use it to
   approve your remaining computers.
3. Finally, sign the lost computer out of your Google Account. Do this last,
   because a computer that is signed out can't receive the instruction to
   disconnect.

Until the lost computer syncs, anyone with access to it can read the data stored
on it.

### Forgotten passphrase

You only need the passphrase to connect a computer when none of your connected
computers is available. If you don't have it, click **Reset** on the page that asks
for it, and then connect your other computers again. This deletes the synced data,
but your open tabs aren't affected.

## Contributing

Please open an issue before you start on a large change. [AGENTS.md](AGENTS.md)
explains the project's rules, and `scripts/check.sh` runs all the checks. Report
security problems [privately](SECURITY.md).

## License

[MIT](LICENSE)
