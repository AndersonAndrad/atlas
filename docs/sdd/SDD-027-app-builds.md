# SDD-027 — App Builds (Expo EAS)

Status: Milestone A implemented (PLAN-069 revision 1), awaiting approval. Version 0.54.0,
schema v28.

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
