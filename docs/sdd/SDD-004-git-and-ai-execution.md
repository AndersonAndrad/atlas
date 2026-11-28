# ATLAS — SDD-004: Git Workflow & AI Provider Execution

**Project:** ATLAS — Autonomous Task Leadership & Agent System  
**Specification:** SDD-004  
**Dependencies:** SDD-001, SDD-002, SDD-003  
**Status:** Milestone A implemented and validated (PLAN-008 revision 1) — awaiting the
developer's approval. Milestone B not started; it requires its own plan.

Part I documents the implementation of Milestone A. Part II preserves the specification as
received.

---

# Part I — Milestone A implementation (Git workspace)

## Overview

The Git workspace works in Terminal Mode: no AI, provider or session is involved. It is
available for registered projects and for any open terminal whose directory is inside a
Git repository.

| Layer                           | Responsibility                                                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/conventional-commits` | Pure TypeScript: Conventional Commits 1.0.0 validator, stricter project rules, deterministic suggestions, `CommitSuggestionProvider` port         |
| `packages/git`                  | `GitInspectionService` (moved, unchanged), porcelain parsers, `GitWorkspaceService`, `GitOperationCoordinator`, credential redaction, preferences |
| `apps/engine`                   | `createGitExecutor` (spawn, no shell), repository authorization, `git.*` RPC methods, `git-operation` events                                      |
| `apps/desktop`                  | IPC channels (validated again in main), Git view, commit/push/pull/branches dialogs, terminal context menu, ⌘⇧G, Settings section                 |

## Entry points (FR-401)

- Main sidebar → **Git**; shortcut **⌘⇧G** (Ctrl+Shift+G on Windows/Linux, View menu).
- Project details → **Git** (shown when the project directory is a repository).
- Terminal header → Git button (shown when the terminal's directory is a repository).
- Terminal context menu (right click) → **Open Git panel**.

The view lists the repositories of registered projects and open terminals (standalone
terminals included). The last selected repository is remembered.

## Repository authorization

Commits run repository hooks, so the Engine never runs Git workflow commands in a
directory chosen by a client. `git.repositories` resolves roots from registered, available
projects and from live terminals' current directories (`rev-parse --show-toplevel`).
Every `git.*` request names a `repositoryRoot`, which must be one of those roots
(`GIT_REPOSITORY_UNAVAILABLE` otherwise). On every request the Engine checks that one of the
root's sources (a project or terminal) still resolves to it — a cached, cheap check — so
removed projects and closed terminals stop authorizing their repositories immediately.
Git workflow methods are desktop-only; the CLI allow-list is unchanged.

Paths and branch names are validated twice: shape (Zod, in main and in the Engine) and
membership (a path must be listed by `git status` with changes in the requested area; a
branch must exist; new names pass `git check-ref-format --branch`, and `@{` shorthands are
rejected).

## Git execution

`createGitExecutor` spawns `git` with an argument array (never a shell), the same safe
prefix as inspection (`-c core.fsmonitor=false --no-optional-locks`), inherited `GIT_*`
variables removed, `GIT_TERMINAL_PROMPT=0` and `LC_ALL=C`. Every workflow command adds
`--literal-pathspecs`, so file names such as `:(glob)*` are literal. Diffs use
`--no-ext-diff --no-textconv`, so repository configuration cannot run programs while
reading. Commit messages are passed on standard input (`commit -F -`).

| Operation | Command                                                                                                | Lane         | Timeout |
| --------- | ------------------------------------------------------------------------------------------------------ | ------------ | ------- |
| Status    | `status --porcelain=v2 --branch -z --untracked-files=all`, `diff [--cached] --numstat -z`              | read         | 15 s    |
| Diff      | `diff [--cached] --no-color --no-ext-diff --no-textconv -M -- <path>`; untracked files read by Node    | read         | 15 s    |
| Stage     | `add -- <paths>`                                                                                       | index        | 60 s    |
| Unstage   | `restore --staged -- <paths>` (`rm --cached` without commits; both sides of a staged rename)           | index        | 60 s    |
| Commit    | `commit -F -` (hooks run; never `--no-verify`)                                                         | index        | 10 min  |
| Push      | `push --progress <remote> refs/heads/<branch>:<merge ref>` or `--set-upstream` to a chosen destination | remote       | 10 min  |
| Pull      | `pull --progress --no-edit [--no-rebase] <remote> <merge ref>` of the current branch (PLAN-061)        | index+remote | 10 min  |
| Fetch     | `fetch --progress --all`, or `fetch --progress <remote>` from Fetch from… (cancellable)                | remote       | 10 min  |
| Branches  | `for-each-ref refs/heads refs/remotes`, `switch [-c\|--track]`, `branch [-m]`                          | index        | 60 s    |

Never used: `reset --hard`, `clean`, `push --force`, branch deletion, `init`, `add -A`,
`commit -a`, `commit --only`.

## Index semantics (FR-402, FR-405)

`GitFileChange.staged` compares the index with HEAD and `unstaged` the working tree with
the index; a partially staged file has both. The Git view shows Merge conflicts,
Approved · staged, To review and To review · new files; approval stages a file and
revoking approval unstages it. "Approve all"
sends the explicit list of files of that section.

A commit commits exactly the index after applying the user's explicit selection:

- staged files are selected by default; unselecting one unstages it (`unstage`, shown as
  "will be unstaged"; as with `git restore --staged`, a staged version that differs from
  the working tree leaves the index);
- unstaged and untracked files appear only with **Include unstaged changes** and are never
  selected by default; selecting one stages it (`stage`), and the dialog lists them as
  "Will stage before committing";
- a partially staged file contributes its staged part; its working tree part is added only
  with its own **+ unstaged** choice.

**Concurrent changes (FR-408/415).** The working tree carries an `indexFingerprint`
(SHA-256 of HEAD, the current branch and the staged entries). The dialog works on the
snapshot taken when it opened and shows "Review again" when the live fingerprint changes;
the Engine re-checks the fingerprint inside the repository lock and refuses with
`GIT_INDEX_CHANGED`. Files selected for staging are protected by a separate content and
mode identity check, taken before and after the pre-commit steps and compared with what
`git add` staged; when a refusal happens after staging, the selection's paths are
restored to their state before the commit attempt (`git reset <snapshot> -- <paths>`,
including intent-to-add entries, which are marked again); if that restore fails, the user
is told that the selection remains staged.
Staged entries are listed first. When the file list is truncated, `stagedTruncated`
reports whether a staged path was left out: only then are commits refused (and the dialog
blocks them), so files the dialog did not display cannot silently enter a commit. When
only unstaged or untracked files are left out, the dialog shows an informational note and
commits stay possible; selected paths must be among the listed ones.
Git output that exceeds the output cap is an error unless the caller explicitly requests
truncation (as diffs do).

## Conventional Commits (FR-406)

`validateCommitMessage` implements the 1.0.0 grammar: `type(scope)!: description`, a blank
line before the body, footers with `Token: value` or `Token #value` (multi-line values),
`BREAKING CHANGE` / `BREAKING-CHANGE` (uppercase; `: ` separator required), case-insensitive
types and any valid type. Errors are structured messages. Project rules (Settings → Git:
allowed types, required scope, header length) can only add restrictions. The renderer
validates while typing; the Engine validates again before committing. Commit buttons stay
disabled while the message is invalid.

## Project commit checks

Project details and Git → **Commit checks…** configure Conventional Commits enforcement
(on by default) and up to five ordered shell commands. Turning enforcement off accepts
any non-empty message; this extends the original FR-406 requirement preserved in Part II.
Standalone repositories without a registered project retain enforcement and have no steps.
When multiple projects share a repository, the commit dialog selects which project's
checks apply; the Engine rejects an omitted or unrelated project selection.

`git.getProjectSettings(projectId)` and `git.setProjectSettings(projectId, settings)` are
desktop-only. The strict settings schema rejects unknown fields. Each step has a name
(1–60 characters), a single-line command (1–1,000 characters), a mode, a timeout
(5–3,600 seconds), a readiness duration (2–300 seconds), and optional readiness text
(up to 200 characters). `git.commitContext(repositoryRoot)` returns registered projects
and their settings. Commit requests carry only a project ID; the Engine resolves the
commands from stored settings.

- **Run to completion:** exit code zero passes; failures and timeouts stop the sequence.
- **Start and stop:** with readiness text, the step passes only once that text is printed
  and fails if it is not printed before the timeout. Without readiness text, the command
  must keep running for the configured readiness duration. Exiting early fails, even with
  code zero. ATLAS then terminates the process group on POSIX or requests process-tree termination
  on Windows. Commands that deliberately detach from the process tree are not contained.

Commands run in the project's directory with the user's shell and environment (`CI=1`
unless already set; login shell on macOS). They are trusted local commands with the user's
permissions, not sandboxed jobs. They see the whole working tree, including excluded
changes, and can modify files; cancelling a command does not undo those modifications.
Do not put credentials in commands or print sensitive values in their output.

Checks run before ATLAS changes staging. Failure returns `check-failed`, preserves the
index as far as ATLAS's own staging is concerned, skips remaining checks, and prevents
commit and push. Git hooks still run afterward. The Engine rechecks the index fingerprint
after all checks, and the selected files' content and mode identity before and after the
checks and against what `git add` staged. Invalid stored project settings refuse the
commit instead of silently dropping checks: `git.commitContext` marks the project with
`settingsInvalid`, as does `git.getProjectSettings` (optional field, absent when the
settings are readable); the commit dialog shows a warning and disables committing, and the
**Commit checks** form (dialog or project details) asks to save the settings again.
Invalid stored global Git preferences (`git.preferences`) also refuse commits instead of
dropping the stricter message rules: `git.getPreferences` returns the defaults with
`invalid: true` (absent when readable), Settings → Git shows "Stored Git preferences are
invalid; save to replace them.", and the commit dialog shows the same message and disables
Commit. Choosing a repository does not save `lastRepositoryRoot` while the preferences are
invalid, so they are only replaced from Settings. Running checks are
cancellable; cancellation is disabled once staging and committing start. Step statuses,
durations, exit codes and bounded failed output appear in the operation; output uses the
same credential-pattern redaction as Git diagnostics.

Settings use `application_settings` key `git.project.<projectId>` and are deleted when
the project is removed. No database migration is needed. Older builds ignore these keys;
rolling back to a build without project checks therefore stops enforcing them.

## Merge (PLAN-011)

> **Superseded by PLAN-061 (ADR-073):** Merge… runs a plain `git merge --no-edit <branch>`,
> which fast-forwards or commits the merge with Git's message; there is no manual commit
> step. Conflicts finish the operation with a warning listing the files; the merge stays in
> progress to resolve and commit, or abort. The clean working tree requirement remains.

The Git view's **Merge…** merges a local or remote-tracking branch (as of the last fetch)
into the current branch with `git merge --no-commit --no-ff`: Git prepares the merge but
does not commit it, so the user reviews it and commits manually, like running `git commit`
after a merge. `--no-ff` always prepares a merge commit, even when a fast-forward would be
possible.

- **Before**: refused while a merge or rebase is in progress, on a detached HEAD, for the
  current branch, and with uncommitted changes to tracked files (untracked files are
  allowed). A clean working tree keeps aborting safe. The dialog shows how many commits the
  branch brings (`rev-list --count HEAD..<branch>`).
- **Clean merge**: a positive message ("Merge ready — no conflicts", with the number of
  files) and **Commit merge**, which opens the commit dialog with Git's prepared message
  (`MERGE_MSG` without comment lines, exposed as `GitWorkingTree.mergeMessage`). The
  project's pre-commit steps run as for any commit. A message starting with `Merge ` is
  accepted while a merge is in progress even when Conventional Commits are enforced
  (badge "Merge commit"); outside a merge it is validated as usual.
- **Conflicts**: the operation fails with code `conflict`, listing the conflicted files and
  Git's (redacted) output, which **Copy message** copies through the main process
  (`app.copyText`, so it works without document focus). The view shows a "Merge in
  progress" banner with **Commit merge** and **Abort merge…**; commits stay blocked until
  every conflict is marked resolved.
- **Abort**: `git merge --abort` after a confirmation that conflict resolutions are lost.
- While a merge is in progress, pull, switching branches, creating a branch and switching to
  it, and starting another merge are refused.

Push and Pull buttons show the commits to push and to pull (as of the last fetch); no
number is shown without an upstream.

**Branch search (PLAN-012).** The Branches dialog has a focused search field that filters
local and remote-tracking branches by any part of the name (case-insensitive), shows
"N of M" per section and a no-match message; Escape clears the search before it closes the
dialog. The Merge dialog chooses its branch from the same kind of searchable list (arrow
keys and Enter, or a click).

## Commit suggestions (FR-407)

The deterministic strategy uses only paths and change types. It names a type only when
every selected file belongs to one unambiguous category (documentation, tests, CI,
manifests/lockfiles); otherwise the suggestion contains a `<type>` placeholder, which is
intentionally invalid so the user must choose. The scope is the common package or folder.
Suggestions are shown with their rationale and applied only by the user ("Use
suggestion", or filling an empty message on request). The `CommitSuggestionProvider` port
is where Milestone B can add an AI-assisted strategy. Suggestions can be turned off.

## Operations, feedback and concurrency (FR-414, FR-415)

`GitOperationCoordinator` serializes mutations per repository on two lanes: `index`
(index, HEAD, branches, working tree) and `remote` (network and remote-tracking refs).
Pull takes both. Read-only inspection never waits for it. Each operation has an id, kind,
repository, start/finish time, status (`queued`, `running`, `succeeded`, `failed`,
`cancelled`), throttled progress parsed from `--progress`, a summary, and an error with a
code and Git's own output. Operations are published as `git-operation` events and shown
in an **Operations side panel** (PLAN-010), opened from the Git view header or from a
terminal header's Git menu (and the terminal context menu) without leaving the Terminals
view. It lists the last ten with "Git output" on demand. The header button shows running
operations and a red dot for a failure not seen yet; in the Git view a failed fetch, pull
or push opens the panel by itself, unless a dialog (e.g. Commit & Push) already shows the
result. Only operations seen running while the view is open count, so failures from the
history never pop up. Queued operations are cancelled
immediately; running ones only when safe (fetch and pre-commit checks). Engine shutdown cancels queued and cancellable running operations, stops accepting new operations, and waits a bounded time (derived from the pre-commit step kill grace period) for operations that cannot be cancelled (commit, push) to finish. The desktop kills the Engine host only after a longer timeout derived from the same exported constants (`ENGINE_SHUTDOWN_TIMEOUT_MS`: Git wait plus terminal shutdown, plus a margin). Git runs in the Engine
host process, so Electron's main and renderer processes never block. After every mutation
the inspection cache is invalidated and a `git` event refreshes all views (terminal
headers, sidebar counters).

## Operation log and reflog (PLAN-016)

Every operation is also written to a persistent log (migration v7, tables
`git_operation_log` and `git_command_log`) when it is queued, starts and finishes; the
coordinator's journal hook never changes an operation's outcome (logging failures are only
reported in the application log). Each Git command run **inside** an operation is recorded
by a wrapper around the workspace executor (an `AsyncLocalStorage` scope set by the
coordinator): arguments, start time, duration, exit code, outcome (`succeeded`, `failed`,
`cancelled`) and the end of standard output and standard error (64 KB each, credentials
removed with the Git sanitizer, NUL bytes turned into line breaks, `truncated` when cut).
One operation stores at most about 256 KB of output; after that each further command keeps
only the last 4 KB per stream, so large status listings cannot inflate the database.
Standard input — commit messages — is never stored; pre-commit steps are kept with the
operation as before. Read-only inspection outside operations (status polling, diffs) is
not logged.

When the Engine host starts, operations left queued or running by a previous run are
closed as `cancelled` ("ATLAS stopped before the operation finished"). Retention: 90 days
and 5,000 operations by default (Settings → Git operation log; `git.operationLog` in
`application_settings`); pruning runs at start, after every 50 finished operations and
when the settings change, and removes the commands with their operation.

The **Reflog** shows `git reflog show HEAD` (latest 100; subjects sanitized, nothing
stored), i.e. HEAD changes by any tool, including `git` typed in a terminal, which ATLAS
never captures. An entry is marked **ATLAS** when a succeeded logged operation of a kind
that can produce it (commit → commit; checkout → switch or create branch; merge; pull;
reset → abort merge; branch rename) was running at that time (±1 s, reflog times have
second precision); otherwise **Outside ATLAS**. Matching is by time and kind only.

**Search and commit files (PLAN-022).** A search box filters the reflog in the Engine:
an entry matches when its reflog message (`action: message`) or the subject of the commit
it points to contains the text (any case), or its hash starts with it (4 or more hex
characters). A search reads the latest 1,000 entries (`GIT_REFLOG_SEARCH_DEPTH`) and
returns up to 100; the panel says so. Each entry is an accordion item: opening it loads
the commit's subject, body, author and changed files (`git diff-tree -r -M` against the
first parent, or against nothing for a root commit): change letter, path (`old → new` for
renames), `+added −removed` or "binary". Merge commits say they are compared with their
first parent; at most 500 files are listed; a commit that no longer exists (e.g. after
`git gc`) says so. Loaded commits are kept while the panel is open. For full diffs, use
the Git hosting platform.

The Operations side panel has three tabs: **Recent** (live, as before), **History** (the
log with kind and status filters, older pages, each operation's commands with output and
**Copy log**) and **Reflog**.

| Engine method          | Clients      | Purpose                                    |
| ---------------------- | ------------ | ------------------------------------------ |
| `git.operationLog`     | desktop, CLI | Logged operations, newest first, paginated |
| `git.operationDetails` | desktop, CLI | One operation with its Git commands        |
| `git.reflog`           | desktop, CLI | HEAD reflog of an authorized repository    |
| `git.commitFiles`      | desktop, CLI | A commit's message and changed files       |
| `git.logSettings`      | desktop      | Retention                                  |
| `git.setLogSettings`   | desktop      | Change the retention (prunes immediately)  |

```bash
atlas git log-operations [--repo <path>] [--kind <kind>] [--status <status>] [--before <time>] [-n <count>] [--json]
atlas git log-operation <id> [--json]
atlas git reflog [--repo <path>] [-n <count>] [--search <text>] [--json]
atlas git show-files <hash> [--repo <path>] [--json]
```

## Git view header (PLAN-020)

The repository name and path truncate (full values on hover); the actions always stay on
the same row at the top right, at every width: an **Actions** menu (Fetch, Fetch from…,
Pull… and Push… with their commit counts, Merge…, Cherry-pick…, Branches…, Commit
checks…) and the **Commit…** button. A spinner on Actions shows a running fetch; ahead and
behind counts stay visible in the summary line.

## Cherry-pick (PLAN-019)

Git view → **Cherry-pick…** brings chosen commits of **another** branch (local or
remote-tracking; the current branch is never offered) into the current one, as a normal
`git cherry-pick`: one new commit per chosen commit, keeping its message and author
(optionally with "(cherry picked from commit …)", `-x`, on by default).

- The dialog lists the source branch's commits the current branch does not have (newest
  200, merges excluded, oldest first). Commits whose changes are already there (`git log
--cherry-mark`, same patch under another hash) are marked and cannot be chosen.
- Commits are applied in the source branch's order, whatever the order of selection.
- Requires a branch (not detached HEAD), no other operation in progress and no tracked
  changes (as merge), so aborting is always safe.
- Picked commits keep their original messages: the project's commit checks and
  Conventional Commits rules do not run for them (the dialog says which chosen messages
  are not conventional). Git hooks run with the commit environment of PLAN-018.
- When Git stops (conflicts, or a commit whose changes are already there and would be
  empty), the operation names the commit, the conflicted files and how many commits
  follow. The banner offers **Continue** (after every conflict is marked resolved; commits
  with the original message, no editor), **Skip this commit** and **Abort cherry-pick…**
  (confirmation; `git cherry-pick --abort` restores the branch, including commits already
  applied by that cherry-pick).
- Operations `cherry-pick`, `continue-cherry-pick`, `skip-cherry-pick` and
  `abort-cherry-pick` appear in Operations and the operation log.

Engine methods: `git.cherryPickPreview`, `git.cherryPick`, `git.continueCherryPick`,
`git.skipCherryPick`, `git.abortCherryPick` (desktop only).

## Commit environment (PLAN-018)

Commit checks and Git hooks (pre-commit, commit-msg, pre-push) see what a new terminal
would see **now**: before each commit (and each push, or once for Commit & Push) the
Engine starts the user's `$SHELL -i -l` without a controlling terminal, in the repository,
from the same base environment as a new ATLAS terminal, and reads its environment (`env
-0` after a marker, so anything the start-up files print is ignored). Nothing is cached,
so profile changes apply to the next commit. Git's safety settings (no inherited `GIT_*`,
no prompts, `LC_ALL=C`) are applied on top for Git commands.

`NODE_ENV` and `NODE_ENV_ELECTRON_VITE` set by ATLAS's own development tooling (`pnpm dev`)
are never passed to terminals, checks or Git; a `NODE_ENV` set in the user's profile is
kept. If the shell cannot be read within 8 s, ATLAS's environment (also without those
variables) is used and the operation summary ends with "your shell's environment could not
be read; ATLAS's was used". Variables are never logged.

## Commit improvements (PLAN-068)

Approved 2026-11-28 by Anderson Andrade, PLAN-068 revision 1, with the recommendations for
Q3–Q5. Version 0.53.0.

- **Approve all:** one action over the review list stages every changed and new file to
  review; the per-section actions remain.
- **Include all** in the commit dialog selects every committable file, unstaged and untracked
  ones included (Q4); they are staged when the commit runs, as a single selection is.
- **Amend** (`git commit --amend --no-edit`): the selection joins the last commit, which keeps
  its message; the commit checks run as for any commit. Refused without a commit or while a
  merge or cherry-pick is in progress. When the upstream already contains HEAD
  (`git merge-base --is-ancestor HEAD @{upstream}`), amending needs `confirmAmendPushed` and
  Amend & Push is refused: the rewritten commit would need a force push, which ATLAS never
  does (Q3). The commit context reports `lastCommit` (subject, pushed).
- **Message drafts:** a typed message is kept per repository in the window's memory: closing
  the dialog or leaving the Git view keeps it; a started commit clears it (a failed one gives
  it back); closing ATLAS discards it.
- **Run now** in the commit checks settings runs one step as typed, before saving (Q5),
  through the same runner as a commit: the project folder, a new terminal's environment, the
  step's mode and limits. It reports passed, failed or stopped, the reason, the duration and
  the end of the output with credentials masked, and can be stopped
  (`git.runPreCommitStep`, `git.cancelPreCommitStep`; desktop only).
- Tests: `apps/engine/tests/git-amend.test.ts` (real Git: no commit, kept message, pushed
  confirmation, no push), `apps/engine/tests/processes.test.ts` (run by hand, masking, stop,
  CLI refusal), `apps/desktop/tests/commit-drafts.test.ts`, `tests/e2e/git.spec.ts`.

## Errors and security log (FR-408–FR-412)

Expected Git failures are reported on the operation, not thrown: `authentication`,
`network`, `rejected`, `conflict`, `no-upstream`, `identity-missing`, `nothing-to-commit`,
`hook-or-command-failed`, `check-failed`, `locked`, `timeout`, `unavailable`. Their output
is the real Git output with credentials removed and limited to 8 KB. Redaction covers
`user:password@` / `token@` in URLs, token-like query parameters, and values of keys in
which `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `PWD`, `PASS`, `CREDENTIALS`, `API_KEY`,
`PRIVATE_KEY`, `ACCESS_KEY` or `AUTH` is a whole key-name segment (e.g. `GITHUB_TOKEN`,
`AWS_SECRET_ACCESS_KEY`, `NPM_AUTH_TOKEN`, `_authToken`, `DB_PASS`; `max_tokens`, `oauth`,
`passed` or `bypass` are not matched). Booleans and switches (`token: true`,
`auth: enabled`) are not redacted; small numbers (`auth: 5 passed`) are kept only after
keys that are not password-like, so `password: 1234` or `pwd=1234` are redacted. A
redacted tail starts after the first line break (`\n` or `\r`). It also covers
any `Authorization` scheme, cookies, known token prefixes, PEM private keys, and
`--password` / `--token` flags. Logs record the kind, failure code and exit code only.
Validation problems (`VALIDATION_FAILED` with issues, `GIT_INDEX_CHANGED`,
`GIT_NO_UPSTREAM`, `GIT_REPOSITORY_UNAVAILABLE`) are request errors. A commit that fails
after staging the selection says that the selection remains staged.

- **Commit & Push**: the commit result and the push result are separate operations. Push
  preconditions (upstream or destination) are validated before committing; a push failure
  after a successful commit is reported as a push failure while the commit hash is
  returned and the commit is kept. Without an upstream the dialog asks for a remote and a
  branch name (default: the current branch) before anything runs.
- **Push**: shows `branch → upstream` and the commits to push (as of the last fetch).
- **Pull** (PLAN-061): a plain `git pull <remote> <branch>` of the current branch from its
  upstream, or from `origin/<branch>` when it has none. Without `pull.rebase`,
  `branch.<name>.rebase` or `pull.ff`, `--no-rebase` is added so divergent branches are
  merged instead of refused; otherwise the configuration applies. The dialog shows
  `source → branch`, the commits to pull and a warning for local changes. Conflicts finish
  the pull with a warning listing the files (not a failure); nothing is aborted or resolved
  automatically. A pull is refused while a merge or rebase is in progress.
- **Fetch** (PLAN-061): `git fetch --all`, or one remote from Fetch from…; progress,
  cancellable; never touches the working tree. The last fetch time comes from `FETCH_HEAD`.
- **Branches**: local branches (current, upstream, ahead/behind, gone), remote-tracking
  branches (check out creates a tracking branch), create (optionally from a branch and
  switching), switch (warns about uncommitted changes; Git refuses to overwrite them),
  rename, copy name. No deletion.

Authentication relies on the user's Git setup (credential helpers such as the macOS
Keychain, or ssh-agent). ATLAS cannot answer password prompts and never stores Git
credentials.

## Persistence (§9)

No migration: `application_settings` key `git.preferences` stores `commitTypes`,
`requireScope`, `headerMaxLength`, `suggestions` (`deterministic` or `off`) and
`lastRepositoryRoot`. The live operation list is kept in memory (last 100); since PLAN-016
operations and their commands are also persisted (migration v7, see "Operation log and
reflog"). A database migrated to v7 cannot be opened by ATLAS 0.10.0 or older.

## Tests

- `packages/conventional-commits`: specification examples, invalid messages, project
  rules, deterministic suggestions.
- `packages/git/tests/porcelain.test.ts`: per-file status, numstat, refs, remotes,
  progress parsing and credential redaction; `packages/git/tests/coordinator.test.ts`:
  coordinator lanes, queueing, cancellation, failures and history.
- `packages/git/tests/sanitize.test.ts`: credential redaction by key-name segment
  (including `pwd`, `pass` as a whole segment and `credentials`), numeric values redacted
  after password-like keys, provider prefixes, flags and headers, plain values that stay
  visible, `\r` as a line break in tails, and linear-time patterns.
- `packages/git/tests/preferences.test.ts`: global preferences and project commit
  settings, defaults, and invalid stored values refusing commits.
- `apps/engine/tests/git-executor.test.ts`: the spawn-based Git executor fails instead of
  truncating output over the hard limit, truncates only when asked and never reports a cut
  output as exit code 0.
- `apps/engine/tests/git-porcelain.test.ts`: `parseStatusV2` (branch headers) and
  `parseBranches` used by inspection.
- `apps/engine/tests/pre-commit-runner.test.ts` (POSIX): run-to-completion pass, failure
  and timeout; start steps that keep running, print the readiness text, exit early (also
  with code zero) or never print it; cancellation; missing shell; descendants stopped,
  including ones that ignore SIGTERM.
- `apps/engine/tests/git-workspace.test.ts`: real repositories and bare remotes in
  temporary directories — status mapping, diffs (partial staging, untracked, binary,
  truncated, symbolic links not followed), staging (literal pathspecs, renames, unborn
  HEAD), commits (partial staging preserved, explicit selection, invalid messages, changed
  index, project rules, failing and passing hooks, missing identity, empty commit),
  Commit & Push, rejected push, explicit upstream, fetch/pull fast-forward, divergent pull,
  merge conflicts, network failure without credential leaks, branch create/switch/rename,
  refusal to overwrite local changes, serialized mutations; selection restore after a
  refused commit (exclusions restored when a selected new file is deleted before staging,
  intent-to-add entries kept, unborn HEAD, restore failure reported as still staged).
- `apps/desktop/tests/ipc.test.ts`: repositories outside projects and terminals are
  refused; invalid paths and unknown fields rejected; operations emitted as events;
  unreadable stored preferences and project settings flagged (`invalid`,
  `settingsInvalid`) until saved again.
- `apps/desktop/tests/engine-client.test.ts`: the Engine host is killed only after a stop
  timeout clearly longer than the Engine's graceful shutdown (Git wait plus terminals).
- `apps/desktop/tests/git-review.test.ts`: review progress, next file to review, and
  commit step drafts (validation messages by visible label, reordering).
- `apps/desktop/tests/git-commit.test.ts`: the preferences save queue (order, failures,
  latest save wins), matching the submitted commit operation, start steps with a ready
  text, and keeping form keys after saving commit checks.
- `tests/e2e/git.spec.ts`: commit with validation then Commit & Push to a bare remote;
  explicit inclusion of unstaged files, suggestion and a failing hook with Git output;
  fetch, behind count, fast-forward pull and branch create/switch; entry from standalone
  terminals, the context menu and the shortcut; stricter rules from Settings; no
  horizontal overflow from 380 px to 1440 px; commit checks persisted, blocking and
  reordered; committing blocked until the commit checks load, then Retry; a push failure
  shown after a kept commit; the note for unlisted unstaged/untracked files while
  committing listed staged files; invalid stored commit checks and invalid stored global
  Git preferences refusing commits until saved again.

Operation log (PLAN-016):

- `packages/git/tests/operation-log.test.ts`: commands recorded only inside operations,
  standard input never stored, NUL output, sanitized arguments and output, failed and
  cancelled commands, truncation, journal on status changes only and journal failures not
  failing operations, paging, details, reflog attribution by time and kind (a terminal
  commit during staging stays "outside"), retention settings and pruning, reflog parsing.
- `packages/persistence/tests/git-operation-log.test.ts`: upsert, filters, commands,
  time windows, closing unfinished operations, pruning by age and count with commands.
- `apps/engine/tests/git-operation-log.test.ts` (real Git): operations and commands kept
  across restarts, reflog with terminal and ATLAS changes, unauthorized repository refused,
  unfinished operations closed and old ones pruned at start, retention settings.
- `apps/desktop/tests/ipc.test.ts` and `apps/cli/tests/cli.test.ts`: log, details, reflog
  and settings validation; CLI listing and option errors.
- `tests/e2e/git.spec.ts`: History after a restart with the commands and Copy log, Reflog
  marking a terminal commit "Outside ATLAS", retention in Settings.

## Known limitations

- File-level staging only; hunk-level staging is deferred (allowed by FR-405).
- No syntax highlighting in the diff viewer (added/removed lines are colored); diffs are
  limited to 512 KB and 5,000 lines.
- Changed files listed per repository are limited to 2,000; untracked line counts are
  computed for up to 200 files of at most 1 MB.
- Password and passphrase prompts cannot be answered; configure a credential helper or
  ssh-agent. Real authenticated remotes (e.g. GitHub) were not exercised in automated
  tests; network behavior was verified against local bare remotes and an unreachable URL.
- Push uses the branch's upstream (`branch.<name>.remote` / `.merge`); `pushRemote` and
  `remote.pushDefault` are not applied.
- Commit environment (PLAN-018): checks and hooks get the environment of a new terminal,
  read for every commit by starting the user's shell as an interactive login shell. Shells
  whose start-up files take more than 8 s (or wait for input) fall back to ATLAS's own
  environment, and the commit result says so. Windows uses ATLAS's environment.
  Hooks of other operations (e.g. `post-merge` on pull, `post-checkout` on switching
  branches) keep ATLAS's environment, without the development `NODE_ENV`.
- Minimum Git version: 2.23 (`git restore`, `git switch`); verified with Git 2.55.
- AI-assisted suggestions (FR-407 Strategy B) wait for Milestone B.
- Operation log (PLAN-016): the log is stored unencrypted in the local database and holds
  file names, branch names and Git output (credentials removed by pattern; a secret in an
  unrecognized format could remain). Reflog attribution is a time-and-kind heuristic: a
  terminal change of the same kind in the same second as an ATLAS operation is marked
  ATLAS. Changes outside ATLAS that do not move HEAD (e.g. `git add` in a terminal) are
  not visible anywhere.

---

# Part II — Specification as received

## 1. Objective

Extend ATLAS with two major capabilities:

- **Milestone A:** A fully functional Git workflow inspired by Warp, including Conventional Commits.
- **Milestone B:** Real Claude Code and Codex CLI execution through independent ATLAS Sessions.

The application must remain fully usable as a traditional terminal manager without AI accounts, providers, or orchestration.

Do not rebuild existing modules unnecessarily.

Inspect the actual repository and preserve established architecture, conventions, and functionality.

## 2. Fundamental Product Rule

ATLAS supports two independent usage patterns.

**Terminal Mode**

- Normal interactive terminals.
- Terminal groups and tabs.
- Multiple projects.
- Git repository inspection.
- Git operations.
- Conventional Commit validation.
- Manual commit messages.
- No AI required.

**ATLAS Mode**

- Everything available in Terminal Mode.
- AI-powered task execution.
- Claude Code and Codex integrations.
- Persistent execution sessions.
- Supervised execution.
- Agent activity and result reporting.

AI execution must be opt-in.

Never automatically invoke an AI provider merely because a terminal, project, or Git panel is opened.

---

# MILESTONE A — GIT WORKSPACE

## 3. Git Workspace Interface

### FR-401 — Git Panel

Implement a Git management interface accessible from:

- Main sidebar.
- Project Details.
- Terminal header.
- Terminal context menu.
- Keyboard shortcut.

The panel must display:

- Repository name and path.
- Current branch.
- Git identity.
- Working tree status.
- Staged changes.
- Unstaged changes.
- Untracked files.
- Ahead and behind counts.
- Configured upstream.
- Last fetch information when available.

Support standalone terminals located inside Git repositories.

A registered ATLAS project is not required.

If the directory is not a Git repository, show an informative empty state.

### FR-402 — File Selection

Allow users to:

- View changed files.
- Select files for commit.
- Stage individual files.
- Unstage individual files.
- Stage all files.
- Unstage all files.
- Inspect file diffs.
- View file change types.
- Refresh repository status.

Support:

- Added files.
- Modified files.
- Deleted files.
- Renamed files.
- Untracked files.

Use Git index semantics correctly.

Do not confuse staged and unstaged changes.

### FR-403 — Diff Viewer

Implement a read-only diff viewer.

Display:

- File path.
- Change type.
- Added and removed lines.
- Unified diff.
- Syntax highlighting where practical.

Support large files gracefully.

Do not load unlimited diffs into memory.

Handle binary files and unsupported diff formats without crashing.

### FR-404 — Commit Dialog

Create a commit dialog inspired by the supplied Warp reference.

Required elements:

- Current branch.
- Selected file count.
- Changed file list.
- Added and removed line statistics.
- Staged/unstaged indicators.
- Commit message editor.
- Conventional Commit validation.
- Commit action.
- Commit & Push action.
- Cancel action.

Support keyboard navigation.

Do not automatically commit every modified file.

### FR-405 — Include Unstaged Changes

Provide an explicit option to include unstaged changes.

Default behavior:

- Commit only the selected staged content.

When unstaged changes are included:

- Clearly display which changes will be staged.
- Require an explicit selection.
- Avoid staging unrelated files.

Preserve partially staged changes.

Do not implement file selection using unsafe blanket staging commands.

For the initial implementation, file-level staging is sufficient.

Hunk-level staging may be deferred.

### FR-406 — Conventional Commits

All commits created through the ATLAS Git UI must comply with Conventional Commits 1.0.0.

Official specification:

https://www.conventionalcommits.org/en/v1.0.0/

Supported format:

`<type>[optional scope][!]: <description>`

Optional body and footer sections must also be supported.

Recommended commit types:

- feat
- fix
- docs
- style
- refactor
- perf
- test
- build
- ci
- chore
- revert

The validator must support any valid Conventional Commit type rather than restricting users to this recommended list.

Examples:

`feat(terminal): add terminal groups`

`fix(git): correct ahead and behind counters`

`refactor(engine): separate execution providers`

`docs: update architecture documentation`

`feat(api)!: change authentication contract`

For breaking changes, support the `!` marker and the `BREAKING CHANGE:` footer according to the specification.

The Commit button must remain disabled when the message is invalid.

Provide clear validation feedback.

Allow additional project-specific conventions without weakening the mandatory Conventional Commits format.

### FR-407 — Commit Message Suggestions

Implement a pluggable suggestion system.

Support two strategies.

**Strategy A — Deterministic**

Works without AI.

Uses:

- Selected file paths.
- Change types.
- Diff statistics.
- Available project metadata.

May propose a basic Conventional Commit message.

Must not invent functionality or claim to understand changes based only on filenames.

**Strategy B — AI-Assisted**

Optional.

Uses an available, explicitly authorized AI provider or compatible installed Skill.

The suggestion provider may analyze the selected diff and relevant repository context.

Requirements:

- Reuse existing compatible Skills when possible.
- Support user-configured suggestion providers.
- Avoid mandatory provider dependencies.
- Display generated suggestions for review.
- Never commit automatically.
- Validate the generated message.
- Never send secrets or sensitive diffs without appropriate authorization.
- Respect provider capabilities and project policies.

If no AI provider is configured, the Git workflow must remain fully functional.

AI suggestion integration may be activated after Milestone B is implemented.

### FR-408 — Commit

Implement real Git commits.

Requirements:

- Validate repository state.
- Validate selected changes.
- Validate commit message.
- Respect Git author configuration.
- Preserve Git hooks.
- Handle hook failures.
- Detect concurrent index changes.
- Report actual Git errors.
- Refresh repository status after success.

Never bypass hooks automatically.

Never claim success before Git confirms the commit.

### FR-409 — Commit & Push

Implement a combined action:

1. Validate commit message and selected changes.
2. Create the commit.
3. Confirm successful commit creation.
4. Push to the configured upstream.
5. Report the result of each operation separately.

If the commit succeeds but the push fails, preserve the commit and report the push failure.

Never automatically force push.

If no upstream is configured, offer an explicit upstream configuration flow.

Do not silently select an arbitrary remote branch.

### FR-410 — Push

Provide a standalone Push action.

Requirements:

- Display current branch.
- Display upstream destination.
- Show ahead count when available.
- Require confirmation when destination is ambiguous.
- Report authentication and network failures.
- Support ordinary push operations.

Force push is out of scope.

### FR-411 — Pull

Provide a standalone Pull action.

Requirements:

- Display the current branch and upstream.
- Detect uncommitted changes.
- Respect repository pull configuration.
- Support fast-forward-only behavior when appropriate.
- Clearly explain merge or rebase behavior before execution.
- Report conflicts.
- Preserve working tree state on failure where Git permits.

Never automatically discard local changes.

Do not silently resolve merge conflicts with AI.

### FR-412 — Fetch

Provide a standalone Fetch action.

Requirements:

- Fetch from a selected or configured remote.
- Display progress.
- Refresh ahead/behind indicators.
- Handle authentication failures.
- Handle offline operation.

Fetch must not modify the working tree.

### FR-413 — Branch Management

Add lightweight branch management.

Support:

- List local branches.
- List remote-tracking branches.
- Create branch.
- Switch branch.
- Rename local branch.
- Copy branch name.
- View current branch.
- View upstream information.

Branch deletion is optional and should require explicit confirmation if implemented.

Before switching branches, inspect uncommitted changes and warn when necessary.

Never discard changes automatically.

### FR-414 — Git Operation Feedback

Git operations must expose:

- Operation type.
- Repository.
- Start time.
- Current status.
- Progress where available.
- Completion status.
- Relevant errors.

Long-running operations must not freeze Electron.

Support cancellation where safe and technically possible.

Do not terminate Git operations in ways that risk corrupting repository state.

### FR-415 — Git Operation Concurrency

Prevent conflicting Git mutations on the same repository or worktree.

Use a repository-scoped operation coordinator.

Allow safe read-only operations concurrently.

Serialize conflicting operations such as:

- Commit.
- Checkout.
- Pull.
- Index mutation.

Detect repository changes made by external terminals or editors.

Refresh state before critical operations.

### FR-416 — Git Safety

Git operations must use safe argument-based process execution.

Never interpolate arbitrary paths into shell commands.

Do not automatically execute:

- git reset --hard
- git clean -fd
- git push --force
- destructive branch deletion
- repository reinitialization

Do not add these operations to the initial UI.

Respect Git hooks, configured credentials, and existing repository policies.

Do not store Git authentication secrets in ATLAS databases.

---

# MILESTONE B — AI PROVIDERS & EXECUTION

## 4. Objective

Implement the first real AI execution capability for ATLAS Sessions.

Users must be able to select an existing session, choose an available provider, and execute a task using a real installed AI CLI.

Initial targets:

- Claude Code.
- Codex CLI.

Provider integration must not require the user to abandon normal terminal usage.

## 5. Provider Registry

### FR-417 — Provider Detection

Detect installed providers.

For each provider, report:

- Provider identifier.
- Executable availability.
- Executable path.
- Detected version.
- Supported capabilities.
- Authentication readiness when reliably detectable.
- Relevant platform limitations.

Do not claim that an executable is authenticated merely because it exists.

Support custom executable paths.

Do not modify provider credentials automatically.

### FR-418 — Provider Adapters

Implement a provider-agnostic adapter contract.

Suggested interface:

```typescript
interface AgentProvider {
  id: string;

  detect(): Promise<ProviderDetection>;

  capabilities(): ProviderCapabilities;

  execute(
    input: AgentExecutionInput,
    context: AgentExecutionContext,
  ): Promise<AgentExecutionHandle>;
}
```

The execution handle must support, when available:

- Streaming output.
- Lifecycle events.
- Cancellation.
- Exit status.
- Structured result metadata.
- Usage information.

Provider-specific limitations must be documented.

Do not assume Claude Code and Codex CLI expose identical features or flags.

Consult the actual installed CLI help and supported documentation before implementing adapters.

### FR-419 — Real Execution

Allow an ATLAS Session to execute a task through a configured provider.

The execution must:

1. Validate the session.
2. Validate the workspace.
3. Validate provider availability.
4. Validate execution permissions.
5. Start the provider.
6. Stream real execution events.
7. Record execution state.
8. Capture the final result.
9. Handle errors and cancellation.
10. Persist relevant execution metadata.

Do not simulate provider output.

### FR-420 — Session Execution States

Extend the existing session state machine as needed.

Distinguish:

- READY
- STARTING
- RUNNING
- WAITING_APPROVAL
- COMPLETED
- FAILED
- CANCELLED
- INTERRUPTED

Use validated state transitions.

A session may contain multiple execution attempts.

An execution attempt must have its own identifier and lifecycle.

### FR-421 — Execution Interface

In the Electron Sessions view, provide:

- Session objective.
- Provider selection.
- Execution start action.
- Streaming output.
- Execution status.
- Stop action.
- Result summary.
- Execution history.

The user must be able to navigate away without terminating a running execution.

Closing a view must not automatically kill the provider process.

### FR-422 — Provider Terminal Integration

Where supported, expose the agent execution process through an integrated terminal or structured execution panel.

Reuse existing PTY and streaming infrastructure when appropriate.

Do not require every provider to behave like an interactive shell.

Support provider-specific execution modes through adapters.

### FR-423 — Execution Isolation

Execute agents within explicitly authorized workspaces.

For development tasks, prefer isolated Git worktrees.

Never automatically allow unrestricted modification of arbitrary directories.

The provider's native permission model must remain active.

ATLAS approval policies must not be bypassed.

### FR-424 — Supervised Execution

Implement the foundation for supervised autonomy.

The user may authorize a defined execution scope.

Sensitive operations must require explicit approval.

Examples:

- Destructive filesystem changes.
- Production deployments.
- Credential access.
- Infrastructure changes.
- Irreversible Git operations.

If an operation cannot be reliably intercepted or controlled by the selected provider integration, do not advertise it as safely supervised.

Restrict or disable unsupported execution modes.

### FR-425 — Provider Output

Capture:

- Provider identity.
- Execution identifier.
- Start and end timestamps.
- Execution status.
- Output events.
- Exit code when available.
- Result summary.
- Error information.
- Usage metrics when supported.

Never invent token usage or costs.

### FR-426 — Multiple Sessions

Support at least two independent ATLAS Sessions executing concurrently.

Sessions may belong to:

- The same project.
- Different projects.
- Standalone workspaces.

Use configurable concurrency limits.

Prevent workspace collisions.

Do not allow simultaneous agents to modify the same working tree without explicit coordination.

### FR-427 — Provider Cancellation

Support user-initiated cancellation.

Cancellation must:

- Target the correct execution.
- Avoid terminating unrelated terminals.
- Update lifecycle state.
- Release resources.
- Preserve execution history.

Document provider-specific cancellation limitations.

### FR-428 — Failure Handling

Handle:

- Missing executable.
- Unsupported CLI version.
- Authentication failure.
- Provider rate limits.
- Process crash.
- Timeout.
- Invalid workspace.
- User cancellation.
- Interrupted Engine process.

Do not retry potentially side-effecting operations automatically unless safe retry behavior is established.

### FR-429 — CLI Execution

Extend the ATLAS CLI with commands similar to:

```bash
atlas provider list
atlas provider inspect claude
atlas provider inspect codex

atlas session run <session-id> --provider claude
atlas session run <session-id> --provider codex

atlas session stop <session-id>
atlas session executions <session-id>
```

The CLI must communicate with the shared Engine.

Do not create duplicate provider processes when multiple clients observe the same session.

---

# 6. Architecture

Preserve the existing modular monorepo.

Suggested modules:

```text
packages/
├── git/
│   ├── domain/
│   ├── application/
│   ├── infrastructure/
│   └── contracts/
│
├── conventional-commits/
│   ├── validator/
│   └── suggestions/
│
├── providers/
│   ├── contracts/
│   ├── claude/
│   └── codex/
│
├── execution/
│   ├── lifecycle/
│   ├── runtime/
│   └── events/
│
└── policies/
```

Adapt to the existing repository.

Do not create duplicate services if suitable abstractions already exist.

## 7. Git Service Contracts

Provide typed operations for:

- Inspect repository.
- Get status.
- List changes.
- Get diff.
- Stage files.
- Unstage files.
- Validate commit message.
- Suggest commit message.
- Commit.
- Push.
- Pull.
- Fetch.
- List branches.
- Create branch.
- Switch branch.

The Git Service must remain independent of Electron and AI providers.

## 8. Conventional Commit Service

Define a reusable validation service.

Example:

```typescript
interface CommitMessageValidation {
  valid: boolean;
  type?: string;
  scope?: string;
  description?: string;
  breaking: boolean;
  errors: string[];
}
```

Provide:

- Full-message validation.
- Structured error reporting.
- Optional suggestion generation.
- Configurable project-specific rules.

Prefer established parsers or validators when appropriate.

Avoid simplistic regular expressions that reject valid bodies, footers, or breaking changes.

## 9. Persistence

Persist:

- Git UI preferences.
- Commit suggestion preferences.
- Last selected repository.
- Provider configuration metadata.
- Execution attempts.
- Execution lifecycle events.
- Relevant execution results.

Do not persist:

- Plaintext provider credentials.
- Unfiltered sensitive terminal input.
- Entire model conversations by default.
- Unbounded output logs.

Use bounded retention policies.

## 10. Automated Tests

### Milestone A

Unit tests:

- Conventional Commit validation.
- Commit message parsing.
- Git status mapping.
- Staged and unstaged file selection.
- Branch metadata.
- Operation concurrency.
- Error handling.

Integration tests:

- Real Git repositories in temporary directories.
- Commit creation.
- Commit hooks.
- Push and pull against temporary local remotes.
- Fetch.
- Ahead and behind tracking.
- Branch creation and switching.
- Partial staging preservation.
- Concurrent repository changes.

Desktop tests:

- Commit dialog.
- File selection.
- Diff inspection.
- Commit validation.
- Commit and push.
- Git operation feedback.
- Standalone terminal Git integration.

### Milestone B

Unit tests:

- Provider capability detection.
- Adapter contracts.
- Execution state transitions.
- Cancellation.
- Permission validation.

Integration tests:

- Real provider detection.
- Streaming execution.
- Session persistence.
- Multiple concurrent sessions.
- Process interruption.
- Failure recovery.

Use mock providers for deterministic automated tests.

Additionally, verify at least one real installed provider end-to-end when credentials and access are available.

Do not report real provider integration as verified based only on mocks.

## 11. Acceptance Criteria

### Milestone A

- [ ] Git panel works with registered projects.
- [ ] Git panel works with standalone terminals.
- [ ] Changed files can be inspected and selected.
- [ ] Staging and unstaging work.
- [ ] Diff viewer works.
- [ ] Conventional Commits are validated correctly.
- [ ] Manual commit messages work without AI.
- [ ] Optional commit suggestions are supported.
- [ ] Real commits can be created.
- [ ] Commit & Push works.
- [ ] Standalone Push works.
- [ ] Pull works.
- [ ] Fetch works.
- [ ] Branch creation and switching work.
- [ ] Git errors are reported correctly.
- [ ] Conflicting Git operations are coordinated.
- [ ] Existing terminal functionality remains operational.
- [ ] Unit, integration and desktop tests pass.

### Milestone B

- [ ] Claude Code detection works.
- [ ] Codex CLI detection works.
- [ ] Provider capabilities are represented accurately.
- [ ] A real ATLAS Session can execute a task.
- [ ] Execution output streams to Electron.
- [ ] Execution lifecycle is persisted.
- [ ] Cancellation works.
- [ ] Multiple independent executions are supported.
- [ ] Workspace isolation is enforced within documented limits.
- [ ] Provider failures are handled correctly.
- [ ] CLI execution commands work.
- [ ] Normal terminals remain usable without AI.
- [ ] Relevant tests and builds pass.

## 12. Documentation

Create:

`docs/sdd/SDD-004-git-and-ai-execution.md`

Update:

- docs/ARCHITECTURE.md
- docs/ROADMAP.md
- docs/STATUS.md
- docs/DECISIONS.md

Document:

- Git operation architecture.
- Conventional Commit rules.
- Commit suggestion strategy.
- Provider adapter contracts.
- Provider limitations.
- Execution lifecycle.
- Security boundaries.
- Test results.
- Platform compatibility.

## 13. Implementation Order

### Milestone A

1. Inspect the current repository.
2. Define Git operation contracts.
3. Implement Git mutation services.
4. Implement Git operation coordination.
5. Implement Conventional Commit validation.
6. Build the Git panel and diff viewer.
7. Build the commit dialog.
8. Implement Commit and Commit & Push.
9. Implement Push, Pull and Fetch.
10. Implement branch management.
11. Add deterministic commit suggestions.
12. Run tests and validate Milestone A.

### Milestone B

1. Inspect installed Claude and Codex capabilities.
2. Define provider adapter contracts.
3. Implement provider detection.
4. Implement Claude Code adapter.
5. Implement Codex CLI adapter.
6. Connect adapters to ATLAS Sessions.
7. Implement real execution lifecycle.
8. Implement output streaming.
9. Implement cancellation and failure handling.
10. Add execution UI and CLI commands.
11. Connect optional AI commit suggestions where supported.
12. Run tests and validate Milestone B.

## 14. Strict Scope

Do not implement yet:

- Dynamic multi-agent team generation.
- Autonomous task planning.
- Intelligence Router.
- Multiple-account orchestration.
- Shared Skills Hub.
- Context Engine.
- Remote workers.
- Self-development automation.
- Automatic production deployment.

These belong to future specifications.

However, provider adapters and execution contracts must allow their later integration.

## 15. Final Instructions for Claude Code

Act as a Principal Software Architect and implementation lead.

Follow Spec-Driven Development.

First inspect the existing implementation.

Do not overwrite working architecture without justification.

Implement Milestone A completely and validate it before beginning Milestone B.

Make separate, Conventional Commit-compliant commits for each coherent implementation milestone.

Do not bypass tests or Git hooks.

Do not fabricate provider execution, token metrics, Git results, or successful tests.

Preserve the distinction between normal terminal usage and optional AI execution.

At the end, provide:

- Completed functionality.
- Architectural decisions.
- Relevant files changed.
- Test evidence.
- Build results.
- Manual verification steps.
- Known limitations.
- Remaining work.

**Expected result:** ATLAS becomes a fully functional Git-enabled terminal workspace and gains its first real Claude Code and Codex execution capabilities.
