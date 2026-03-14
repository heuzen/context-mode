# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Context Mode is an MCP server plugin that reduces AI context window consumption by ~98% through sandboxed polyglot code execution, FTS5 knowledge base indexing, and session continuity. It supports Claude Code, Gemini CLI, VS Code Copilot, Cursor, OpenCode, and Codex CLI.

## Context-mode

Raw tool output floods your context window. Use context-mode MCP tools to keep raw data in the sandbox.

### Tool Selection

1. **GATHER**: `batch_execute(commands, queries)` — Primary tool for research. Runs all commands, auto-indexes, and searches. ONE call replaces many individual steps.
2. **FOLLOW-UP**: `search(queries: ["q1", "q2", ...])` — Use for all follow-up questions. ONE call, many queries.
3. **PROCESSING**: `execute(language, code)` or `execute_file(path, language, code)` — Use for API calls, log analysis, and data processing.
4. **WEB**: `fetch_and_index(url)` then `search(queries)` — Fetch, index, then query. Never dump raw HTML.

### Rules

- DO NOT use Bash for commands producing >20 lines of output — use `execute` or `batch_execute`.
- DO NOT use Read for analysis — use `execute_file`. Read IS correct for files you intend to Edit.
- DO NOT use WebFetch — use `fetch_and_index` instead.
- DO NOT use curl/wget in Bash — use `execute` or `fetch_and_index`.
- Bash is ONLY for git, mkdir, rm, mv, navigation, and short commands.

### Output

- Keep responses under 500 words.
- Write artifacts (code, configs) to FILES — never return them as inline text.
- Return only: file path + 2-line description.

## Commands

```bash
# Build
npm run build          # tsc → build/, makes cli.js executable
npm run bundle         # esbuild → server.bundle.mjs, cli.bundle.mjs, session hook bundles
npm run typecheck      # tsc --noEmit

# Test
npm test               # vitest run (all unit tests)
npm run test:watch     # vitest in watch mode
npx vitest run tests/store.test.ts        # run a single test file
npx vitest run -t "test name pattern"     # run tests matching a name

# Dev
npm run dev            # start MCP server via tsx (stdio transport)
npm run setup          # interactive CLI setup
npm run doctor         # diagnose runtime issues, hooks, FTS5, versions

# Benchmarks (not part of CI, run manually)
npm run benchmark
npm run test:ecosystem
npm run test:use-cases
npm run test:compare
```

Package manager: `pnpm` (v10.23.0+, declared in packageManager field).

## Architecture

### Core Components (`src/`)

- **server.ts** — MCP server entry point. Registers 6 tools: `ctx_batch_execute`, `ctx_execute`, `ctx_execute_file`, `ctx_search`, `ctx_index`, `ctx_fetch_and_index`. Uses stdio transport.
- **cli.ts** — CLI entry point (`context-mode` binary). Subcommands: `doctor`, `upgrade`, `hook <platform> <event>`. Auto-detects which AI platform is calling it.
- **executor.ts** — `PolyglotExecutor`: sandboxed code execution across languages (Node/Bun/Python/Ruby/Go/Rust/PHP/Perl). Detects available runtimes at startup.
- **store.ts** — `ContentStore`: SQLite + FTS5 knowledge base. Indexes command outputs and web content for BM25 search. Lazy-initialized singleton per session.
- **security.ts** — Command deny-list evaluation, file path policy checks. Reads platform-specific bash policies and tool deny patterns.
- **runtime.ts** — Runtime detection (`detectRuntimes()`). Determines which language executors are available.
- **session/** — Session continuity system: `extract.ts` (extracts context from tool outputs), `snapshot.ts` (creates session snapshots), `db.ts` (SQLite session database).
- **lifecycle.ts** — Server lifecycle guard (heartbeat, cleanup).
- **exit-classify.ts** — Classifies non-zero exit codes to distinguish real errors from expected behavior.
- **truncate.ts** — Output truncation utilities for keeping responses within bounds.

### Platform Adapters (`src/adapters/`)

Each platform (claude-code, gemini-cli, vscode-copilot, cursor, opencode, codex) has an adapter with:
- `config.ts` — Platform-specific MCP/hook configuration generation
- `hooks.ts` — Hook event handling for that platform
- `index.ts` — Adapter registration
- `detect.ts` — Auto-detection of which platform is running
- `types.ts` — Shared adapter interface

### Hooks (`hooks/`)

Hook scripts run at platform lifecycle events (PreToolUse, PostToolUse, SessionStart, PreCompact, UserPromptSubmit). Organized as:
- Root-level `.mjs` files — Claude Code hooks
- `gemini-cli/`, `cursor/`, `vscode-copilot/` — Platform-specific hook variants
- `core/` — Shared hook utilities (routing, formatters, stdin parsing)
- `session-*.bundle.mjs` — Bundled session hook scripts (built via `npm run bundle`)

### Configs (`configs/`)

Per-platform configuration templates deployed during `context-mode setup`. Each platform folder contains the routing instructions file (CLAUDE.md, GEMINI.md, AGENTS.md, copilot-instructions.md) and hook/MCP registration configs.

### Skills (`skills/`)

Slash command implementations (ctx-stats, ctx-doctor, ctx-upgrade, ctx-cloud-setup, etc.) loaded by the CLI.

## Key Design Patterns

- **Lazy DB initialization**: SQLite databases are only created when indexing or search is first used, avoiding overhead for simple execute calls.
- **Bundle-only hook loading**: Session hooks load from pre-built `.bundle.mjs` files, not raw TypeScript. After modifying `src/session/*.ts`, run `npm run bundle` to update hooks.
- **Platform parity via adapters**: All platform-specific behavior is isolated in `src/adapters/`. The server and executor are platform-agnostic.
- **Security boundary**: `security.ts` enforces command deny-lists before execution. The executor runs in temp directories with cleanup.

## Testing Notes

- Tests use Vitest. Most tests are unit tests that mock the executor or store.
- Adapter tests are in `tests/adapters/` — one per platform.
- Session tests are in `tests/session/`.
- Hook tests are in `tests/hooks/`.
- Integration/benchmark files (`benchmark.ts`, `ecosystem-benchmark.ts`, `use-cases.ts`) are run manually, not in CI.
