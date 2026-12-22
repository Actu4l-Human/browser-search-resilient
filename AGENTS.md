# AGENTS.md

## Project Overview

`browser-search-resilient` (`@actual-human/resilient-browser-search`) is a deterministic Model Context Protocol (MCP) and Fastify REST service for AI agents that retrieve current public web content. Instead of delegating curl or browser shell commands to an LLM, the TypeScript orchestrator enforces SSRF/DNS-pinning admission checks in code and executes deterministic escalation chains with complete attempt telemetry:

- **`web_search` / `POST /v1/search`**: SearXNG (`searxng`) -> browser search result fallback through the fetch chain.
- **`web_fetch` / `POST /v1/fetch`**: Direct DNS-pinned HTTP/PDF extraction (`direct`) -> optional query-aware Crawl4AI Markdown sidecar (`crawl4ai`) -> Camofox (`camofox`) -> CloakBrowser (`cloakbrowser`).
- **`web_research` / `POST /v1/research`**: Searches and retrieves multiple independent sources concurrently (preferring Crawl4AI BM25/query-aware Markdown when enabled, with direct HTTP fallback).
- **`web_health` / `GET /healthz` / `GET /readyz` / `GET /metrics`**: Liveness, backend readiness, deep browser probes, and OpenMetrics exposition.

## Directory & Module Map

- `src/http.ts`: Fastify HTTP server exposing Streamable HTTP MCP (`/mcp`), REST endpoints (`POST /v1/search`, `POST /v1/fetch`, `POST /v1/research`), `/healthz`, `/readyz`, `/metrics`, bearer authentication, per-peer rate limiting, and graceful connection draining.
- `src/stdio.ts`: Stdio MCP server entry point (`@modelcontextprotocol/server/stdio`).
- `src/mcp.ts`: Registers the four MCP tools (`web_search`, `web_fetch`, `web_research`, `web_health`) and structured output wrappers.
- `src/schemas.ts` & `src/types.ts`: Zod v4 input validation schemas and TypeScript domain/response contracts.
- `src/orchestrator.ts` & `src/classifier.ts`: Deterministic backend escalation, terminal-outcome classification (never escalates past auth/paywall, policy denial, private IP, 404, or unresolved human verification), concurrency semaphores, and optional TTL response cache.
- `src/egress-proxy.ts`: Standalone HTTP and HTTPS `CONNECT` forward proxy (`dist/egress-proxy.js`, port `3128`) that validates and DNS-pins every outbound destination for Crawl4AI, Camofox, and CloakBrowser to block SSRF and DNS rebinding.
- `src/security/`: `url.ts` (public HTTP/HTTPS validation, private/RFC1918/CGNAT/loopback/link-local/IPv6/metadata blocking, DNS pinning), `auth.ts` (constant-time bearer token check), and `robots.ts` (optional `robots.txt` policy).
- `src/search/searxng.ts`: SearXNG JSON client and domain allow/blocklist filtering.
- `src/backends/`: `direct.ts` (DNS-pinned HTTP + HTML/PDF extraction), `crawl4ai.ts`, `camofox.ts`, and `cloakbrowser.ts`.
- `src/util/`: Bounded caching (`cache.ts`), structured logging (`log.ts`), OpenMetrics (`metrics.ts`), PDF text extraction (`pdf.ts`), token-bucket `rate-limiter.ts`, in-flight request `registry.ts`, `semaphore.ts`, bounded JSON decompression (`service-json.ts`), and HTML-to-text/links (`text.ts`).
- `services/crawl4ai-sidecar/`: Internal Python FastAPI/Crawl4AI extraction worker (`app.py`, `requirements.txt`) isolated on `crawl4ai-control` behind `egress-proxy`.
- `docker/camofox/` & `Dockerfile.camofox`: Pinned Camofox `1.13.1` / Camoufox browser installer (`install-browser.mjs` with architecture SHA-256 verification) and server compatibility checks.
- `Dockerfile`, `Dockerfile.crawl4ai`, `Dockerfile.searxng`, `compose.yaml`, `compose.dokploy.yaml`, `config/searxng/settings.yml`: Multi-container stack isolating sidecars onto internal Docker bridge networks (`camofox-control`, `crawl4ai-control`, `searxng-control`).
- `scripts/`: `start-browser-search.sh`, `smoke-test.sh` (live Compose smoke check), and `package-source.sh` (`git archive` clean zip creator).
- `tests/`: `node:test` unit suites (`tsx --test tests/*.test.ts`) and `tests/fixtures/hello.pdf`.
- `docs/`: [docs/clients.md](docs/clients.md) (Kilo, OpenCode, Pydantic Deep client configs) and [docs/implementation.md](docs/implementation.md) (escalation and container isolation design).

## Tech Stack & Prerequisites

- **Node.js**: `^22.13.0 || >=24` (CI runs Node `26`), ES modules (`"type": "module"`), TypeScript `6.0.3`, Fastify `5`, `@modelcontextprotocol/*` v2, Zod `4`, Playwright Core / CloakBrowser, `parse5`, `unpdf`.
- **Container Stack**: Docker Engine + Docker Compose v2 (builds Node 26 orchestrator/egress-proxy, Python Crawl4AI sidecar, SearXNG, and Xvfb/Mesa Camofox containers).

## Verified Commands

Run from the repository root:

```bash
# Install Node dependencies
npm ci

# Typecheck source and test TypeScript configs
npm run typecheck

# Lint with ESLint and verify formatting with Prettier
npm run lint

# Auto-format TypeScript, JSON, and .mjs files
npm run format

# Run typecheck and unit tests
npm test

# Run typecheck and unit tests with >=70% line/function/branch coverage gates
npm run test:coverage

# Compile TypeScript to dist/
npm run build

# Run HTTP/MCP server in dev mode (tsx) or compiled mode (dist/)
npm run dev
npm start

# Run stdio MCP server or standalone DNS-pinning egress proxy (requires npm run build)
npm run start:stdio
npm run start:egress-proxy

# Build a clean git-tracked source archive (excludes .env, node_modules, dist, .git)
npm run package:source -- browser-search-resilient-source.zip
```

Docker Compose verification (requires `.env` copied from `.env.example` with generated `CAMOFOX_API_KEY` and `CRAWL4AI_TOKEN`):

```bash
docker compose -f compose.yaml config
docker compose -f compose.dokploy.yaml config
docker compose up -d --build
./scripts/smoke-test.sh
```

## Conventions & Safety Notes

- **Formatting & Imports**: Follow `.prettierrc.json` / `eslint.config.mjs` (single quotes, semicolons, 2-space indent, explicit `.js` extensions on relative TypeScript imports under NodeNext/ES module resolution). Run `npm run lint` and `npm test` after TypeScript edits.
- **Preserve SSRF & Egress Isolation**: Never expose arbitrary JavaScript execution, cookies, custom headers, proxy overrides, or browser profile paths through MCP or REST schemas. Every browser and extraction backend (`crawl4ai`, `camofox`, `cloakbrowser`) must route outbound traffic through `egress-proxy` with `parsePublicUrl` DNS pinning intact, and internal sidecars must stay on `internal: true` Docker networks without host port bindings.
- **Terminal Outcomes**: Never add logic to solve, click through, or bypass authentication walls, paywalls, `robots.txt` blocks (when `ROBOTS_ENABLED=true`), policy denials, or unresolved human-verification/CAPTCHA challenges—those must remain terminal outcomes.
- **Secrets Hygiene**: Never commit `.env` files (CI explicitly fails if any `.env` path is tracked by Git) or real API keys/license keys. Always set `BROWSER_SEARCH_API_KEY` when binding `HOST` to a non-loopback interface.
