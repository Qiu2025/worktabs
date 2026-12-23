# Worktabs

An open-source Chrome extension that keeps open tabs in sync across computers.
Plain HTML, CSS and JavaScript, without a framework or build step.

## Commands

```bash
npm ci --prefix tests   # once
scripts/check.sh        # everything CI runs; `git add` new files first
```

The browser tests run separate profiles against a small mock of Chrome sync,
which does not verify behaviour against the real service.
`SCREENSHOTS=<folder>` makes them save pictures of the interface. Test files run
side by side; keep them independent. Test syncing with at least two profiles,
including offline, conflicting and failed syncs.

## What must stay true

- Never lose tabs. Syncing closes a tab only because the user closed it, never
  because data is missing, stale, unreadable or from a failed request. Closed
  tabs stay recoverable.
- Syncing needs no manual organising: no projects to create, no bookmarks.
- One switch chooses between the same tabs everywhere, and separate tabs with the
  other computers' tabs visible and openable.
- One list of notes and tasks is the same on every computer.
- The project runs no server for its users. Each user brings their own storage,
  and a free plan must be enough.
- It works on Windows, macOS and Linux. Any host may be blocked on a user's
  network: tabs keep working offline and catch up later.

## Privacy and security

- Encrypt tabs on the device before upload, so that whoever hosts the storage
  cannot read them. The passphrase and keys never leave the device or appear in
  logs or errors.
- Send nothing anywhere except to the user's own storage: Chrome sync and, for
  files, if switched on, the extension's own folder in their Google Drive. The
  one other request asks GitHub for the latest version and includes no user data.
- Open only `http:` and `https:` addresses received from another computer.
- Never read or sync incognito windows.
- Ask for the narrowest browser permission that works.
- Treat page titles, addresses and synced data as untrusted: insert them as text,
  never as HTML. Ship all code in the extension, none loaded remotely.

## Interface

- Use the colours in `style.css`, the line icons in `icons.js` and the system
  font. The accent colour marks what is active or the main action; red marks only
  a problem or a removal.
- A button with text is `primary` for the main action and `secondary` for any
  other; one with only an icon is `bare` and has a label.
- Rows look the same in every list. Do not reserve space for hidden buttons.
- Confirm destructive actions inline with a second click, not in a dialog.
  Reversible actions need no confirmation.
- Optional features are off by default unless most people will use them.
- Support light and dark mode, keyboard use and reduced motion, with one computer
  or many, and hundreds of tabs.
- Text lives in `extension/_locales`, never in the code. It does not end with a
  full stop.

## Repository

- Everything that ships is in `extension/`, and nothing else is.
- Update `README.md` when behaviour changes, and the pictures in `.github/images`
  when the look changes.
- Pull request titles follow Conventional Commits, at most 72 characters, with an
  optional scope: `ui`, `sync` or `storage` (where synced data is kept).
- Squash-merge with the pull request title and description as the message,
  excluding any tool-generated footer. Do not credit AI tools in commits; CI
  enforces this for the maintainer's bot account.
- Pull requests from other people wait for the maintainer's decision.
- Merging a new version in `extension/manifest.json` publishes a release. Use
  three numbers, follow SemVer, and never edit or replace a release.
- Pin GitHub Actions to a full commit SHA, and give each workflow only the
  permissions it needs.
- Never include personal data, real tabs or browsing history. Use `example.com`
  in examples.

## Decisions

Settled decisions and their rationale. Do not revisit them without new information.

- Data is kept in Chrome sync, not in a GitHub gist: a gist token grants
  access to every gist in the account, whereas Chrome sync requires no token or
  additional account.
- The interface is in English only, until the maintainer asks for another
  language: the copy still changes often, which makes translations costly to maintain.
