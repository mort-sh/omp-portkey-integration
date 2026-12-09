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
  extension.ts      # omp entry point (package.json omp.extensions): detection, provider stream hook, warm-up
  detect.ts         # which omp providers are Portkey-routed and hookable (pure)
  pricer.ts         # per-request Portkey rate card for a model; never waits on the network
  pricing.ts        # Portkey pricing JSON → omp ModelCost (pure; cents/token × 1e4 → USD/1M)
  slugs.ts          # gateway slug routing and slug → Portkey pricing provider (pure)
  probe.ts          # GET <gateway>/models probe for a slug's provider type / self-hosting
  store.ts          # disk caches (pricing files, slug probes): TTL, ETag, background refresh
  delegate.ts       # hand a request back to omp's built-in adapter for its api
  config.ts         # ~/.omp/agent/portkey-integration.json settings
  type-guards.ts    # the one shared isRecord guard
scripts/
  install.ts        # bun run install-extension
test/
  *.test.ts         # pure logic and caches (no ExtensionAPI wiring tests)
  fixtures/         # trimmed excerpts of the public Portkey pricing JSON
```

Cost flow: omp computes `usage.cost` from `model.cost` inside the provider adapter and never reprices recorded
messages, so the extension swaps `model.cost` in a `pi.registerProvider(name, { stream })` hook and delegates to the
built-in adapter. `message_end` and `assistant_message` cannot change usage. Runtime caches live in
`~/.omp/agent/portkey-integration/`.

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

## Conventions

- Bun >=1.3.7, TypeScript strict, Biome 2.x. Formatting: tabs, 120 columns, LF, double quotes, trailing commas (all),
  semicolons (always). omp does not format on write, so run `bun run fix` before `bun run verify`.
- Add dependencies only via `bun add` (never hand-edit versions in `package.json`).
- Never commit secrets, API keys, or internal gateway hostnames.
- Commits: one-line Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`) — no body, no
  co-author trailer.

## Worktrees (worktrunk)

Feature work happens in a `wt` (worktrunk) worktree, not on the primary checkout. Project hooks are in
`.config/wt.toml`: `pre-start` runs `bun install --frozen-lockfile`, `pre-commit` runs `bun run lint`, and
`pre-merge` runs check + lint + test together (`wt check` runs that gate on demand).

```bash
wt switch --create <branch> --base dev   # work there
wt merge dev                             # squash, rebase, gate, fast-forward dev
# then PR dev -> main
```

If `wt` stops on hook approval, stop and tell the user to run `git-wt config approvals add`. Never pass `--yes`.
