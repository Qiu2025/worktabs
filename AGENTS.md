# Working agreement for coding agents

Worktabs is an open-source Chrome extension that keeps open tabs in sync across
computers. Plain HTML, CSS and JavaScript; keep it that way.

## Before changing code

Read this file and `README.md`, then the current source, `git status` and the
recent commits. The source is the truth; do not assume an earlier plan was
carried out.

## What must stay true

- Syncing needs no manual organising: no projects to create, no bookmarks.
- The user chooses with one switch between the same tabs everywhere, and
  separate tabs with the other computers' tabs visible and openable.
- The project runs no server for its users. Each user brings their own storage,
  and a free plan must be enough.
- Any one host may be blocked on a user's network, for hours or for good. Tabs
  keep working offline and catch up later.

## Talking to the owner

- Keep it short: a few lines, in the owner's language and a user's words.
- Leave out file names, function names and test details. Those belong in the
  commit message.
- Say what changed, how it looks, and whether it is good enough to ship.
- Flag a real risk in one sentence.
- Offer choices between outcomes, not implementations.
- For anything visual, show a screenshot.

## Scope

- Make the smallest correct change that completes one visible improvement.
- No framework, build step or dependency unless the task needs one.
- No abstraction without a current use, and no large refactor mixed into a
  feature.
- Fix the root cause in the shared code, not in every caller.
- Before a choice that is costly to undo, such as where data is kept, compare
  the options by the permissions they ask of the user, privacy, cost and
  reach, and try the riskiest assumption on real computers first.
- Finish it or leave it out: no option that does nothing, no text explaining
  away odd behaviour.
- Fail loudly. If something did not sync, the user can see it.
- Decide features, design, security and UX yourself. Ask only about what cannot
  be undone, costs money, or cannot be known from the repository.
- Preserve unrelated changes in a dirty worktree.
- Update `README.md` and `README.zh-CN.md` together when behaviour or structure
  changes.
- The project is written in English: code, comments, docs, commits. Text a user
  sees lives in `extension/_locales`, in every language there, never in the
  code.
- Everything that ships is in `extension/`, and nothing else is.

## Safety of tabs and data

- Never lose tabs. Syncing must not close a tab because data is missing, stale,
  unreadable or from a failed request; only because the user closed it. Closed
  tabs stay recoverable.
- Open only `http:` and `https:` addresses received from another computer.
- Never read or sync incognito windows.
- Encrypt tabs on the device before upload. Whoever hosts the storage must not
  be able to read them.
- Keep the passphrase and keys on the device: never in synced data, logs or errors.
- Send nothing anywhere except to the storage the user chose. No analytics.
- Ask for the narrowest browser permission that works.
- Treat page titles, addresses and synced data as untrusted: insert them as
  text, never as HTML. Ship all code in the extension, none loaded remotely.

## Git

- Work on a branch from the latest `main`, named `claude/<short-topic>` or as
  the session assigns. Never push to `main` directly.
- One topic per pull request; a new topic gets its own branch. Do not stack.
- Commit, push and open the pull request when the work is ready, without
  asking. The owner has handed over the repository: once the checks pass on the
  final commit, squash-merge it yourself. Ask first about anything that cannot
  be undone or changes who can see the project. Pull requests from other people
  wait for the owner's decision.
- Commit and pull request titles follow
  [Conventional Commits](https://www.conventionalcommits.org):
  `type(scope): summary`, imperative, lower case, no full stop, at most 72
  characters. Mark a breaking change with `!` and a `BREAKING CHANGE:` footer.
  - Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`,
    `ci`, `chore`, `revert`. `style` is code formatting only; a change to how
    the interface looks is `feat` or `fix`.
  - Scopes, optional: `ui`, `sync`, `storage` (where synced data is kept).
- The body, wrapped at 72 columns, says why, then what was verified, what was
  not, and any remaining risk. A trivial change needs no body.
- A pull request description says in a few lines what changes, why, and how it
  was checked.
- The version in `extension/manifest.json` follows [SemVer](https://semver.org),
  as three numbers. Change it when `main` is worth releasing: the merge then
  publishes a release with the ZIP that users install. A release is never
  edited or replaced; fix forward.
- Pin GitHub Actions to a full commit SHA, and give each workflow only the
  permissions it needs.

## Privacy

The repository is public. Nothing private goes into code, comments, commits,
branch names, pull requests or issues: no names, email addresses, locations,
account IDs, credentials, or real tabs and browsing history. Use `example.com`
in examples. The attribution a tool adds is fine, including a `Co-Authored-By`
trailer and a link to the session.

## Verification

Always run; CI runs the same on every pull request:

```bash
npm ci --prefix tests   # once
scripts/check.sh        # syntax, sync rules, encryption, texts, two browsers
```

The browser test runs two profiles against a small imitation of Chrome sync. It
does not prove that syncing works with the real one. `SCREENSHOTS=<folder>` makes it
save pictures of the interface. The files run side by side; keep them independent.

A new behaviour gets its check in the same change, run by that script. Test
syncing with at least two separate browser profiles in a real Chromium,
including offline, conflicting and failed syncs. For a change in looks, check
light and dark. Never loosen a check to let a change through without saying
why. State exactly what was and was not tested.
