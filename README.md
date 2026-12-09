# omp-portkey-integration

Portkey AI gateway integrations for oh-my-pi (omp).

## Cost propagation

omp prices each model request from the model's rate card and records that cost in the session; the footer,
`/session` stats and subagent totals add up the recorded values. Models reached through a Portkey gateway usually
have no rate card (discovered models show $0) or the wrong upstream's prices. This extension makes the recorded
cost of every Portkey-routed request match Portkey's price for the model actually served.

How it works:

- **Detection.** An omp provider is Portkey-routed when its headers include an `x-portkey-*` header (for example
  `x-portkey-provider: @openai-team`) or its model ids use `@slug/model` routing. Its requests go through a
  provider stream hook that swaps in the Portkey rate card and then hands the request to omp's own adapter, so
  omp computes and records the cost as usual. Supported apis: `openai-responses`, `openai-completions`,
  `anthropic-messages`.
- **Slug → pricing provider.** Each gateway slug is probed once with `GET <gateway>/models`; the gateway's
  `x-portkey-provider` response header names the provider type (`openai`, `google`, `bedrock`, `vertex-ai`, …).
  A slug whose models carry no `owned_by` is a self-hosted OpenAI-compatible host and is not priced from the
  public list unless you map it. Without a probe answer, slug names such as `@openai-…` or `@bedrock-…` are used.
- **Prices.** From Portkey's public pricing database, `https://configs.portkey.ai/pricing/<provider>.json`
  (US cents per token, converted to omp's USD per million tokens). Model ids are matched exactly, then without a
  date suffix, then without a Bedrock region prefix (`us.`, `eu.`, `global.`, …). Input, output, cache-read and
  cache-write prices are used; context-length tiers become omp's long-context price, and OpenAI priority / flex
  service tiers use Portkey's matching price when it has one.
- **Caching.** Pricing files and slug probes are cached in `~/.omp/agent/portkey-integration/` for 24 hours and
  refreshed in the background with conditional requests. A prompt waits at most 2.5 s for a cold download; when
  nothing is available (offline, unknown model, unmapped slug) the model keeps omp's own price.
- **Listings.** `/model` and `omp models` show the same Portkey price (standard service tier) for every model the
  extension can price, so those models no longer show as free or `pricingStatus: "unknown"`. Listings only use
  cached data; when a session's background warm-up brings new prices, the session rebuilds its model catalog so
  open views pick them up.

### Settings

Optional `~/.omp/agent/portkey-integration.json`:

```json
{
	"includeProviders": ["my-gateway"],
	"excludeProviders": ["portkey-scratch"],
	"slugProviders": { "@self-hosted-team": "openai" }
}
```

- `includeProviders`: price these omp providers even without Portkey headers or `@slug/` ids.
- `excludeProviders`: never touch these omp providers.
- `slugProviders`: slug → Portkey pricing provider; overrides the probe and is the only way to price a self-hosted slug.

Problems with the file are logged to omp's log as `portkey-integration:` warnings, as are unpriced models.

### Limits

- Prices are Portkey's public list prices, not rates negotiated for your account or workspace.
- Sessions recorded before the extension was installed keep their old (usually $0) costs; omp never reprices them.
- Listings price omp's catalog entries as omp hands them out, by wrapping the read methods of omp's model registry
  (omp has no extension API for a discovered model's price, and it rebuilds its entries on every catalog refresh).
  If a future omp renames those methods, the extension logs a warning and listings show omp's own price again;
  recorded request costs are not affected.
- `omp models` never downloads prices. Before any session has cached Portkey pricing for a provider (a new
  machine, or a gateway slug never used), it shows omp's own price for that provider's models.
- Web search, file search, audio and image units are not priced.

## Install

```bash
git clone https://github.com/mort-sh/omp-portkey-integration
cd omp-portkey-integration
bun install
bun run install-extension
```

## Development

```bash
bun run check   # TypeScript
bun run lint    # Biome
bun run test    # bun test
bun run verify  # all of the above
```

See `AGENTS.md` for layout and conventions.
