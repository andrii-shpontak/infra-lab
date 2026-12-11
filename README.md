# Infra Lab

Interactive infrastructure builder and simulator that runs entirely in the
browser. Draw services, hosts, networks, proxies and DNS like on Railway,
then trace a request hop by hop, audit the setup and export real
`docker-compose.yml`, `Caddyfile`, `nginx.conf` and Kubernetes manifests.

Status: planning. See `docs/PLAN.md`.

## Development

Requires Node 22.

```bash
npm install
npm run dev        # dev server
npm run build      # typecheck + production build into dist/
npm run preview    # serve the production build
npm run lint       # ESLint
npm run typecheck  # tsc
npm test           # Vitest -- --no-file-parallelism
npm run format     # Prettier
```
