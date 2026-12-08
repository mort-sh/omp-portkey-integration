# omp-portkey-integration

Portkey AI gateway integrations for oh-my-pi (omp). First feature: propagate correct per-model costs through the
Portkey AI gateway.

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
