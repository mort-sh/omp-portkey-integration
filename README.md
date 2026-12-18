<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/logos/SOLID/SOLID_MORT_2.png" alt="Mort sigil" width="140">
</p>

<h1 align="center">portkey-integration for omp</h1>

<p align="center">
  Portkey's per-model prices for the models you reach through a <a href="https://portkey.ai">Portkey</a> AI gateway in
  <a href="https://omp.sh">omp</a>, so recorded costs and model lists show what each request costs.
</p>

<p align="center">
  <img src="docs/images/hero.svg" alt="omp's Switch Model picker over the status bar: seven portkey-team models routed through @openai-team, @anthropic-team, @bedrock-team, @gemini-team and @vllm-team slugs, priced $2.5/10 for gpt-4o, $0.2/1.25 for gpt-5.4-nano, $15/75 for claude-opus-4-1, $2/10 for the Bedrock Claude Sonnet and $2/12 for the Gemini model, with gpt-4.5-preview and the self-hosted llama-3.3-70b still free; the status bar below shows the session's cost, $0.09" width="809">
</p>

This extension draws nothing of its own: it corrects the numbers omp already shows. omp prices a request from the
model's rate card when the reply ends and records that cost on the message; the status bar, `/session`, subagent
totals and the `/stats` dashboard add up the recorded values, and nothing reprices them later. Models reached
through a Portkey gateway usually have no rate card (omp lists them as `free`) or another upstream's, so the
extension puts Portkey's public price for the model behind each request on omp's rate card before omp records it.

| Piece | What it does |
|---|---|
| **Recorded cost** | Every request through a Portkey-routed provider is priced at Portkey's rate for the model it reaches, so the status bar, `/session`, subagent totals and the `/stats` dashboard add up real amounts. |
| **Model lists** | `/model`, `/switch` (Alt+P) and `omp models --json` show the same Portkey price instead of `free`. |
| **Warnings** | Anything it cannot price is written to omp's log as a `portkey-integration:` line, once per problem per process. |
| **Settings** | `/portkey` opens a settings panel: price or skip providers and map gateway slugs to Portkey providers. Changes apply at once. |

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Install

Requires [Bun](https://bun.sh) 1.3.7 or newer and omp 19. The extension is listed in the
[mort-mart](https://github.com/mort-sh/mort-mart) omp marketplace:

```bash
omp plugin marketplace add mort-sh/mort-mart
omp plugin install omp-portkey-integration@mort-mart
```

Or from a checkout:

```bash
git clone https://github.com/mort-sh/omp-portkey-integration
cd omp-portkey-integration
bun install
bun run install-extension
```

`install-extension` adds this checkout's directory to the `extensions:` list in `~/.omp/agent/config.yml`, so every
omp session loads it. It is safe to run again. To try the extension once without installing it:

```bash
omp -e path/to/omp-portkey-integration/src/extension.ts
```

> [!NOTE]
> The extension makes network requests of its own: it downloads Portkey's pricing files from
> `https://configs.portkey.ai/pricing/` and sends one `GET <gateway>/models` per gateway slug to your gateway, with
> the provider's headers and key. Both answers are cached in `~/.omp/agent/portkey-integration/`.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Recorded cost

The same prompt, answered by `@openai-team/gpt-4o` through the gateway with 7,240 new input tokens, 40,960 cached
input tokens and 1,850 output tokens:

<table>
<tr>
<td width="50%"><img src="docs/images/bar-without.svg" alt="omp's status bar after the request without the extension: GPT-4o, the working directory and 37.7% of a 128K context, and no cost at all because omp recorded $0"></td>
<td width="50%"><img src="docs/images/bar-with.svg" alt="The same status bar with the extension: the same segments followed by the cost, $0.09"></td>
</tr>
<tr>
<td align="center">without the extension</td>
<td align="center">with <code>portkey-integration</code></td>
</tr>
</table>

Without the extension omp records `$0` and the status bar leaves the cost out. With it, the request is priced at
Portkey's rate for `gpt-4o` ($2.5 per million input tokens, $1.25 cached, $10 output) and the bar shows `$0.09`.
`/session` lists the same total under Cost. The `/stats` dashboard (`omp stats`) reads the cost recorded in each
session file, so its spend per model, provider and day includes these requests at the same price.

An omp provider counts as Portkey-routed when its resolved headers or a model's headers include an `x-portkey-*`
header (`x-portkey-provider: @openai-team`, `x-portkey-api-key`), when any model id starts with `@` (`@slug/model`
routing), or when it is listed in `includeProviders`; `excludeProviders` always wins. Its chat models must use
`openai-responses`, `openai-completions` or `anthropic-messages`, the apis whose built-in adapters the extension can
hand a request back to. Every request to such a provider goes through a provider stream hook that swaps in Portkey's
rate card and then calls omp's own adapter, so omp computes and records the cost as usual.

Prices need two facts the first request of a slug may not have yet: which Portkey provider the slug is, and that
provider's pricing file. At session start the extension fetches both in the background, for every slug (up to 20
seconds each, nothing waits for it). Before each prompt it waits at most 2.5 seconds for the current model's; when
they have not arrived, that request is priced when its reply ends if they have arrived by then, and keeps omp's price
only if they still have not. A request with the `priority` or `flex` service tier (or omp's `ultrafast`, Portkey's
`fast` mode) uses Portkey's price for that tier when the pricing file has one, else the standard price.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Model lists

The hero above is omp's model switcher (`/switch` or Alt+P) with the extension loaded. Each row of a Portkey-routed
provider shows Portkey's standard-tier price per million input and output tokens (`$2.5/10`), and the highlighted
row's detail line repeats it (`$2.5/10 per M`). Rows the extension cannot price keep omp's own price, here `free`:
`gpt-4.5-preview`, which Portkey's `openai.json` does not list, and `llama-3.3-70b` on a self-hosted slug.

The model hub (`/model`) and `omp models --json` (its `cost` field) read the same rows. omp rebuilds its model rows
on every catalog refresh and gives extensions no way to price a model it discovers, so the extension prices each
rebuild's rows the first time omp reads them. When prices arrive after a list was built, it asks omp to rebuild the
catalog so open lists show them. Lists only use cached data: they never download anything.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Where prices come from

A model's route is its `@slug/` id prefix, or else its `x-portkey-provider` header; the prefix wins, as on the
gateway. The slug is then mapped to a Portkey pricing provider, in this order:

| Step | Source |
|---|---|
| 1 | A bare provider name in the header (`x-portkey-provider: openai`) is used as is. |
| 2 | `slugProviders` in the settings file. |
| 3 | The gateway probe, `GET <baseUrl>/models` with the slug: the `x-portkey-provider` response header names the provider. A slug whose model rows all lack `owned_by` is a self-hosted OpenAI-compatible host and is never priced from a public list. |
| 4 | The slug's name: `@openai-…`, `@anthropic-…`, `@bedrock-…`, `@google-…` and `@gemini-…` (`google`), `@vertex-…` and `@vertex-ai-…` (`vertex-ai`), `@azure-…` and `@azure-openai-…` (`azure-openai`), with `-` or `_` after the prefix. |
| 5 | The `x-portkey-provider` header of a real response through the slug, unless it is `openai`, which self-hosted slugs report too. |

The price itself comes from `https://configs.portkey.ai/pricing/<provider>.json`, Portkey's public pricing database,
in US cents per token, multiplied by 10,000 into omp's US dollars per million tokens. The model id is tried as is,
then without a date suffix (`-2024-08-06`, `-20241022`), then both again without a Bedrock cross-region prefix (`us.`,
`us-gov.`, `eu.`, `apac.`, `ap.`, `au.`, `ca.`, `jp.`, `in.` or `global.`). Each id matches its own entry, or
`<id>-lte-<N>k` and `<id>-gt-<N>k` sibling entries. Input, output, cache-read and cache-write prices are used; a
second context tier becomes omp's long-context price above its threshold. An entry that prices both input and output
at zero counts as no price.

Pricing files and slug probes are kept in `~/.omp/agent/portkey-integration/` (`pricing/<provider>.json`,
`slugs.json`) for 24 hours. Older data is still used while a conditional request (`If-None-Match`) refreshes it in
the background. A failed download or probe keeps whatever was cached and is not retried for 5 minutes, and no single
request may take longer than 15 seconds.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Settings

The settings file is optional: `~/.omp/agent/portkey-integration.json`. `/portkey` opens a settings panel over it: ↑↓
pick a setting, Enter opens its list, where the last row adds an item and Enter on an item removes it (after a `y`),
`r` resets a setting to its default and Esc goes back or closes. `slugProviders` is edited as `@slug=provider` items,
such as `@self-hosted-team=openai`. Every change is saved to the file at once and applies to the running session as a
restart would: providers are decided again and model lists are priced again. Where omp has no terminal UI, `/portkey`
lists the settings and the file instead.

| Key | Values | Default | Meaning |
|---|---|---|---|
| `includeProviders` | array of omp provider names | `[]` | Price these providers even without an `x-portkey-*` header or `@slug/` model ids. |
| `excludeProviders` | array of omp provider names | `[]` | Never hook or price these providers. |
| `slugProviders` | object of gateway slug to Portkey provider (`openai`, `anthropic`, `google`, `vertex-ai`, `bedrock`, …) | `{}` | Overrides the gateway probe and the slug's name; the only way to price a self-hosted slug. Slugs are accepted with or without `@`. |

```json
{
	"includeProviders": ["my-gateway"],
	"excludeProviders": ["portkey-scratch"],
	"slugProviders": { "@self-hosted-team": "openai" }
}
```

A malformed field or an unknown key is ignored with a `portkey-integration:` warning in omp's log; a file that is not
valid JSON is ignored as a whole. A hand-edited file is read when omp loads the extension. The panel saves the file
tab-indented, changes only the setting you changed (other keys, unknown ones too, stay as written) and leaves a file
that is not valid JSON alone until you fix it.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## What it will not do

**It never guesses a price.** A model it cannot price keeps omp's own price, and the reason goes to omp's log
(`~/.omp/logs/omp.<day>.<pid>.log`) once per process: a model with no slug, a self-hosted or unknown slug, a model
Portkey does not list, a pricing file that has not downloaded yet, or a Portkey-routed provider using another api. Map
a self-hosted slug with `slugProviders` to price it at a public provider's list price.

<p align="center">
  <img src="docs/images/warnings.svg" alt="The two warnings from omp's log after prompts to the other models: gateway slug @vllm-team is self-hosted, so public list prices do not apply, and no Portkey price for gpt-4.5-preview in openai.json, so that model keeps omp's price" width="809">
</p>

**It never reprices what omp already recorded.** Sessions recorded before the extension was installed, or requests
whose reply ended before a slug's price arrived, keep the cost omp recorded (usually `$0`). `/stats` shows them at that
cost too: it reprices a `$0` request only from omp's built-in model list, which knows only omp's own providers.

**`/stats` leaves Portkey-routed models out of its cache savings.** omp works out what cached input would have cost
without the cache from its built-in model list, not from the recorded cost, so these models show `0.0%` cache
savings even though their cached tokens are priced at Portkey's cache-read rate.

**Prices are Portkey's public list prices,** not rates negotiated for your account or workspace.

**Only tokens are priced.** Audio, image, web-search and other units in Portkey's pricing files are not used.

**`omp models` never downloads prices.** It prices rows from the cache only, so on a new machine, or for a slug no
session has used yet, it shows omp's own price until a session has fetched Portkey's.

**Lists depend on omp's model registry methods.** The extension wraps the registry's `getAll`, `getAvailable`,
`getAvailableForProviders`, `getProviderModels`, `find` and `refreshRuntimeProviders`. If an omp release renames
them, it logs which are missing and lists show omp's own price again; recorded costs are not affected.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Development

```bash
bun run verify        # tsc --noEmit, biome check, bun test
bun run fix           # biome check --write
bun run screenshots   # regenerate docs/images/*.svg
bun scripts/release.ts prepare minor  # open the release pull request (patch, minor, major or x.y.z)
```

Merging the release pull request tags `vX.Y.Z`, publishes the GitHub release, and moves this extension's
[mort-mart](https://github.com/mort-sh/mort-mart) entry to that release. [CONTRIBUTING.md](CONTRIBUTING.md) has the
conventions for commits, pull requests, the changelog and releases.

```text
src/
  extension.ts      omp entry point: provider detection, stream hook, warm-up
  command.ts        /portkey: the settings panel's model of the settings file
  detect.ts         which omp providers are Portkey-routed and hookable
  pricer.ts         the rate card for one request or one list row, from cached data
  catalog.ts        Portkey rate cards onto omp's model rows, once per pricing change
  registry-hook.ts  wraps omp's model registry read methods and runtime provider refresh
  pricing.ts        Portkey pricing JSON to omp's ModelCost
  slugs.ts          gateway slug routing and slug to Portkey pricing provider
  probe.ts          the GET <gateway>/models slug probe
  store.ts          disk caches for pricing files and slug probes
  delegate.ts       hands a request back to omp's built-in adapter
  config.ts         portkey-integration.json settings: read, check and save
  settings-panel.ts the settings panel shared by the mort-sh omp extensions
  type-guards.ts    the shared isRecord guard
scripts/            installer, screenshot generator and mort-mart release
test/               pricing, slugs, detection, catalog, cache, settings and /portkey tests; fixtures/ holds Portkey
                    pricing excerpts
docs/images/        generated README pictures (do not edit by hand)
```

The tests never touch the network or your omp directory: the caches run against a temporary directory with a fake
`fetch` and clock.

The pictures in this README are not hand-drawn: `scripts/screenshots.ts` runs real omp agent sessions, with and
without the extension, against a stub Portkey gateway on 127.0.0.1 and the pricing files in `test/fixtures`, in a
throwaway home directory, and converts omp's own model switcher, status bar and log lines to SVG. The script itself
draws only the window frame, the prompt box under the status bar and the shell command line above the log messages.
Two runs give identical files.

Contributor and agent guidelines are in [AGENTS.md](AGENTS.md). Licensed under MIT.

<p align="center">
  <a href="https://github.com/mort-sh"><img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Set/0.25x/mort-divider-horizontal-thin@0.25x.png" alt="m0rt.sh" width="150"></a>
</p>
