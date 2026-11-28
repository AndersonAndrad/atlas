# SDD-027 — App Builds (Expo EAS)

Status: Milestone A implemented (PLAN-069 revision 1), awaiting approval. Version 0.54.0,
schema v28. Overview fix and account-wide mode implemented (PLAN-070, see the amendments
below), awaiting approval. Version 0.55.0, schema unchanged (v28).

Approved 2026-11-28 by Anderson Andrade ("aprovado pode seguir com os recomendados"), with the
recommendations for Q1–Q5. R1–R7 were presented but not acknowledged by ID. The request
followed how another assistant checked EAS builds by hand (`eas build --no-wait --json`,
`eas build:view --json`); ATLAS automates that flow in the desktop app.

## Decisions (Q1–Q5)

- **Q1:** a new **App Builds** entry of the main navigation, with the project chosen at its top.
- **Q2:** `eas` uses its own login (`eas login`) by default; an EXPO_TOKEN can be saved,
  encrypted.
- **Q3:** builds can be started from ATLAS, always after a confirmation.
- **Q4:** active builds are checked every 60 seconds, and only while one is active.
- **Q5:** each finished build has a validation checklist before a store release.

## The `eas` CLI

- ATLAS uses the project's `eas` (`node_modules/.bin`, from the app folder up to the project
  folder) or the one on PATH. It never runs `npx eas-cli@latest`: that would fetch an
  unreviewed version on every use, against the exact-version rule of the project.
- Without `eas`, the view explains how to add it with an exact version.
- It runs without a shell, in the app folder, with a new terminal's environment plus `CI=1`,
  `NO_COLOR=1` and `EXPO_NO_TELEMETRY=1`, a timeout (60 s for reads, 30 min for starting a
  build, which uploads the project) and an 8 MB output limit. A saved EXPO_TOKEN only reaches
  its environment.
- Answers are read tolerantly (JSON after warning lines, unknown fields ignored, invalid builds
  skipped) and bounded: text is cut and stripped of control characters; only https artifact
  links are kept; an unknown status is treated as still running. Failures show one short
  line with credentials masked; "not logged in" explains `eas login` and the token.

## Apps and builds

- **Apps:** folders with `eas.json` up to three levels below the project folder, skipping
  dependencies, VCS, output and native folders. The name comes from `app.json`
  (`expo.name`); the build profiles from `eas.json` (`build`).
- **Builds:** `eas build:list --json --non-interactive --platform all --limit 20`. Each
  build keeps platform, profile, status, version and versionCode/build number, distribution,
  commit, dates, the artifact link, the expo.dev page
  (`https://expo.dev/accounts/<account>/projects/<slug>/builds/<id>`) and the error. They are
  stored (migration v28, `app_builds`) so the list shows without network.
- **Starting:** New build chooses the platform and a profile of `eas.json`; the user confirms
  that it uses the EAS queue and credits. An `INTEGRATION` job (kind `eas-build`) runs
  `eas build --platform <p> --profile <profile> --non-interactive --no-wait --json`, stores the
  builds it reports and references them. One start per app, platform and profile at a time.
- **Following:** while builds are `NEW`, `IN_QUEUE`, `IN_PROGRESS` or `PENDING_CANCEL` (and
  younger than 48 hours), ATLAS reads each with `eas build:view <id> --json` every minute, at
  most 20 per round. When one ends it notifies once (category App build): ready to validate
  (action required, also as a system notification), failed (error) or cancelled (warning).
  Clicking opens App Builds. With nothing active, nothing runs; a restart resumes.

## Validating before the store

- **Open build page** (expo.dev, with Install and its QR code). The main process only opens
  https pages of `expo.dev`.
- **QR code** in ATLAS, drawn as SVG from `qrcode-generator` 2.0.4 (MIT, no dependencies,
  pinned), pointing at the build page (or the artifact).
- **Download:** the main process asks where to save (the window only suggests a plain file
  name); the Engine streams the artifact over https to a temporary file, then renames it,
  and reports its size and SHA-256 (2 GB and 15 minutes at most).
- **Checklist:** installed on a device, main flows tested, version checked, and a note;
  stored with the operating system user and the time. A build with every item checked shows
  **Validated**.

## Contracts

- Engine methods (desktop only): `appBuilds.overview`, `list`, `start`, `refresh`,
  `setValidation` and `download` (its path comes from the main process). Renderer bridge
  `atlas.appBuilds`, also with `openPage`, `setToken` and `removeToken`; `app-builds` event.
  Since 0.55.0: `appBuilds.overview` takes `{ projectId }` in every layer, and
  `appBuilds.accountOverview` (IPC `atlas:app-builds:account-overview`) is added; see the
  amendments below.
- Job payload `INTEGRATION` / `eas-build`; job reference `app-builds`.
- Notification category `APP_BUILD`, action `app-build`.
- The EXPO_TOKEN uses the hosting credential vault and its delivery to the Engine under the
  reserved id `EXPO_TOKEN_CREDENTIAL_ID`; it is never stored in SQLite, logged or returned.

## Tests

- `apps/engine/tests/app-builds.test.ts`: parsing (lists, single builds, warnings, invalid
  builds), mapping (page, cleaned text, https only, unknown status), version and failures,
  locating `eas` (app, project, PATH), apps and profiles, a missing CLI, listing, starting only
  known profiles after confirmation, the job, following and one notification, the checklist,
  the download with its checksum.
- `packages/persistence/tests/app-builds.test.ts`: v27 → v28, validation kept on refresh,
  active builds, cascade.
- `apps/desktop/tests/app-builds-format.test.ts`, `apps/desktop/tests/ipc.test.ts`: file
  names, expo.dev pages only, the token in the vault, the save dialog.
- `tests/e2e/app-builds.spec.ts` (fake `eas`): listing, QR, checklist, a confirmed new build.

## Known limitations

- Store submission (`eas submit`), local builds and webhooks are not part of this milestone;
  a webhook needs a public address, which a desktop app does not have.
- Artifact links expire after a while; Check now reads a fresh one.
- Tested with a fake `eas`; a manual check with the real CLI and an Expo account is pending.

## Amendment 2026-11-28 — overview contract and account-wide mode (PLAN-070)

Approved 2026-11-28 by Anderson Andrade ("yes I approve the plan"), revision 1, with the
recommendations for Q1–Q3 (no changes requested). R1–R4 were presented but not acknowledged
by ID. Design only; the sections above stay as written.

### Confirmed defect

The main process validated `appBuilds.overview` as `z.tuple([ProjectIdSchema])` and forwarded a
bare project id, while the Engine dispatcher parses `ENGINE_METHOD_PARAMS['appBuilds.overview']`
= `z.tuple([AppBuildsOverviewSchema])` (`{ projectId }`). Every call failed with
`VALIDATION_FAILED` ("Some fields are invalid"), and the view, which waits for an overview,
stayed on "Looking for Expo apps…".

### One overview input

- `AppBuildsOverviewSchema = z.strictObject({ projectId: ProjectIdSchema })` stays the only
  definition; contracts also export `type AppBuildsOverviewInput = z.input<typeof AppBuildsOverviewSchema>`.
- Main process: `appBuildsOverview` validates `z.tuple([AppBuildsOverviewSchema])` and forwards
  the object unchanged.
- Bridge (`IpcApi` and preload): `appBuilds.overview(input: AppBuildsOverviewInput)`; the view
  calls `overview({ projectId })`. Same shape as `list` and `start`.
- The result `AppBuildsOverview` is unchanged, except that its `cli` block becomes the named
  type `AppBuildsCliStatus` (same fields) and it gains `accountState` (below).

### Account-wide mode (Q1: the default view)

The view opens on the account: the `eas` CLI, the logged-in account (`eas login` session or the
saved EXPO_TOKEN) and the Expo apps of every registered, available ATLAS project, tagged with
their project. The per-project view stays available.

| Layer                                                     | Name                                                                                    |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Engine method (desktop only, not in `CLI_ENGINE_METHODS`) | `appBuilds.accountOverview`, params `z.tuple([])`                                       |
| IPC channel                                               | `IPC_CHANNELS.appBuildsAccountOverview = 'atlas:app-builds:account-overview'`, `NoArgs` |
| Bridge                                                    | `atlas.appBuilds.accountOverview(): Promise<IpcResult<AppBuildsAccountOverview>>`       |

```ts
type AppBuildsAccountState = 'LOGGED_IN' | 'NOT_LOGGED_IN' | 'UNKNOWN';

interface AppBuildsCliStatus {
  available: boolean;
  location: 'project' | 'path' | null;
  version: string | null;
  reason: string | null; // safe to show; null when available
}

interface AccountExpoApp extends ExpoApp {
  projectName: string;
}

interface AppBuildsAccountOverview {
  cli: AppBuildsCliStatus;
  account: string | null; // eas whoami, validated against /^[\w.@-]{1,100}$/
  accountState: AppBuildsAccountState; // Q3
  hasToken: boolean;
  apps: AccountExpoApp[]; // sorted by projectName, then appDir
  skippedProjects: {
    projectId: string;
    projectName: string;
    reason: 'unavailable' | 'timed-out';
  }[];
  truncated: boolean; // more than ACCOUNT_APPS_MAX apps were found
  checkedAt: string;
}
```

`accountState`: `LOGGED_IN` when `eas whoami` exits 0 with a valid name; `NOT_LOGGED_IN` when it
exits non-zero reporting no login; `UNKNOWN` otherwise (CLI missing, timeout, unreadable
answer). `AppBuildsOverview` gains the same field.

**Locating `eas` without a project:** the PATH first; otherwise the project-local `eas` of the
first listed app (`location: 'project'`). `eas --version` and `eas whoami` run in a neutral
folder owned by ATLAS (`<dataDir>/eas`, created when missing), never in a project folder. The
existing 60 s account cache (key: the `eas` file and whether a token is saved) and version cache
are reused.

**Scanning (Q2 limits):** projects come from the registered projects; an unavailable one is
listed in `skippedProjects` (`unavailable`). At most 4 projects are scanned at a time, each with
a 5 s deadline checked between folders (`timed-out` when reached; apps found so far are
dropped for that project). Depth and skipped folders are those of the per-project scan. At most
200 apps are returned (`ACCOUNT_APPS_MAX`), with `truncated: true` beyond. `--version` and
`whoami` keep their 15 s timeout.

**Errors:** a skipped project never fails the call; a missing CLI returns `cli.available: false`,
`accountState: 'UNKNOWN'` and still lists the apps (found on disk). The method throws only on
internal failures, through the existing `AtlasError` mapping with masked, short messages. Logs
record counts (projects, apps, skipped) and durations, never the token, paths outside a project
or `eas` output.

**Builds stay per app:** `eas build:list` needs a project folder, so builds are still read with
`appBuilds.list({ projectId, appDir })`, and started with `appBuilds.start`, using the selected
app's `projectId`. The existing `app-builds` event (any `projectId`) refreshes the account view.

**Privacy and security:** ATLAS does not read `~/.expo` session files and does not call the Expo
GraphQL API. The EXPO_TOKEN only reaches the `eas` process environment. Only relative `appDir`
values are returned.

### Risks (presented with revision 1)

- **R1 (Medium):** the bridge signature of `overview` changes; the call never worked, so no
  working caller breaks. The view and tests change together.
- **R2 (Low/Medium):** scanning all projects costs disk reads; bounded by concurrency 4, 5 s per
  project and 200 apps.
- **R3 (Low):** an `eas` on PATH may differ in version from a project's own; the version is
  shown, and builds still use the app's resolved `eas`.
- **R4 (Low, known limitation):** the account shown may differ from the one a project's own
  configuration uses (for example a project-level token).

### Tests to add

- Regression across the boundary: for every App Builds channel, the arguments the main process
  forwards pass `ENGINE_METHOD_PARAMS` of the called method (`apps/desktop/tests/ipc.test.ts`);
  `overview` forwards `{ projectId }`.
- Engine (`apps/engine/tests/app-builds.test.ts`): account overview with the CLI only on PATH,
  only in a project, missing; logged in / not logged in / unknown; an unavailable project; a scan
  timeout; the 200-app cap; `whoami` run in the neutral folder; the token only in the
  environment; the method refused for the `cli` scope.
- View: a failed overview shows its error instead of the loading text.

## Amendment 2026-11-28 — PLAN-070 as implemented (0.55.0)

Recorded by the documentation stage (PLAN-075 revision 1, approved 2026-11-28 by Anderson
Andrade: "approve, without STATUS.md"). It states where the code differs from the design above;
everything not listed here was built as designed.

### Engine methods and IPC channels

| Engine method               | Params                               | IPC channel                         | Bridge                                                |
| --------------------------- | ------------------------------------ | ----------------------------------- | ----------------------------------------------------- |
| `appBuilds.overview`        | `z.tuple([AppBuildsOverviewSchema])` | `atlas:app-builds:overview`         | `overview({ projectId })` (was `overview(projectId)`) |
| `appBuilds.accountOverview` | `z.tuple([])`                        | `atlas:app-builds:account-overview` | `accountOverview()` (new)                             |

Both are desktop only (not in `CLI_ENGINE_METHODS`). The main process validates each channel
with the same schema the Engine parses and forwards the input unchanged. `list`, `start`,
`refresh`, `setValidation`, `download`, `openPage`, `setToken` and `removeToken` are unchanged.

### The screen (account-first)

- App Builds opens on `accountOverview` and no longer calls `overview`; there is no separate
  per-project view. The design's "per-project view stays available" became: the app shown
  first is the first app of the project open in ATLAS, otherwise the first app; a picked app
  stays selected while it is listed.
- The header line shows where `eas` comes from (system PATH, or "project <name>"), its version
  and the account: "logged in as <name>" only when `accountState` is `LOGGED_IN`, otherwise
  "not logged in" or "account unknown", and "using the saved access token" when one is saved.
- With more than one app, the app picker groups the apps by project; apps are identified by
  project and folder, so two projects may both have `apps/mobile`.
- "Not searched: <project> (unavailable | timed out)" lists the skipped projects; "Showing the
  first 200 apps found." appears when `truncated`.
- A failed overview shows its error with **Retry** instead of staying on "Looking for Expo
  apps…"; only the newest overview or build-list request may change the screen.
- Refresh, New build and the build list use the selected app's `projectId` and `appDir`.

### Behaviour that differs from the design

- **`app-builds` event:** it reloads the selected app's stored builds when the event's
  `projectId` is that app's project. It does not re-read the account overview.
- **Failed project scan:** a scan error other than the deadline is logged as a warning (project
  id and a described error) and the project is listed as `unavailable`.
- **Unreadable folders:** a folder that cannot be read is treated as empty, so an unreadable
  project gives no apps and is not listed as skipped (known gap, reported by QA).
- **Order:** apps are sorted by project name, then project id, then app folder; skipped
  projects by name.
- **Neutral folder:** `<dataDir>/eas` is created only when an `eas` was found.
- **Log:** one info line per account overview with project, app and skipped counts,
  `truncated`, `cliAvailable`, `accountState` and the duration.

### Tests added

- `apps/engine/tests/app-builds.test.ts`: apps of several projects with an unavailable one; a
  project `eas` when none is on the PATH and apps listed without any CLI; logged in, not logged
  in and unknown, with the one-minute cache; a scan past its deadline; the 200-app cap; a
  non-Expo and an unreadable project next to an Expo one; no login through a project `eas`,
  run in the ATLAS work folder.
- `apps/desktop/tests/ipc.test.ts`: `overview` forwards `{ projectId }` and `accountOverview`
  forwards no arguments; every App Builds channel forwards arguments the Engine accepts.
- `apps/desktop/tests/app-builds-format.test.ts`: app keys, grouping by project, the app
  picked first, the account label and the skipped-projects label.
- `tests/e2e/app-builds.spec.ts`: no project selected, the account and the apps of two
  projects grouped, with a non-Expo and a deleted project; a failed overview with Retry (the
  IPC handler is stubbed, so this test does not reach the Engine).

### Not covered

- No test refuses `appBuilds.accountOverview` for the `cli` scope; the method is simply not in
  `CLI_ENGINE_METHODS`.
- No account-overview test checks that a saved EXPO_TOKEN reaches only the `eas` environment;
  it uses the same runner as the per-project calls.
- The account overview prefers an `eas` on the PATH; the e2e fake is a project `eas`, so on a
  machine with a global `eas` the account line would come from the real CLI (QA finding).
- A manual check with the real CLI and an Expo account is still pending.
