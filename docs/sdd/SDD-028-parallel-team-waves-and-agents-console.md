# SDD-028 — Parallel Team Waves, Attention and the Agents Console

Status: design approved (PLAN-076 revision 1), not implemented. Version 0.56.0, schema v28.
The Backend, Frontend, QA and Documentation stages of the AI Team implement it; each records
its outcome as a dated amendment at the end of this document.

Approved 2026-11-28 by Anderson Andrade (Git `user.name`): "approve PLAN-076 rev 1 with the
recommendations, R1 acknowledged". R1 was acknowledged by ID; R2–R5 were presented but not
acknowledged by ID.

## Decisions (Q1–Q6)

- **Q1:** when a member of a wave fails, the other members of the wave keep running; the team
  pauses once the whole wave has ended.
- **Q2:** the AI Team leader may suggest waves. ATLAS validates them and falls back to one
  member at a time when members of the same wave name the same files.
- **Q3:** "needs action" after N minutes; N defaults to 5, from 1 to 60.
- **Q4:** the console is a main view named **Agents**.
- **Q5:** at most 6 tiles stream live output at once; the others show a static snapshot.
- **Q6:** the attention notification is `ACTION_REQUIRED`, so it also reaches the system
  notifications under the existing notification preferences (SDD-009).

## Context and gaps

Today an approved team runs one member at a time (`TeamExecutionService.launch` and
`advance`, SDD-026 Task 02). Each member opens in the team's terminal group in the
Terminals view, and the user hears from a member only when it ends or fails.

| Assumed                                       | Actual state                                                                                                                               | Decision                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Several members can run at once               | `currentStage` is a single index; `continue`, `cancel`, `recover` and `notify` act on it                                                   | Optional `wave` per stage, `runningStages`, actions with an optional stage index           |
| A second screen can show a running terminal   | The Engine already fans output out to many subscribers (`terminals.attach`/`detach` per view)                                              | Reused; no new output channel                                                              |
| A second view does not disturb the first      | `attach` and `resize` set the PTY size (last writer wins); flow control pauses the PTY when **any** view has more than 1 MB unacknowledged | Size-following views that never resize the PTY; off-screen tiles detach                    |
| ATLAS knows when a member went quiet          | No last-output time is recorded for a terminal                                                                                             | The terminal service records the last output time in memory                                |
| Notifications cannot repeat for one situation | `dedupeKey` merges system notifications only within 60 s (`NOTIFICATION_GROUP_WINDOW_MS`)                                                  | One notification per attention episode, decided by the team service, plus a dedupe key     |
| The Terminals view stays mounted              | It unmounts when another view is selected; its panes detach and reattach with a snapshot                                                   | The console is another view with the same detach-on-leave rule; members never depend on it |

## A. Parallel waves

### Contract

`TeamStagePlanSchema` (approval) and `TeamStage` (stored execution) gain an optional wave:

```ts
export const TEAM_WAVE_MAX = TEAM_STAGES_MAX; // 6

// TeamStagePlanSchema
wave: z.number().int().min(1).max(TEAM_WAVE_MAX).optional(),

// TeamStage
/** Members with the same wave run at the same time (SDD-028); absent: the stage runs alone. */
wave?: number | null;
```

`ApproveTeamPlanSchema.stages` gets one more refinement: the explicit wave values are
non-decreasing in stage order, and stages of one wave are contiguous. Message: "Members of
one wave must be next to each other, in wave order."

`ExecuteTeamRequestSchema.agents[]` gains the same optional `wave`, so the AI Team screen can
pass the leader's (or the user's) grouping. `TeamPlanAgent` gains `wave: number | null`.

**Effective groups.** Stages are grouped in array order: consecutive stages with the same
explicit `wave` form one group; every stage without a wave forms a group of its own. Rows
stored before 0.57.0 have no `wave`, so each of their stages is its own group and they behave
exactly as today. A pure helper in `@atlas/context`, `teamWaves(stages): number[][]` (lists of
stage indexes, in run order), is the only place that computes the groups; the Engine and the
renderer both use it.

`TeamExecution` gains:

```ts
/**
 * Indexes of the stages of the current wave that are running or waiting (SDD-028). Absent in
 * rows stored before 0.57.0: read as `currentStage === null ? [] : [currentStage]`.
 */
runningStages?: number[];
```

`currentStage` is kept for compatibility: it is always the lowest index of the current
group (running, ended or waiting), or null when no group is current. Old renderer code that
reads only `currentStage` keeps showing a sensible member.

No migration is needed: `team_executions.data` is JSON (limit 256 KB, unchanged) and both
new fields are optional.

### Lifecycle

```text
approve → wave 1: launch every stage of the group (in index order, one after another)
            │ each member settles independently; the team stays RUNNING while any member runs
            ▼
          wave ended (no member RUNNING)
            ├─ all SUCCEEDED/SKIPPED → next wave (or PAUSED manual-advance) … → Preflight? → REVIEW_REQUIRED
            └─ any FAILED / INTERRUPTED / UNTRACKED / launch failure → PAUSED (one notification)
```

- **Launch.** `launchWave` starts the stages of a group one after another inside the existing
  `exclusive` queue (never concurrently: each launch creates a task execution and a
  terminal). A launch failure marks that stage `FAILED` with its detail and continues with
  the remaining stages of the group.
- **Settle.** `stageSettled` updates that stage only. While another member of the group is
  `RUNNING`, the team stays `RUNNING` (Q1). When none is running, the wave is decided as
  shown above. The pause reason is that of the lowest failing stage; `pauseDetail` names how
  many members need a decision when more than one does.
- **Untracked members** cannot report their end. They no longer pause the team at once: the
  stage becomes `UNTRACKED`, counts as "not running" for the wave decision, and is flagged
  by attention (section B). The wave pauses with `stage-untracked` once every other member
  ended. A group of one (every stage of an old row) therefore pauses at once, as today.
- **Handoff.** `stageObjective` receives as `previous` the stages of earlier groups only. A
  new `alongside` input lists the roles of the same group and the files their tasks name;
  the objective tells the member that these members work at the same time in the same
  folder and asks it not to change their files.
- **Evidence.** A stage's changed files and commits stay "since its AI session started". With
  parallel members, this evidence can include changes of a sibling member; the stage view
  says so for stages that ran in a group of more than one.

### User actions on one member or the whole team

`TeamContinueActionSchema` stays the enum `next | retry | skip`. The Engine method and the
IPC channel gain an optional stage index:

```ts
'ai.continueTeamExecution': z.tuple([Target, Uuid, TeamContinueActionSchema, TeamStageIndexSchema.optional()]),
export const TeamStageIndexSchema = z.number().int().min(0).max(TEAM_STAGES_MAX - 1);
```

| Action                | With a stage index                                                                                                                | Without (as today)                                                        |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `retry`               | Relaunches that stage. Allowed when it is in the current group and ended without success, while the team is PAUSED **or** RUNNING | The lowest ended, unsuccessful stage of the current group                 |
| `skip`                | Marks that stage `SKIPPED`. A **running** stage is stopped first (`runs.cancel`, Ctrl+C), then skipped                            | The lowest unsuccessful stage of the current group                        |
| `next`                | An ended (e.g. untracked) stage is taken as finished (`SUCCEEDED` is not claimed: status stays, the wave treats it as done)       | Starts the next group when every member of the current one ended          |
| `cancel` (own method) | —                                                                                                                                 | Whole team: every running member is stopped; pending stages are cancelled |
| `recover` (restart)   | —                                                                                                                                 | Whole team: every running stage becomes `INTERRUPTED`; the team pauses    |
| Preflight             | —                                                                                                                                 | Whole team, after the last group, unchanged                               |

Rules:

- An index outside the stages, or of a stage outside the current group, is refused with
  `TEAM_EXECUTION_INVALID_STATE`. The index comes from the renderer; the Engine never trusts
  it beyond these checks, and it only addresses stages of an execution already checked by
  `owned()` (project or workspace ownership, unchanged).
- After every per-stage action the wave decision runs again: retrying the last failed member
  of an otherwise successful wave sets the team back to `RUNNING`; skipping it may advance.
- With `advance: 'manual'`, a successful wave pauses with `manual-advance`, `runningStages:
[]` and `currentStage` on the first stage of the next group; `next` launches that whole
  group.

### Leader-suggested waves (Q2)

- The leader prompt (`packages/context/src/team-request.ts`) may return `"wave": <1–6>` per
  agent; the instructions ask for parallel waves only when agents change disjoint files.
- `parseTeamLeaderAnswer` keeps a wave only when it is an integer from 1 to 6. Agents are
  never reordered: they keep the leader's order, and an order that breaks the contiguity rule
  drops every wave with a warning.
- **Overlap check (R1).** When two agents of the same wave name the same file in their tasks,
  their waves are removed (each runs alone) with the warning "Agents X and Y name the same
  files, so they will run one after the other." The same check runs again in the Engine at
  approval, so a hand-edited preview cannot bypass it; there it refuses with a validation
  error naming the stages.
- The AI Team plan view (`TeamPlanView`) shows the waves as numbered groups and lets the user
  change an agent's wave with a select (1–6 or "Alone"), with the same overlap warning.
  Execute with ATLAS proposals (`proposeStages`) never suggest waves.

### Failure and recovery

| Failure                                    | Behavior                                                                          |
| ------------------------------------------ | --------------------------------------------------------------------------------- |
| One member fails, siblings still run       | Stage `FAILED`; team stays RUNNING; attention flags it; user may retry it at once |
| Every member of the wave ended, one failed | PAUSED (`stage-failed`), one notification                                         |
| A member cannot start                      | Stage `FAILED` (`launch-failed` detail); the rest of the group still starts       |
| ATLAS quits with members running           | After restart, each running stage is `INTERRUPTED`; the team pauses               |
| Two members change the same file           | Not prevented (R1); reduced by the overlap check and the objective's instruction  |
| User cancels                               | Every running member stopped with Ctrl+C; team `CANCELLED`                        |

## B. Attention ("needs action")

### Definition

A stage **needs action** when either holds for at least N minutes:

- **`quiet`:** the stage is `RUNNING` and its terminal printed nothing (no PTY output).
  Waiting for the user's input is the usual cause: AI CLIs print nothing while they wait.
- **`unseen`:** the stage ended (`SUCCEEDED`, `FAILED`, `UNTRACKED`, `INTERRUPTED`) and the
  user neither opened it nor marked its terminal reviewed since it ended.

Only stages of the **current group** (`runningStages`) of teams with an active status
(`RUNNING`, `PAUSED`, `CHECKING`) are evaluated. Members of earlier groups are never flagged,
so a team that advances automatically does not raise `unseen` for every member it left
behind; their results are reviewed with the team.

### Data

- `TerminalService` records `lastOutputAt` (in memory) per runtime when output is flushed, and
  exposes `lastOutputAt(id): Date | null`. It resets on restart; after a restart no member
  runs, so nothing is lost.
- `TeamStage` gains:

  ```ts
  /** When the user last opened this member (Agents console or Terminals), SDD-028. */
  seenAt?: string | null;
  /** Set while the member needs action; cleared when the condition ends. */
  attention?: { reason: 'quiet' | 'unseen'; since: string; notifiedAt: string | null } | null;
  ```

- **Opened** means: the user focuses or expands the member's tile in the Agents console, or
  focuses its pane in the Terminals view. The renderer calls a new Engine method
  `ai.markTeamStageSeen(target, executionId, stageIndex)`, throttled to once a minute per
  stage. **Reviewed** means the existing explicit "Mark as reviewed" of the terminal
  (`TerminalActivity.acknowledgedAt`); the team service reads it through a new
  `terminalActivity` dependency.

### Evaluation

- The `TeamExecutionService` gains `checkAttention()`, run every 30 seconds by the Engine
  (one timer, `unref`'d) and also after `stageSettled`. It goes through the same `exclusive`
  queue and saves (and publishes `team-execution`) only executions whose attention changed.
- `quiet` starts at `max(lastOutputAt, startedAt, seenAt)`; `unseen` at `max(endedAt,
seenAt)`. The condition ends on new output, on `markTeamStageSeen`, on review, on retry, or
  when the team stops being active.

### Preference (Q3)

New preference group, stored by the Engine like the notification preferences:

```ts
export const TEAM_ATTENTION_MINUTES_DEFAULT = 5;
export const TeamPreferencesSchema = z.strictObject({
  attentionMinutes: z.number().int().min(1).max(60),
});
// 'team.getPreferences': [] → TeamPreferences
// 'team.setPreferences': [TeamPreferencesSchema] → TeamPreferences
```

Settings shows it under AI Team: "Ask for attention after (minutes)". A stored value outside
the bounds is read as the default. Changing it applies at the next evaluation.

### Notification rules (Q6)

- One `ACTION_REQUIRED`, category `AGENT` notification per **attention episode**: published
  when `attention` is set and `notifiedAt` is null, then `notifiedAt` is stored. A new episode
  starts only after the condition ended (output, opened, reviewed, retried).
- `dedupeKey: team-attention:<executionId>:<stageIndex>:<runCount>` merges notifications that
  arrive close together (several quiet members at once still give separate entries in the
  center, but the system shows them grouped).
- Title "An agent needs your attention"; message "The <role> of “<task>” has printed nothing
  for N minutes." or "… ended N minutes ago and was not opened." No terminal output is ever
  put in a notification.
- The action opens the Agents console on that member: a new `NotificationActionSchema`
  variant `{ type: 'agents-console', teamExecutionId: uuid, stageIndex: 0–5 }`, an internal
  destination like the existing ones (never a command or URL). The renderer checks the team
  still exists before opening it, and falls back to the console's grid. A team pause still sends its own notification as today;
  a stage whose team is paused for it is not also notified as `unseen`.
- Restart recovery sends no attention notifications (recovered teams are paused without
  notifying, as today).

## C. The Agents console

### Navigation

- `AppView` gains `'agents'`; the Sidebar gains **Agents** (icon `Bot`), with a count badge of
  members that need action. A keyboard shortcut may be added; the sidebar entry is the
  clickable equivalent required for every shortcut.
- The AI Team view and each team's card get an "Open in Agents" button.

### Data source

- New Engine method `ai.activeTeamExecutions` → `TeamExecution[]`: every execution with an
  active status, across all projects and workspaces, desktop only (it lists the team ids and
  terminal ids the Terminals view already exposes; no new data crosses the process boundary).
  Renderer bridge `atlas.ai.activeTeamExecutions()`, IPC channel
  `atlas:ai:active-team-executions`.
- Kept current by the existing `team-execution` lifecycle event: a store in
  `renderer/src/agents/state/agent-executions.ts` loads once and merges events, like
  `terminal-activity.ts`. Executions that leave the active statuses stay listed until the
  user dismisses them, so an ended team does not vanish under the user's cursor.
- Terminal sessions come from the existing terminal store, and activity from
  `useTerminalActivity`. Project names come from the projects list.

### Layout

- A responsive grid of tiles (one column below 900 px, two up to 1600 px, three above), grouped
  by team: project, task title, worktree branch and team status as the group header.
- Each tile: role, provider and profile, stage status, attention badge (reason and minutes),
  wave number, and the member's live terminal. Filters: all, needs action, running.
- Tile actions use the per-stage contract of section A: Retry, Skip (stops a running member
  after a confirmation), "Taken as finished" (`next` with index) for untracked members; group
  actions: Continue (`next`), Cancel team (confirmation), Mark team reviewed when ended,
  "Open in Terminals" (switches to the member's tab).
- Expanding a tile shows it alone in the view; Escape returns to the grid.

### Attaching a live PTY without stealing it

The console uses `TerminalView` with a new option:

```ts
/** `drive`: today's behavior. `follow`: render at the session's size, never resize the PTY. */
sizing?: 'drive' | 'follow';
```

- **Follow** (grid tiles): the view attaches with no size (`terminals.attach` accepts
  `columns`/`rows` as optional; when absent, `applyResize` is skipped), sets xterm to the
  session's `columns × rows`, and scales the canvas down with CSS to fit the tile. It never
  calls `terminals.resize`. When the PTY is resized by a driving view, the Engine publishes the
  session (the existing `session` lifecycle event, which carries `columns` and `rows`) and
  follower views resize their xterm to match.
- **Drive** (expanded and focused tile): the same `drive` behavior as a Terminals pane. When
  the tile collapses, it switches back to follow; the next Terminals pane that attaches sets
  its own size again, as happens today when switching views.
- **Input**: a tile forwards keyboard input only while focused, through the same
  `terminals.write` path as a pane, so the user can answer a member from the console.
- **Flow control**: only visible tiles are attached. A tile scrolled out of view (an
  `IntersectionObserver`) or beyond the live limit of 6 (Q5) detaches and keeps its last
  rendered screen; when it becomes live again it reattaches and receives a fresh snapshot.
  A hidden tile therefore never holds unacknowledged output that would pause the PTY.
- **Closing the console** (switching view or closing the window) disposes the views, which
  only detaches them (`TerminalView.dispose`). Members keep running in their Terminals tabs;
  nothing in the console stops a process except the explicit Skip and Cancel actions.
- The editor's terminal panel reuses `TerminalPane` without `tabActions`; it is unaffected,
  because `sizing` defaults to `drive`.

## Security and privacy

- No new credential, authentication or authorization path. Every new Engine method is
  desktop-only and goes through the existing IPC validation (zod tuples) and ownership check
  (`owned()` for actions; `ai.activeTeamExecutions` returns only what the Terminals and AI
  Team views already show).
- Stage indexes from the renderer are validated as integers in range and against the current
  group; invalid values are refused with the existing error codes, without internal detail.
- Notifications never contain terminal output; they respect `hideContent`.
- Logs (`Team stage started`, new `Team wave ended`, `Team attention raised`) carry ids,
  indexes, roles and reasons only, never objectives, briefs or output.

## Performance

- Attention evaluation every 30 s reads only active executions (few rows) and in-memory
  terminal timestamps; it writes only on change.
- At most 6 live xterm instances in the console (Q5); others are static. Each live tile adds
  one subscriber to its PTY (a copy of the output over IPC), bounded by the same limit.

## Compatibility, rollout and rollback

- Old rows: no `wave`, `runningStages`, `seenAt` or `attention` → today's sequential
  behavior; `runningStages` is derived from `currentStage` when read.
- Old renderer code reading `currentStage` keeps working.
- `terminals.attach` with a size behaves as before; the new arguments are optional.
- Stored notifications with the new `agents-console` action are read without validation
  (only new input is parsed), so an older build lists them; its renderer ignores an action
  type it does not know.
- Rollback to a version without this SDD: rows written with waves still parse (the old
  strict object schemas apply to input, not to the stored JSON). An old build would run a
  wave sequentially from `currentStage` and ignore the other entries of `runningStages`; a
  team active during a downgrade should be cancelled first. Documented in the release notes.
- Version: the implementation bumps the minor version (0.57.0); no schema migration.

## Risks

| ID  | Severity         | Risk                                                                         | Mitigation                                                                                        | Status                   |
| --- | ---------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------ |
| R1  | High (plausible) | Members of one wave share the worktree and may change the same files at once | Overlap check (leader and Engine), the objective's "alongside" instruction, documented limitation | Acknowledged by the user |
| R2  | Medium           | Size-less `attach` changes a terminal contract used by every pane            | Optional arguments; default `drive`; tests for both modes                                         | Open                     |
| R3  | Medium           | Several running members is a new state space for the team service            | Pure `teamWaves` helper; Engine tests for each action per stage and per wave                      | Open                     |
| R4  | Low              | Attention notifications become noise                                         | One per episode, bounds on N, dedupe key                                                          | Open                     |
| R5  | Low              | Accounts used in parallel reach their limits sooner                          | Profile use is already shown in the plan preview                                                  | Open                     |

## Acceptance criteria

1. A plan without waves runs exactly as before (existing Engine tests unchanged and passing).
2. Two stages with wave 1 start together; a wave-2 stage starts only after both ended.
3. A failed member does not stop its siblings; the team pauses once the wave ended, with one
   notification.
4. Retry and skip with a stage index act on that stage only; skip on a running member stops
   it first; an index outside the current group is refused.
5. Cancel stops every running member; recovery after restart interrupts every running member.
6. Leader waves with overlapping files are removed with a warning; the Engine refuses them at
   approval.
7. A running member with no output for N minutes, or an ended member not opened for N
   minutes, shows "needs action" and sends one notification per episode.
8. N is set in Settings, defaults to 5, and is bounded 1–60.
9. The Agents view lists the active members of every project, streams at most 6 live tiles,
   never resizes a PTY from a grid tile, and closing it never stops a member.
10. A member can be answered by typing in its focused tile.

## Tests (to be written by the implementing stages)

- **Unit, `packages/context`:** `teamWaves` (no waves, mixed, contiguity), leader wave
  parsing, overlap check, objective with `alongside`.
- **Contracts:** wave and stage-index schemas, contiguity refinement, preference bounds.
- **Terminal service:** attach without size does not resize; `lastOutputAt`; resize publishes
  the session to followers.
- **Notifications:** the `agents-console` action variant parses; an unknown team falls back to
  the grid.
- **Engine:** parallel launch, wave decision (all success, one failure, untracked,
  launch failure), per-stage retry/skip/next while RUNNING and PAUSED, cancel and recover
  with several running stages, manual advance by wave, attention raise/clear/notify-once,
  `markTeamStageSeen`, `ai.activeTeamExecutions`, old rows without the new fields.
- **Renderer:** console store merge, tile live limit and detach when hidden, follow sizing,
  attention badge.
- **E2E** (fake CLI, mocked providers): a two-member wave in the Agents view, one member
  answered from its tile, attention after a shortened N, closing the view keeps members
  running.

## Known limitations

- Parallel members are not isolated from each other: they share the team's worktree (R1).
- "Quiet" cannot tell waiting-for-input from a long silent computation.
- Evidence per member may include a sibling's changes when they ran in the same wave.
- The console shows team members only, not ordinary terminals or Execute… runs.

## Amendment 2026-11-28 — Backend stage (PLAN-077 revision 1)

Approved 2026-11-28 by Anderson Andrade (Git `user.name`): "approve PLAN-077 rev 1, R6
acknowledged". Implemented in version 0.57.0; no schema migration. The Agents view, its tiles,
the `follow` sizing of `TerminalView`, the plan-view wave select and the Settings field are
left to the Frontend stage.

What was built, and where it differs from the design above:

- **Waves.** `teamWaves`, `wavesAreContiguous` and `currentWaveStages` live in
  `@atlas/contracts`, not `@atlas/context`, so the renderer can use them without the context
  package. `ApproveTeamPlanSchema` refuses waves out of order; the Engine refuses members of
  one wave whose assignments name the same files (`briefFiles`: "Files:" lines and path-like
  tokens).
- **Two new optional stage fields**, both absent in older rows: `launchError` (why a member
  could not start, safe to show; it drives the `launch-failed` pause) and `acceptedAt` (the
  user took an ended member as finished with `next`; the status stays and success is never
  claimed).
- **`next` without an index** starts the waiting members of the current wave, or takes every
  ended unsuccessful member of it as finished and advances, as before waves. `skip` without an
  index skips the lowest unsuccessful or waiting member.
- **Overlap check at approval** reads only the "Files:" lines of the assignments (the
  leader's task files), not paths mentioned in the prose, which are often files every member
  only reads.
- **Leader waves.** The JSON schema requires `wave` as `integer | null` without bounds (not
  every CLI accepts bounds in an output schema); the parser keeps 1–6 only. Waves are
  renumbered after separating overlapping agents (`normalizeWaves`), and a wave left with one
  member becomes "alone". When an AI Team request is executed, the leader's waves are checked
  again after left-out agents move their tasks. The user's grouping
  (`ExecuteTeamRequestSchema.agents[].wave`, `null` for alone, absent for the leader's wave)
  is refused when out of order or when its members name the same files, before anything
  starts.
- **Attention.** Both reasons are flagged for members of the current wave. A notification is
  sent only while the team is `RUNNING`: a paused team has already sent its pause notification.
  A member the user took as finished is never flagged. `quiet` restarts when the member is
  opened; `unseen` does not come back after the member was opened or reviewed. The 30-second
  check runs in the Engine host that owns execution; it is not also run right after a member
  ends, so a flag can appear up to 30 seconds after N minutes.
- **Pause notifications** name the member (for example "stopped: a member failed (Backend
  Engineer)") and open the terminal of that member.
- **`terminals.resize`** now publishes the `session` event when the size changes, so views
  that follow the session can match it.
- **New Engine methods** (desktop only, not in the CLI allow-list): `ai.markTeamStageSeen`,
  `ai.activeTeamExecutions`, `team.getPreferences`, `team.setPreferences`. Renderer bridge:
  `atlas.ai.markTeamStageSeen`, `activeTeamExecutions`, `teamPreferences`,
  `setTeamPreferences`; `continueTeamExecution` and `terminals.attach` gained optional
  arguments.
- **Interim renderer change:** the `agents-console` notification action opens the AI Team
  view until the Agents console exists.

Known limitation (R6, acknowledged): the Engine's overlap check reads the files named in
assignments, which are cut at 3000 characters, so a cut file list can miss an overlap. The
leader-side check sees every task file.

Validation: unit tests for contracts, context helpers, the terminal service and the team
service (waves, per-member actions, cancel and recovery, manual advance, rows without the new
fields, attention, preferences); the full suite, typecheck, lint and format pass.

## Amendment 2026-11-28 — Frontend stage (PLAN-078 revision 1)

Approved 2026-11-28 by Anderson Andrade (Git `user.name`): "approve", with the recommendations
for Q1 (version stays 0.57.0, the same unreleased version as the Backend stage) and Q2 (the
Agents entry uses the `BotMessageSquare` icon, because AI Team already uses `Bot`). R1–R6 of
PLAN-078 were presented but not acknowledged by ID. Renderer only: no Engine, contract, IPC,
schema or dependency change.

What was built, and where it differs from the design above:

- **Agents view** (`renderer/src/agents`). The store (`state/agent-executions.ts`) loads
  `ai.activeTeamExecutions` once, applies `team-execution` events, reloads after an Engine
  restart and keeps ended teams until the user removes them ("Remove from the console").
  The pure rules (`agent-console.ts`) decide the tiles: the members of the current wave, or,
  once no wave is current, every member that had a terminal.
- **Needs action** is the Engine's `attention` flag, or an unsuccessful (failed, untracked or
  interrupted) member of the current wave of a paused team that was not taken as finished.
  The sidebar count and the tile highlight use the same rule; the badge says "Quiet for N
  min", "Not opened for N min" or "Needs a decision".
- **Team title.** `TeamExecution` has no task title; the header reads it from the team's
  terminal group ("ATLAS · <task title>"), or shows "Team task" when the group was removed.
- **Follow sizing.** `TerminalView` takes `sizing: 'drive' | 'follow'`. A following view
  renders at the session's columns × rows and fits the tile by **lowering its font size**
  (down to 6 px; beyond that the edges are cut) instead of a CSS scale, so mouse selection
  stays exact. It never calls `terminals.resize` and matches the session size when the PTY is
  resized by a driving view. A maximized tile switches to `drive`; the Terminals pane sets its
  size again the next time it attaches.
- **Live limit.** At most 6 tiles stream; a tile out of the scrolled area
  (`IntersectionObserver`) or beyond the limit unmounts its pane (detach) and shows its last
  screen as text ("Paused preview · click to show live"). The focused tile is always live; a
  maximized tile is the only live one.
- **Input and opening.** Typing goes to the focused tile only. Focusing or maximizing a tile,
  or focusing a member's pane in Terminals, calls `ai.markTeamStageSeen`, at most once a
  minute per member (every 2 seconds while the member is flagged).
- **Escape** leaves a maximized tile only when the focus is outside the terminal, because AI
  CLIs use Escape; "Back to grid" is the clickable equivalent. No keyboard shortcut opens the
  view; the sidebar entry does.
- **Actions.** Tile: Retry, Skip (a confirmation when the member runs), "Taken as finished"
  (untracked members), Open in Terminals, Maximize. Team: the pause choices of the task view,
  Open in Terminals, Cancel team (confirmation), Mark reviewed, Remove from the console. The
  restart and close entries of a tile's pane open the member in Terminals, where closing asks
  first; nothing in the console stops a member except Skip and Cancel.
- **Navigation.** The `agents-console` notification action opens the console on the member;
  when the team is no longer listed it shows the grid with a notice. "Open in Agents" is on
  executed AI Team requests (the newest team of the request's task) and on active team cards
  of the task view.
- **Plan view.** Each agent has a wave select (Alone, Wave 1–6), starting from the leader's
  wave. The order rule and the same-files check (`keepAgents` and `waveOverlaps`, so files of
  left-out agents count) are shown while choosing; the user's grouping blocks "Run team" when
  it breaks either, while a leader grouping only gets a notice because the Engine separates
  it. Waves are sent only for agents the user changed.
- **Settings → AI Team:** "Ask for attention after (minutes)", whole minutes 1–60, checked
  before saving; the Engine validates again.
- The task view's team card says "Wave N — X of Y members working" and highlights every
  member of the current wave.

Known limitations: a following tile whose session is much larger than the tile is cut at the
edges once the font reaches 6 px; the static preview of a tile is plain text without colors;
the grid breakpoints (900 px, 1600 px) are those of the window, not of the content area.

Validation: unit tests for the console rules (tiles, needs action, filters, list merge, live
limit, seen throttle, labels), follow scaling, wave choices and checks, and the attention
minutes field; typecheck, lint, format and build pass. E2E is left to the QA stage.

## Amendment 2026-11-28 — QA stage (PLAN-079 revisions 1 and 2)

Revision 1 (tests only) approved 2026-11-28 by Anderson Andrade (Git `user.name`): "approve";
R1–R4 of PLAN-079 were presented but not acknowledged by ID. Revision 2 approved 2026-11-28 by
Anderson Andrade: "approve PLAN-079 rev 2, R5 acknowledged".

**Defect found and fixed (revision 2).** The Task Execution Hub refuses a run while another run
of the same task is active (`TASK_EXECUTION_ACTIVE`). Every member of a team runs the same
task, so the second member of a wave could never start: it was marked `FAILED` with "This task
is already running" and the team paused with `launch-failed`. The Engine unit tests replaced
the Hub with a stub without that rule, so they did not show it; the new E2E test did.
`TaskExecutionService.execute` now takes an Engine-only `allowActive(run)` option (like
`groupId` and `directory`, never part of a client request). The team service passes "the run
belongs to this team", so members of one team start side by side, while a run started by hand
on the same task still blocks a member (R5, acknowledged: the one-run-per-task rule changes
for team members only). The team service's test stub now applies the same rule.

**Acceptance criteria, as verified:**

1. Plans without waves: the existing team tests pass unchanged, and a 0.56.0 row continues as
   before (unit).
2. Two wave-1 members start together, with a real Engine and in the E2E test; the next wave
   starts only after both ended (unit).
3. A failed member leaves its sibling running; the team pauses once, with one notification
   (unit and E2E).
4. Retry and skip by index act on one member, while running or paused; out-of-wave and
   out-of-range indexes are refused (unit and IPC).
5. Cancel stops every running member; recovery interrupts running members and keeps untracked
   ones (unit).
6. Overlapping waves are separated by the leader and refused at approval (unit, earlier
   stages).
7. Attention: flagged exactly at N minutes (fake timers), raised on the first 30-second check
   after N, one notification per episode, a new episode after new output, a new dedupe key
   after a retry, never for cancelled teams or members taken as finished (unit). Not run end to
   end: the shortest N is 1 minute and the check runs every 30 seconds.
8. N defaults to 5, bounded 1–60, validated in Settings, the IPC layer and the Engine (unit and
   IPC).
9. The Agents view lists both members, streams them live, attaches without resizing the PTY
   (IPC), and leaving the view keeps members running (E2E). The live limit of 6 is covered by
   the console rules' unit tests.
10. Typing in a focused tile reaches that member only (E2E).

Test-only configuration: the renderer's `@/` alias was added to `vitest.config.ts` and
`tsconfig.test.json`, so renderer state modules can be unit-tested.
