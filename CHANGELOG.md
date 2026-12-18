# Changelog

## Unreleased

## 0.2.0 - 2026-12-18

- `/portkey` opens a settings panel for `includeProviders`, `excludeProviders` and `slugProviders` (as `@slug=provider` items): pick a setting with the arrow keys, open its list with Enter, add or remove items there and reset it with `r`. Every change is saved to `~/.omp/agent/portkey-integration.json` and applies to the running session at once; hand-edited files keep working.

## 0.1.2 - 2026-12-17

- The mort-sh catalog is now called mort-mart: install with `omp plugin install omp-portkey-integration@mort-mart` after `omp plugin marketplace add mort-sh/mort-mart`.
- A Portkey model whose API key cannot be looked up (a failing key command or token refresh) no longer makes the extension's prompt hook fail; the extension carries on as if no key were set.

## 0.1.1 - 2026-12-12

- Internal release housekeeping: the extension itself is unchanged.

## 0.1.0 - 2026-12-11

Initial release.

- Every request through a Portkey-routed provider is priced at Portkey's public rate for the model it reaches, so the status bar, `/session`, subagent totals and the `/stats` dashboard add up real amounts.
- `/model`, `/switch` and `omp models --json` show the same Portkey prices instead of `free`.
- Anything it cannot price is written to omp's log as a `portkey-integration:` line, once per problem per process.
