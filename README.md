<div align="center">

# Gate33

**One endpoint. Every LLM protocol. Zero dependencies.**

[![Node](https://img.shields.io/badge/node-%E2%89%A522-3c873a?style=flat-square)](https://nodejs.org)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Deps](https://img.shields.io/badge/runtime%20deps-0-brightgreen?style=flat-square)](#why-zero-dependencies)
[![Tests](https://img.shields.io/badge/tests-102%2F102-brightgreen?style=flat-square)](#tests)

[English](README.md) · [中文](README.zh-CN.md) · [Changelog](CHANGELOG.md)

</div>

---

> **Author / copyright holder: 看月亮的三十三** (Kan Yueliang de Sanshisan)
> Copyright (c) 2026 看月亮的三十三. Independently created; the author retains all copyright.
> Released under the MIT License — free to use, modify, sell and redistribute, but you may not claim you wrote it.

## What it is

Gate33 is a local LLM gateway. You point every client at one address, and it handles
protocol translation, provider routing, quotas, accounting, caching and failover for you.

It runs as a single Node process with **no `node_modules`**. Node 22+ already ships
`fetch` and `node:sqlite`, which is everything Gate33 needs.

```bash
git clone https://github.com/526714826/OmniGate.git
cd OmniGate
npm run setup     # pick a provider → paste your key → probes it live → writes config
npm start         # console at http://127.0.0.1:8787/
```

Windows users can skip the terminal entirely: download `Gate33-Setup-*.exe` from
[Releases](https://github.com/526714826/OmniGate/releases), or double-click `启动网关.cmd`
if running from source. The installer bundles its own Node runtime — no prerequisites.

## Why you'd want it

| Problem | What Gate33 does |
|---|---|
| Every provider speaks a different protocol | **Bidirectional translation** across OpenAI / Anthropic / Gemini, including SSE streaming and tool calls |
| One provider goes down and everything breaks | Candidate chains + capability filtering + circuit breakers + automatic fallback |
| You can't tell where the money went | Per-request SQLite ledger: tokens, unit price, cost, latency, errors |
| A shared key means you can't trace who broke it | Virtual keys with budget / RPM / model allow-list / revocation; plaintext shown once |
| Paying twice for the same question | Exact cache + **semantic near-match cache** (different casing/wording still hits), optional Redis L2 |
| No way to reproduce a failure | Request bodies retained, one-click replay, **line-by-line diff of two requests**, built-in playground |
| Nothing to plug monitoring into | Prometheus `/metrics` + admin API + built-in dashboard |
| You don't want a terminal | `启动网关.cmd` launches it and opens an app-mode window |

## Architecture

```
        ┌──────────── entry (whatever protocol you speak) ────────────┐
        │ /v1/chat/completions          OpenAI                        │
        │ /v1/messages                  Anthropic                     │
        │ /v1beta/models/{m}:generateContent   Gemini                  │
        └────────────────────────┬───────────────────────────────────┘
                                 ▼
                      ┌─────────────────────┐
                      │  unified IR layer   │  system / messages / parts
                      │  (ir.mjs)           │  text·image·tool_call·tool_result·reasoning
                      └──────────┬──────────┘
              ┌──────────────────┼──────────────────┐
              ▼                  ▼                  ▼
        ┌──────────┐      ┌──────────┐      ┌──────────┐
        │  auth    │      │  router  │      │  cache   │
        │ auth.mjs │      │router.mjs│      │cache.mjs │
        └────┬─────┘      └────┬─────┘      └────┬─────┘
             └─────────────────┼─────────────────┘
                               ▼
                     ┌──────────────────┐
                     │ egress adapters  │  chosen by provider.protocol
                     │ openai/anthropic │  openai.mjs / anthropic.mjs / gemini.mjs
                     │      /gemini     │
                     └────────┬─────────┘
                              ▼
                ┌────────────────────────────┐
                │ ledger · metrics · admin · UI │
                └────────────────────────────┘
```

**The IR is the single source of truth.** Ingress parses into IR; routing only looks at
IR structure and capability requirements; egress encodes IR into the target protocol.
Adding a provider means writing one `parse`/`build` adapter — routing, ledger and console
all come for free.

## Quick start

### 1. Connect a provider

```bash
npm run setup
```

This opens the provider's key page, takes your key, makes a real `GET /models` call plus a
1-token chat, then writes `config/providers.json`. Errors are translated into plain language
(invalid key / quota exhausted / model unavailable) instead of raw upstream JSON.

Two or more providers and `auto` gives you automatic failover. One provider works fine too.

### 2. Point a client at it

| Client | Base URL | API key |
|---|---|---|
| Any OpenAI-compatible | `http://127.0.0.1:8787/v1` | `sk-local` (auth off) |
| Cherry Studio / Chatbox / LobeChat | same | same |
| Claude Code / Anthropic SDK | `http://127.0.0.1:8787` | `sk-local` |
| curl | `http://127.0.0.1:8787/v1/chat/completions` | `sk-local` |

With auth disabled any non-empty key is accepted. Enable auth and issue real virtual keys
before sharing across machines.

### 3. Verify

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H "content-type: application/json" \
  -H "authorization: Bearer sk-local" \
  -d '{"model":"auto","messages":[{"role":"user","content":"say ok"}]}'
```

The response headers tell you what actually happened: `x-omnigate-provider` (which upstream),
`x-omnigate-upstream-model` (which model), `x-omnigate-strategy` (which routing rule fired).

## The console

A single 340 KB `ui/index.html`, no build step, no CDN, works offline. Ten pages:

| Page | Deep link | What you do there |
|---|---|---|
| Overview | `#overview` | 3-step wizard entry, endpoint address, key, copyable curl, KPIs, free pool, recent calls |
| Quick connect | `#guide` | Per-provider signup walkthroughs (where to click, how long, quota terms, VPN/card needed) |
| Providers | `#providers` | Connected provider table; inline edit / test / delete; add custom OpenAI-compatible endpoints |
| Quota & usage | `#quota` | Today's tokens, 7/30-day trends and cost, per-provider quota cycles and cooldowns |
| Request log | `#logs` | Filter by provider, inspect IR + upstream + usage + cost + routing decision, replay, diff |
| Access keys | `#access-keys` | Issue keys with budget / RPM / model allow-list; revoke instantly |
| Playground | `#play` | Send messages in-page, toggle streaming, see which provider answered and why |
| Models | `#models` | Model groups, aliases, preferences |
| Routing | `#routing` | Strategy profiles, fallback chains, leaderboard |
| Settings | `#settings` | Guardrails, compression, cache, backups, share links |

The console is **bilingual (English / 中文)** — switch it in the sidebar, and it remembers
your choice. It follows the OS/browser locale on first visit.

## Configuration

`config/providers.json` is gitignored. Start from `config/providers.template.json`.

```json
{
  "providers": {
    "my-provider": {
      "baseUrl": "https://api.example.com/v1",
      "protocol": "openai",
      "apiKey": "sk-...",
      "models": ["some-model", "another-model"]
    }
  },
  "settings": { "host": "127.0.0.1", "port": 8787 }
}
```

Environment variables override the file:
`OMNIGATE_CONFIG` `OMNIGATE_PORT` `OMNIGATE_HOST` `OMNIGATE_LEDGER` `OMNIGATE_AUTH`.

> These keep the `OMNIGATE_` prefix for backward compatibility with existing deployments.

## API

Full reference: [docs/API-v0.9.md](docs/API-v0.9.md).

| Endpoint | Protocol |
|---|---|
| `POST /v1/chat/completions` | OpenAI |
| `POST /v1/messages` | Anthropic |
| `POST /v1beta/models/{model}:generateContent` | Gemini |
| `POST /v1/responses` | OpenAI Responses |
| `POST /v1/search` | Search passthrough |
| `GET /v1/models` | Model list |
| `GET /metrics` | Prometheus |
| `GET /admin/api/*` | Admin (never returns plaintext keys) |

Every request accepts these override headers:
`x-omnigate-strategy`, `x-omnigate-profile`, `x-omnigate-session`, `x-omnigate-client`.

## Security

- Binds `127.0.0.1` by default. Changing `host` without enabling auth is on you.
- Provider keys never leave the machine and never reach the browser.
- The admin API never returns plaintext keys; virtual keys are shown once at creation.
- Guardrails (model blocklist, input rules, PII redaction) are off by default and opt-in.

## Tests

```bash
node test/suite.mjs      # 102 unit + e2e assertions
node scripts/smoke.mjs   # 16 process-level checks against a real server
node scripts/ui-render.mjs   # 26 headless-browser DOM assertions
```

All three exit `0` on a clean checkout. CI runs the same commands.

## Why zero dependencies

Not a stunt. `node:http`, `node:sqlite` and the global `fetch` cover the whole surface, so
there is no supply-chain risk, no lockfile drift, and no build step. You can read every line
that handles your API keys.

Trade-off: Node ≥ 22 is required, and there is no ecosystem of plugins — what you see is
what you get.

## Directory layout

```
src/            gateway core (IR, adapters, routing, ledger, cache, guardrails)
ui/index.html   the entire console, single file
scripts/        setup, doctor, smoke, launch, bench, key issuing
packaging/      Windows installer sources (C# 5, compiled with csc)
docs/           API, architecture, install, discovery, provenance
test/           mock upstream + mock redis + assertions
```

## Differences from one-api / new-api / LiteLLM

| | Gate33 | One-API / new-api | LiteLLM |
|---|---|---|---|
| Runtime deps | **0** | Go + DB + frontend | Python + dependency tree |
| Protocol translation | **three-way, bidirectional** | OpenAI-centric | multi-way (heavier) |
| Intermediate representation | **explicit IR**, adapters pluggable | tighter coupling | larger internal model |
| Breaker / fallback | built-in | retries / channels | has fallback |
| Ledger | SQLite single file | MySQL / PG | needs external |
| Replay | request body + one-click + diff | limited | none |
| Cache | exact + semantic + Redis L2 | exact | has cache, needs config |
| Position | single-machine / edge / self-use | multi-tenant operations | enterprise proxy |

Deliberately out of scope: **no billing marketplace, no multi-tenant ops UI**. The goal is
an auditable single file for "protocol, routing, ledger, observability".

## Boundary — read this

- Gate33 is **only a router**. Quota, billing and terms come from the upstream providers you
  configure. Do not use it to bypass rate limits, mass-register for free tiers, or resell
  accounts — that violates upstream terms and may be illegal.
- The legitimate way to save money: use your own multiple **legitimate** accounts, do cost
  routing across providers, enable caching, pick cheaper models by capability.
- Upstream protocols change; adapters need maintenance against official docs. This project
  contains no vendor-private interfaces.

## Author & license

| | |
|---|---|
| Author | **看月亮的三十三** |
| Copyright | Copyright (c) 2026 看月亮的三十三, all rights reserved |
| License | [MIT](LICENSE) — use, modify, sell, redistribute, integrate into closed source |
| Requirement | Keep the copyright and license notice; do not claim you wrote this |
| Trademark | The "Gate33" name and the author's signature belong to the author; no implied endorsement |

In plain terms: **you can make money with it, you just can't say you wrote it.**

---

<div align="center">
<sub>中文文档见 <a href="README.zh-CN.md">README.zh-CN.md</a></sub>
</div>
