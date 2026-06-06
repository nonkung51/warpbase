<div align="center">

# warpbase

**An open-source, Supabase-compatible Backend-as-a-Service that runs entirely on the Cloudflare stack.**

</div>

warpbase reimplements the Supabase API contract (Auth + the PostgREST data API + RLS)
on Cloudflare Workers and D1, so an unmodified `@supabase/supabase-js` client just works.

## Quickstart

Requires [Bun](https://bun.sh) `1.3.5`.

```sh
bun install      # install dependencies
bun run dev      # start the Worker locally (wrangler dev)
bun run test     # run the test suite
```

Deploy to your own Cloudflare account:

```sh
bun run setup        # interactive: provisions D1 + the Worker, prints your keys
bun run setup:dry    # dry run: generate config + keys, no Cloudflare calls
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for how it works.

## Contributing

Contributions are very welcome. Start with [CONTRIBUTING.md](./CONTRIBUTING.md) and our [Code of Conduct](./CODE_OF_CONDUCT.md).

## License

[Apache License 2.0](./LICENSE) © 2026 The warpbase Authors.

`supabase`, `supabase-js`, and PostgREST are projects of their respective owners. warpbase is an independent, unaffiliated reimplementation of their public API contracts.
