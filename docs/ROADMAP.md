# ATLAS Roadmap

| Milestone | Specification   | Scope                                                                                           | Status                                |
| --------- | --------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------- |
| M1        | SDD-001         | Monorepo foundation, headless Engine, CLI, Electron shell, Project Registry                     | Approved (committed by the developer) |
| M2        | SDD-002         | Multi-project terminal manager, Engine host process, CLI socket, shadcn/ui                      | Approved (committed by the developer) |
| M3        | SDD-003 A       | Standalone terminals, names, groups, Git details, version display                               | Approved                              |
| M3b       | SDD-003 B       | ATLAS Sessions: lifecycle, tasks, events, execution profiles                                    | Implemented — awaiting approval       |
| M4a       | SDD-004 A       | Git workflow: Git view, staging, diff, Conventional Commits, push/pull/fetch, branches          | Implemented — awaiting approval       |
| M4b       | SDD-004 B       | Claude Code and Codex execution through ATLAS Sessions                                          | Not started (needs its own plan)      |
| M5a       | SDD-005 A1      | Shared Context: memory, tasks, decisions, handoffs, managed Claude/Codex sessions in terminals  | Implemented — awaiting approval       |
| M5b       | SDD-005 A2–C    | AI Team leader and plan (PLAN-066), parallel teams in worktrees (PLAN-067); capture not started | Partially implemented                 |
| M6a       | SDD-006 A       | Context retrieval: ranking, budgets, freshness, deduplication, cache, health, preview           | Implemented — awaiting approval       |
| M6b       | SDD-006 B       | Skills Hub: registry, discovery, compatibility, activation, versioning, UI                      | Implemented — awaiting approval       |
| M6c       | SDD-006 C       | Execution packages, role-specific preparation, provider switching (after SDD-004 B, SDD-005 B)  | Not started (blocked)                 |
| M7a       | SDD-007 A       | Preflight: local checks, package scripts, GitHub Actions through act, history, authorization    | Implemented — awaiting approval       |
| M7b       | SDD-007 B       | Quality gates: commit/push/merge policies, fingerprints, stale results, overrides, hooks        | Not started (after A is validated)    |
| M7c       | SDD-007 C       | AI-assisted correction loop, budgets, isolated worktrees, delivery reports                      | Not started (after B)                 |
| M8a       | SDD-008 A       | Multi-account management: authentication, permissions, selection per session and agent          | Not started (minimal profiles in B)   |
| M8b       | SDD-008 B       | Usage and limits: provider limit windows, daily and weekly history, account profiles            | Implemented — awaiting approval       |
| M8c       | SDD-008 C       | Intelligence Router: policies, limit-aware routing, authorized fallback                         | Not started (after A and B)           |
| M9a       | SDD-009 A       | Notification center: bell, history, toasts, Git and Preflight events, background commits        | Implemented — awaiting approval       |
| M9b       | SDD-009 B       | Native notifications, priorities, grouping (PLAN-065); agent events wait for SDD-004 B          | Implemented — awaiting approval       |
| M9c       | SDD-009 C       | Notification preferences, per-project overrides, Quiet Mode, configurable retention             | Not started (after B)                 |
| M10a      | SDD-010 A       | Project Hub: Markdown notes per project, folder or global; search, pin, archive, links          | Implemented — awaiting approval       |
| M10b      | SDD-010 B       | Local task manager: TODO lists, board, checklists, sessions, Git links, AI delegation           | Not started (after A is validated)    |
| M10c      | SDD-010 C       | Multiple Jira Cloud connections, mappings, read-only sync, issues as session objectives         | Not started (after B)                 |
| M11a      | SDD-011 A       | Code editor: Monaco, explorer, tabs, safe saves, external changes, layout, terminal             | Implemented — awaiting approval       |
| M11b      | SDD-011 B       | Git decorations, diff, conflicts, search, command palette, language servers                     | Not started (after A is validated)    |
| M11c      | SDD-011 C       | Editor context for AI, AI change preview, Preflight from the editor, handoff                    | Not started (after B)                 |
| M12a      | SDD-012 A       | Background jobs: SQLite queue, limits, cancel, progress, logs, Operations Center, indicator     | Implemented — awaiting approval       |
| M12b      | SDD-012 B       | Scheduling: once, delay, interval; missed-run and overlap policies; recovery; retry policies    | Not started (after A is validated)    |
| M12c      | SDD-012 C       | Preflight, Git, agent, account, Hub and Shared Context integrations; extension point            | Not started (after B)                 |
| M13a      | SDD-013 A       | Container Manager: Docker detection, contexts, containers, logs, usage, shell, creation         | Implemented — awaiting approval       |
| M13b      | SDD-013 B       | Images (pull, build, update), networks and topology, volumes; background jobs and notifications | Not started (after A is validated)    |
| M13c      | SDD-013 C       | Compose discovery and lifecycle, project integration, startup and shutdown, AI diagnostics      | Not started (after B)                 |
| M14a      | SDD-014 A       | API Workbench: Engine HTTP client, request editor, responses, cookies, collections, history     | Implemented — awaiting approval       |
| M14b      | SDD-014 B       | Environments and variables, secure secrets, authentication and OAuth, import/export, snippets   | Not started (after A is validated)    |
| M14c      | SDD-014 C       | Assertions, collection runner, background runs, Docker and Project Hub links, optional AI       | Not started (after B)                 |
| M15a      | SDD-015 A       | Extensions Hub: Open VSX, safe installs, themes, icons, grammars, snippets, language settings   | Implemented — awaiting approval       |
| M15b      | SDD-015 B       | Extension Host, VS Code API subset, commands, language providers, permissions and trust         | Not started (after A is validated)    |
| M15c      | SDD-015 C       | Updates and rollback, project profiles, language servers, formatters, jobs and notifications    | Not started (after B)                 |
| M16a      | SDD-016 T01     | Debugger foundation: DAP contracts, transport, Engine session manager, fixture adapter tests    | Implemented — awaiting approval       |
| M16b      | SDD-016 next    | Adapters, launch configurations, breakpoints, call stack, variables, console in Monaco          | Not started (needs its own plan)      |
| M24a      | SDD-024 T01     | Per-project Git monitoring, stored Git snapshots, project badges and manual refresh             | Implemented — awaiting approval       |
| M24b      | SDD-024 T02     | Pending Push sidebar: unpushed commits per project, details, Load more, push with confirmation  | Implemented — awaiting approval       |
| M24c      | SDD-024 T03     | Git identity: global and per-project user.name/user.email with their effective source           | Implemented — awaiting approval       |
| M24d      | SDD-024 T04 A   | Pull Request Center A: remotes, SSH aliases, GitHub/Bitbucket accounts, encrypted tokens        | Implemented — awaiting approval       |
| M24e      | SDD-024 T04 B   | Pull Request Center B: open pull requests grouped for the account, filters, on-demand refresh   | Implemented — awaiting approval       |
| M24f      | SDD-024 T04 C+D | Pull Request Center C, D: opt-in automatic refresh with back-off, review request notifications  | Implemented — awaiting approval       |
| M25a      | SDD-025 T01     | Non-blocking background operations: push, pull and fetch as GIT jobs, View in Operations        | Implemented — awaiting approval       |
| M25b      | SDD-025 T02     | Task execution: run a task with Claude Code or Codex in a new or existing terminal, history     | Implemented — awaiting approval       |
| M25c      | SDD-025 T02 C   | ATLAS team execution of a task (sequential minimal integration in SDD-026 T02)                  | Implemented — awaiting approval       |
| M25d      | SDD-025 T03     | Quick commands in all projects or in selected ones; migration from prioritized/hidden/enabled   | Implemented — awaiting approval       |
| M27a      | SDD-027         | App Builds: EAS builds of Expo apps, following, QR, download, checklist before the stores       | Implemented — awaiting approval       |
| M26a      | SDD-026 T01 A   | AI project audit: read-only Claude Code/Codex runs as jobs, validated structured findings       | Implemented — awaiting approval       |
| M26b      | SDD-026 T01 B   | Findings review, filters, decision memory, tasks from findings, Hub workflow steps (PLAN-056)   | Implemented — awaiting approval       |
| M26c      | SDD-026 T01 C   | Approved findings → tasks, idempotent bulk creation, Task Execution Hub integration (PLAN-056)  | Implemented — awaiting approval       |
| M26d      | SDD-026 T02     | Execute with ATLAS: assessment, minimal team proposal, approval, sequential members, review     | Implemented — awaiting approval       |
| M23b      | SDD-023 A02     | Terminal tab status: AI running, failed, needs attention, reviewed; explicit Mark as reviewed   | Implemented — awaiting approval       |
| M23d      | SDD-023 A04     | Terminal Actions menu: Git, project and terminal actions per pane, pinned to its terminal       | Implemented — awaiting approval       |
| M23e      | SDD-023 A05     | Upper toolbar: project selector, New menu and Quick commands for the selected project           | Implemented — awaiting approval       |
| M4        | TBD             | Agents and multi-agent orchestration                                                            | Not started                           |
| M5        | TBD             | Skills Hub and Context Engine                                                                   | Not started                           |
| M6        | PLAN-024        | Packaging and CI release pipeline (done); signing, notarization, auto-update (not started)      | Partially implemented                 |

Notes:

- Sidebar entries for Agents and Accounts exist only as disabled placeholders until their
  specifications are implemented.
- SDD-009 Milestone A includes the Git and Preflight event sources (FR-915, nominally
  Milestone B) at the developer's request (PLAN-030 Q2), so the center reports real work.
- SDD-008 Milestone B was implemented before Milestone A at the developer's request
  (PLAN-027): it brings only a minimal profile registry that Milestone A extends.
- Per SDD-003 §11, Milestone B will not begin until Milestone A is validated and approved.
- Per SDD-004 §15, Milestone B (provider execution) begins only after Milestone A is
  validated and approved, with its own plan. Candidate Git follow-ups: hunk staging, syntax
  highlighting, `pushRemote` support, AI-assisted commit suggestions (after Milestone B).
- Candidate follow-ups: live project refresh when the CLI changes the database, Windows and
  Linux CI (real PTYs), a direct MessagePort for terminal output, terminal survival across
  app restarts (a detached daemon), configurable shortcuts, light theme.
