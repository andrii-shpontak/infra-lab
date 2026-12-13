# Infra Lab

[![Deploy to GitHub Pages](https://github.com/andrii-shpontak/infra-lab/actions/workflows/deploy.yml/badge.svg)](https://github.com/andrii-shpontak/infra-lab/actions/workflows/deploy.yml)
[![Generated configs](https://github.com/andrii-shpontak/infra-lab/actions/workflows/configs.yml/badge.svg)](https://github.com/andrii-shpontak/infra-lab/actions/workflows/configs.yml)

**▶ Live preview: [andrii-shpontak.github.io/infra-lab](https://andrii-shpontak.github.io/infra-lab/)**

A self-contained playground for learning how infrastructure is deployed, built
around visuals. Draw services, servers, networks, proxies and DNS on a canvas,
send a request through them hop by hop, break things on purpose and fix them,
then export the real config files.

It runs entirely in the browser: no backend, no account, no cloud bill.
Projects are saved locally in IndexedDB and can be exported as JSON.

## Why

Platforms like Railway, Render or Vercel are convenient because they hide the
layer that is worth understanding: servers, networks, ports, firewalls, reverse
proxies, DNS and TLS. Infra Lab lifts that lid. Every trap it models explains
why it happens, how to fix it, and links to the official documentation.

## One model, four views

| View         | What you see                                                                         |
| ------------ | ------------------------------------------------------------------------------------ |
| **Service**  | services, databases, how they connect, environment variables                         |
| **Topology** | providers → regions → servers → networks → containers, ports and firewalls           |
| **Config**   | real files generated from the model                                                  |
| **Trace**    | a request's path hop by hop: DNS → CDN → load balancer → firewall → port → container |

Change something in one view and the others follow.

## What you can do

- **Trace and audit** — follow a request and see exactly where and why it stops.
- **Export real configs** — `docker-compose.yml`, `Caddyfile`, `nginx.conf`,
  Traefik, Kubernetes manifests and Terraform, checked in CI by the real tools.
- **Environments** — production, staging and dev side by side.
- **Simulate runtime** — load, chaos, zero-downtime deploys, memory and disk
  pressure, backups.
- **Clouds** — Cloudflare (SSL, WAF, cache, Tunnel) and AWS (VPC, NAT, ALB, RDS).
- **Terminal** — a simulated shell with `curl`, `docker logs`, `iptables -S`
  and more.
- **Incidents** — generated outages where you diagnose first and get scored.
- **Cost** — an estimate of what the setup would cost to run.

## Missions

Twenty hands-on scenarios with automatic checks:

1. First deploy
2. Why won't it open?
3. Put a proxy in front
4. A database without holes
5. Docker ignores ufw
6. Staging next to production
7. Two machines
8. Cloudflare in front
9. One is not enough
10. Deploy without dropping requests
11. Lose a server, keep the site
12. The AWS way
13. Zero open ports
14. Move to Kubernetes
15. Default deny
16. Debug it like on a real server
17. Certificate won't issue
18. Out of memory
19. Disk full
20. Backups that survive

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

Built with React, TypeScript, Vite, React Flow and Zustand. The simulation
engine in `src/engine/` is plain TypeScript with no React or DOM imports.
Every push to `main` is deployed to GitHub Pages.
