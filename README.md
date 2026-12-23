# Worktabs

Worktabs is an open-source Chrome extension that automatically keeps your open
tabs in sync across your computers.

![The tabs of another computer, recently closed tabs, and notes in Worktabs](.github/images/popup.png)

**Status:** early development. Worktabs is tested in real browsers with a
simulated version of Chrome sync, but it does not have many users yet.

## Features

- **Automatic sync:** all open tabs are synced. There are no projects to create
  and no bookmarks to manage.
- **Two modes**, which you can switch between at any time:
  - **Separate:** each computer keeps its own tabs, and you can view and open
    the tabs from your other computers.
  - **Mirrored:** all computers have the same tabs and windows. When you open or
    close a tab on one computer, it also opens or closes on the others.
- **Windows:** tabs stay grouped by window on your other computers, and you can
  open an entire window with one click.
- **Recent tabs first:** the tabs you last viewed on another computer are at the
  top of its list. Press `Alt+W` to open Worktabs.
- **Search:** start typing in Worktabs to search the open and recently closed
  tabs of all your computers.
- **Restore closed tabs:** closed tabs and windows are kept for 30 days,
  and Worktabs offers to restore tabs that Chrome did not reopen after a restart.
  You can close a window to free up memory and restore it later.
- **Notes and tasks:** one list is shared by all your computers.
- **Files (optional):** a quick way to get a file from one computer to another.
  Attach, paste or drop it in Notes, and seconds after it is uploaded, you can
  download it in Worktabs on your other computers. Files can be of any type and up
  to 1 GB each. They are stored in your own Google Drive and deleted after 7 days,
  or as soon as you delete them in Notes.
- **Loading on demand:** synced tabs load only when you view them.
- **Private:** your data is encrypted on your computer and synced through your
  own Chrome account. You do not need another account or an access token, and
  the project does not operate any servers.

Changes usually sync within a few seconds. If Google cannot be reached, your tabs
stay as they are and sync later. Tab groups, incognito windows, local files and
Chrome's internal pages are not synced. Chrome limits each extension to 100 KB
of synced data, which is enough for about 600 tabs in total. Worktabs notifies
you when the limit is reached. For more information, click the help icon in
Worktabs.

## Installation

1. Download the ZIP file of the [latest
   release](https://github.com/Qiu2025/worktabs/releases/latest) and extract it
   to a permanent folder.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked** and select the folder.
3. On the page that opens, enter a name for the computer.
4. Repeat these steps on your other computers. On each computer, Chrome must be
   signed in to the same Google Account, and sync must be turned on for
   extensions (`chrome://settings/syncSetup`).
5. Each additional computer displays a code, and a request appears on all connected
   computers. Check that the codes match and click **Approve** on any one of them.
   The request may take about a minute to appear.

### Updating

Worktabs does not update itself. A download icon appears when a new version is
available. To update, replace the contents of the folder and click the reload
button for Worktabs on `chrome://extensions`.

Versions before 0.4.0 stored data on GitHub. To update from one of these
versions, remove it, install the latest version, and then delete the old gist
and token on GitHub.

### Uninstalling

Before you remove the extension, disconnect it in its settings. This converts
tabs that have not loaded yet into regular tabs.

## Privacy and security

- **Encryption:** your tabs, notes and computer names are encrypted before they
  are uploaded. Google can see only the size of the encrypted data and when it
  changes. Your passphrase is never uploaded in readable form.
- **Files:** if you turn on files in the settings, they are encrypted on your
  computer, each with its own key, before they are uploaded to your Google
  Drive. Worktabs can access only the files it created itself. Google can see the
  size of a file and when it was uploaded, but not its name or contents.
- **Tab history:** only the current state is synced, not your browsing history.
  Closed tabs are kept for up to 30 days. In Separate mode, they are stored only
  on that computer. In Mirrored mode, they are part of the encrypted synced data.
- **Passphrase:** a random passphrase is generated on the first computer. When
  you approve another computer, the encryption key is sent to it in a form that
  only that computer can decrypt. Approve a computer only if it displays the same
  code.
- **Passphrases from earlier versions:** if you chose your own passphrase, the
  encryption is only as strong as that passphrase. To replace it, reset Worktabs
  as described below.
- **Chrome sync:** Worktabs requires sync only for **Extensions**. If you also
  sync your history or open tabs, Chrome sends these to Google itself, and
  Worktabs does not encrypt them.
- **Local data:** the encryption key, a generated passphrase, your tabs and your
  notes are stored unencrypted in your browser profile. A passphrase that you
  chose yourself is not stored. Use disk encryption if other people may have
  access to your disk.
- **Web addresses:** user names and passwords contained in web addresses are not
  synced. The rest of the address and the page title are synced.
- **Update check:** Worktabs checks GitHub once a day for new versions. This
  request does not include your tabs or any other personal data.

### Lost or stolen computers

Remove the computer in the Worktabs settings on another computer. It is disconnected the next
time it syncs. If someone else may have access to it, also replace the
encryption key:

1. Remove the lost computer.
2. Disconnect one of your other computers and connect it again. Instead of
   approving the request, click **Use passphrase instead** and then **Reset**.
   Then approve your remaining computers from it.
3. Finally, sign the lost computer out of your Google Account. Do this last,
   because a computer that is signed out no longer receives the instruction to
   disconnect.

Until the lost computer syncs, anyone who has access to it can read the data
stored on it.

### Forgotten passphrase

You need the passphrase only to connect a computer when none of your connected
computers is available. If you do not have it, click **Reset** on the page that
asks for it, and then connect your other computers again. This deletes the
synced data, but your open tabs are not affected.

## Contributing

Open an issue before starting on a large change. [AGENTS.md](AGENTS.md)
describes how the project is run; `scripts/check.sh` runs the checks. Report
security problems [privately](SECURITY.md).

## License

[MIT](LICENSE)
