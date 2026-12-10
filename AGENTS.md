# Agent Instructions

## Session Recovery & Authority
On a new session or missing context, read `docs/STATUS.md`, `GLOSSARY.md`, and only the owning doc for the active task.

Resolve conflicts in strict descending order:
1. User's latest explicit instruction in the current conversation.
2. Active versioned contracts: `docs/SPEC.md`, `docs/ARCHITECTURE.md`, `GLOSSARY.md`.
3. Accepted records in `docs/adr/`.
4. Repository source code and executable test evidence.
5. Continuity snapshots: `docs/STATUS.md`, `.local/ACTIVE_HANDOFF.md`, external memory.

## Stack & Commands
- Monorepo: **pnpm 10.26.1** workspace (`packages/core` zero-dep TS, `apps/web` Svelte 5 + Vite 8 + `@m3e/web@2.14.1` + Dexie + `vite-plugin-pwa` + Capacitor `9.1.1` Android in `apps/web/android`, `apps/server` zero-dep Go `embed.FS` single-binary host, `apps/cli` Node CLI / local HTTP API, `apps/mcp` stdio MCP Server).

| Need | Command |
|------|---------|
| Dev server (`apps/web`) | `pnpm dev` |
| Core unit tests | `pnpm test` (single run: `pnpm --filter @siutracker/core exec vitest run <file>`) |
| CLI / HTTP / MCP integration tests | `pnpm run test:external` (run after `pnpm run build:node`) |
| Typecheck (`core` / `web` / `cli`+`mcp`) | `pnpm typecheck` (`pnpm run typecheck:node` for CLI & MCP only) |
| Lint | `pnpm lint` (scoped: `pnpm exec eslint <path>`) |
| Production build (core + PWA + CLI/MCP) | `pnpm build` (`pnpm run build:node` for `apps/{cli,mcp}/dist/*.mjs`) |
| Go single-binary build / test (`apps/server`) | `pnpm run build:server` (cross-compile: `node scripts/build-server.mjs --os linux --arch amd64`) / `pnpm run test:server` |
| Preview built bundle | `pnpm preview` |
| Sync web build into Android | `pnpm android:sync` |
| Build Android debug APK | `cd apps/web/android && ./gradlew :app:assembleDebug` (requires JDK 21+ & `ANDROID_HOME` or gitignored `local.properties`) |

## External References
| Need | File |
|------|------|
| Domain vocabulary (Chinese + English IDs) | `GLOSSARY.md` |
| Product specification, scope & non-goals | `docs/SPEC.md` |
| System architecture, core model & boundaries | `docs/ARCHITECTURE.md` |
| Cross-session status & next actions | `docs/STATUS.md` |
| Significant changes & decision history | `docs/CHANGELOG.md` |
| Architecture Decision Records | `docs/adr/` |
| Open-source baseline evaluation | `docs/research/oss-candidates.md` |
| UI/MD3 Expressive & lightweight stack study | `docs/research/ui-stack.md` |
| Research/local-only handoff (gitignored, optional) | `.local/ACTIVE_HANDOFF.md` |

## Conventions
- Keep one owner per fact; link across docs instead of copying rules.
- When a user decision changes or supersedes a rule, update the owning doc immediately and delete the conflicting rule.
- Update `GLOSSARY.md` inline when introducing or refining a domain term; keep implementation details out of it.
- Create a new `docs/adr/NNNN-slug.md` only when a decision is hard to reverse, non-obvious without context, and involves a real trade-off.
- Record notable product, contract, or architecture changes under `Unreleased` in `docs/CHANGELOG.md`.
- Refresh `docs/STATUS.md` (and `.local/ACTIVE_HANDOFF.md` when local machine state matters) before ending a substantial session.
- Never commit secrets, API keys, sync credentials, or machine-specific absolute paths (keep local Android SDK path in `ANDROID_HOME` or ignored `local.properties`).
- Preserve product minimalism: reject or propose separately any feature listed under Non-goals in `docs/SPEC.md`.
- Use Chinese for project documentation, pairing domain concepts with their canonical English identifiers from `GLOSSARY.md`.
