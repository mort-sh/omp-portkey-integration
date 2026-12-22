# portkey-integration

Harness-neutral guide: Claude Code, Oh My Pi (omp), Codex and Hermes all read this file. `CLAUDE.md` imports it and
adds only Claude Code specifics.

Portkey AI gateway integrations for oh-my-pi (omp). First feature: propagate correct per-model costs through the
Portkey AI gateway.

## Tech stack

| Layer | Tool |
|-------|------|
| Runtime | Bun >=1.3.7 |
| Language | TypeScript (strict, ESNext, Bundler resolution) |
| Linter/Formatter | Biome 2.x (`check src test scripts`) |
| Type check | `tsc --noEmit` via `bun run check` |
| Test | `bun test` |
| Install | `bun run install-extension` (idempotent; edits omp's user config `~/.omp/agent/config.yml`) |
| Peer env | `@oh-my-pi/pi-coding-agent ^19` (peer, also in devDependencies) |

## Layout

```
src/
  extension.ts      # omp entry point (package.json omp.extensions): detection, provider stream hook, warm-up, /portkey
  command.ts        # /portkey: the settings panel's model of the settings file; text report without a TUI
  detect.ts         # which omp providers are Portkey-routed and hookable (pure)
  pricer.ts         # per-request (and per-listing) Portkey rate card for a model; never waits on the network
  catalog.ts        # Portkey rate cards onto omp's catalog rows, in place, once per pricing generation
  registry-hook.ts  # wraps ModelRegistry read methods + refreshRuntimeProviders (prototype, once per process)
  pricing.ts        # Portkey pricing JSON → omp ModelCost (pure; cents/token × 1e4 → USD/1M)
  slugs.ts          # gateway slug routing and slug → Portkey pricing provider (pure)
  probe.ts          # GET <gateway>/models probe for a slug's provider type / self-hosting
  store.ts          # disk caches (pricing files, slug probes): TTL, ETag, background refresh
  delegate.ts       # hand a request back to omp's built-in adapter for its api
  config.ts         # ~/.omp/agent/portkey-integration.json settings: parse, slug items, atomic save
  settings-panel.ts # the settings panel (shared byte for byte; CONTRIBUTING.md)
  type-guards.ts    # the one shared isRecord guard
scripts/
  install.ts        # bun run install-extension
  screenshots.ts    # bun run screenshots: README pictures (--check fails when they are stale)
  screenshots-capture.ts  # its child: real omp sessions against a stub gateway in a throwaway home
  release.ts        # release gate and releases: check | prepare | publish | notes (shared; CONTRIBUTING.md)
  release.test.ts   # its tests (shared)
  omp-integration.ts # real omp sessions with the installed extension, locally or --docker (shared; CONTRIBUTING.md)
  omp-integration.test.ts # its tests (shared)
  term-svg.ts       # vendored from the make-readme skill: terminal cells to framed SVG
test/
  *.test.ts         # pure logic, caches, settings; command.test.ts drives /portkey's panel in pi-tui's test terminal
  fixtures/         # trimmed excerpts of the public Portkey pricing JSON
docs/images/        # generated README pictures (do not edit by hand)
.config/release.json  # release settings: catalog name, package dir, version files, gate checks
.config/omp-integration.json  # what the omp integration checks: a priced request through a Portkey-routed provider
.github/            # CI (gate, Conventional Commits, release, omp integration + its Dockerfile), issue and pull
                    # request templates (shared)
CHANGELOG.md        # `## Unreleased`, then one section per release; the release notes
```

Cost flow: omp computes `usage.cost` from `model.cost` inside the provider adapter and never reprices recorded
messages, so the extension swaps `model.cost` in a `pi.registerProvider(name, { stream })` hook and delegates to the
built-in adapter. `message_end` and `assistant_message` cannot change usage. `/stats` (`@oh-my-pi/omp-stats`) ingests
the recorded `usage.cost` from session JSONL into `~/.omp/stats.db` and reprices only $0 rows, from omp's bundled
catalog, so the stream hook is also the only path to the dashboard. Runtime caches live in
`~/.omp/agent/portkey-integration/`.

Listing flow: `/model` and `omp models` read `model.cost` from registry rows, which omp rebuilds on every catalog
refresh and which no extension API can price (`rules` are provider-wide, `discoverModels` is built-in-only,
`oauth.modifyModels` needs OAuth). `registry-hook.ts` wraps `pi.pi.ModelRegistry.prototype`'s read methods so
`catalog.ts` prices each rebuild's rows on first read, and `refreshRuntimeProviders` so providers are decided before
`omp models` renders (it never fires `session_start`). Price changes after rows were read trigger
`reapplyModelPolicies()` so cached views rebuild.

## Commands

| Command | Purpose |
|---------|---------|
| `bun install` | Install (use `bun add <pkg>`; never hand-edit dependencies in `package.json`) |
| `bun run check` | TypeScript type check (`tsc --noEmit`) |
| `bun run lint` | `biome check src test scripts` (lint + format check) |
| `bun run fix` | `biome check --write src test scripts` |
| `bun run test` | `bun test` |
| `bun run verify` | check + lint + test. **"Done" means you ran this and it passed.** |
| `bun run install-extension` | Register extension in omp user config |
| `bun run screenshots` | Regenerate `docs/images/*.svg` (`bun scripts/screenshots.ts --check` verifies them) |
| `bun scripts/release.ts check` | The release gate: the checks in `.config/release.json` |
| `make ci` | Every CI job on the last commit; `git push` runs most of them first (CONTRIBUTING.md, "Checks") |
| `bun scripts/omp-integration.ts [--docker]` | Real omp sessions with the installed extension (`--docker`: newest omp in a container, as CI runs it daily) |
| `bun scripts/release.ts prepare <patch\|minor\|major\|x.y.z>` | Open the release pull request (`--dry-run` previews); see CONTRIBUTING.md |

## Conventions

- Bun >=1.3.7, TypeScript strict, Biome 2.x. Formatting: tabs, 120 columns, LF, double quotes, trailing commas (all),
  semicolons (always). omp does not format on write, so run `bun run fix` before `bun run verify`.
- Add dependencies only via `bun add` (never hand-edit versions in `package.json`).
- Never commit secrets, API keys, or internal gateway hostnames.
- README pictures are generated by `scripts/screenshots.ts`: regenerate them (`bun run screenshots`) whenever
  rendering, pricing or warning text changes, and never edit the SVGs by hand. They come from fixtures only (never your
  `~/.omp`, clock or network), so keep fixtures generic: no real gateway slugs, hostnames, workspaces or user names.
- Commits, pull requests, the changelog and releases follow `CONTRIBUTING.md`, shared by the four mort-sh omp
  extensions: one-line Conventional Commits with no body and no co-author trailer, pull requests with Conventional
  titles, a `## Unreleased` changelog line for every user-visible change.
- Releasing: `bun scripts/release.ts prepare <patch|minor|major|x.y.z>` opens the release pull request into `main`
  (changelog, version, gate); merging it makes CI tag `vX.Y.Z`, publish the GitHub release and start mort-mart's sync,
  which pins the release (catalog `sha` and `version`, submodule, README row and pictures; it also runs daily). Never
  tag, bump the version or move mort-mart's pin by hand.

## GitHub Actions

GitHub Actions minutes are limited, so GitHub runs the heavy checks only for a release. Yours run on this machine.

- Run `make ci` before you push. The pre-push hook (`make setup` turns it on) runs the checks too; never skip it.
- Merge with `make ship PR=<number>`, only when asked to. It checks the pull request here first.
- Never add a workflow that starts on a push, a pull request or a schedule. Add new checks to `make ci`.
- Start a hosted run only to cut a release.

## Worktrees (worktrunk)

Feature work happens in a `wt` (worktrunk) worktree, not on the primary checkout. Project hooks are in
`.config/wt.toml`: `pre-start` runs `bun install --frozen-lockfile`, `pre-commit` runs `bun run lint`, and
`pre-merge` runs check + lint + test together (`wt check` runs that gate on demand).

```bash
wt switch --create <branch> --base dev   # work there
wt merge dev                             # squash, rebase, gate, fast-forward dev
# then PR dev -> main
```

`dev -> main` pull requests are merged with a merge commit, not squashed, so the two branches stay related; feature
pull requests into `dev` are squashed. A release pull request goes from `release/vX.Y.Z` straight into `main`; after it
merges, bring it back: `git switch dev && git pull && git merge origin/main && git push`.

If `wt` stops on hook approval, stop and tell the user to run `git-wt config approvals add`. Never pass `--yes`.

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:1105d646 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.

## Agent Context Profiles

The managed Beads block is task-tracking guidance, not permission to override repository, user, or orchestrator instructions.

- **Conservative (default)**: Use `bd` for task tracking. Do not run git commits, git pushes, or Dolt remote sync unless explicitly asked. At handoff, report changed files, validation, and suggested next commands.
- **Minimal**: Keep tool instruction files as pointers to `bd prime`; use the same conservative git policy unless active instructions say otherwise.
- **Team-maintainer**: Only when the repository explicitly opts in, agents may close beads, run quality gates, commit, and push as part of session close. A current "do not commit" or "do not push" instruction still wins.

## Session Completion

This protocol applies when ending a Beads implementation workflow. It is subordinate to explicit user, repository, and orchestrator instructions.

1. **File issues for remaining work** - Create beads for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **Handle git/sync by active profile**:
   ```bash
   # Conservative/minimal/default: report status and proposed commands; wait for approval.
   git status

   # Team-maintainer opt-in only, unless current instructions forbid it:
   git pull --rebase
   git push
   git status
   ```
5. **Hand off** - Summarize changes, validation, issue status, and any blocked sync/commit/push step

**Critical rules:**
- Explicit user or orchestrator instructions override this Beads block.
- Do not commit or push without clear authority from the active profile or the current user request.
- If a required sync or push is blocked, stop and report the exact command and error.
<!-- END BEADS INTEGRATION -->

<!-- BEGIN BEADS CODEX SETUP: generated by bd setup codex -->
## Beads Issue Tracker

Use Beads (`bd`) for durable task tracking in repositories that include it. Use the `beads` skill at `.agents/skills/beads/SKILL.md` (project install) or `~/.agents/skills/beads/SKILL.md` (global install) for Beads workflow guidance, then use the `bd` CLI for issue operations.

### Quick Reference

```bash
bd ready                # Find available work
bd show <id>            # View issue details
bd update <id> --claim  # Claim work
bd close <id>           # Complete work
bd prime                # Refresh Beads context
```

### Rules

- Use `bd` for all task tracking; do not create markdown TODO lists.
- Run `bd prime` when Beads context is missing or stale. Codex 0.129.0+ can load Beads context automatically through native hooks; use `/hooks` to inspect or toggle them.
- Keep persistent project memory in Beads via `bd remember`; do not create ad hoc memory files.

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.
<!-- END BEADS CODEX SETUP -->
