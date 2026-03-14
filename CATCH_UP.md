# Catch-Up: Persistent KB DB Fix + ESM/TMPDIR Fixes

## Session 1: Persistent KB DB Fix

**Bug:** `start.mjs` calls `process.chdir(__dirname)` before falling back to `process.cwd()` for `CLAUDE_PROJECT_DIR`, so the env var gets set to the plugin cache dir instead of the real project directory. The `TopicStoreManager` then never finds `context-mode.json` and falls back to ephemeral `/tmp` DBs.

**Fix applied to both files:**
- `start.mjs` (source)
- `~/.claude/plugins/cache/context-mode/context-mode/1.0.21/start.mjs` (installed plugin)

Change: save `process.cwd()` before `chdir`, use saved value for the fallback.

**Also created:** `context-mode.json` in project root (dummy config with `storage_dir: ".context-mode"`).

**Status:** Verified working — `.context-mode/general.db` is created and used.

## Session 2: ESM/CJS + TMPDIR Leakage (2026-03-14)

### Bug 1: ESM `require()` failures (21 tests)

**Root cause:** The executor writes scripts as `script.js` / `script.ts`. Node v24 walks up the directory tree, finds `package.json` with `"type": "module"`, and treats the scripts as ESM — breaking all `require()` calls.

**Fix:** Changed executor script extensions:
- `javascript: "js"` → `"cjs"` (forces CommonJS)
- `typescript: "ts"` → `"cts"` (forces CommonJS for tsx/ts-node)

File: `src/executor.ts` (extMap in `#writeScript`)

### Bug 2: TMPDIR pollution → temp files in project root

**Root cause:** Claude Code's MCP launcher sets `TMPDIR` to the project directory. `os.tmpdir()` then returns the project root instead of `/tmp`, causing:
- Executor temp dirs (`ctx-mode-*`) created in project root
- Test DB files (`context-mode-*.db`) created in project root
- Guidance throttle dirs (`context-mode-guidance-*`) in project root
- tsx cache dir (`tsx-1000/`) in project root
- The ESM bug above (scripts in project tree inherit `"type": "module"`)

**Fix:** Created `src/tmpdir.ts` — a shared `tmpdir()` function that returns `/tmp` on Linux/macOS, ignoring the polluted `TMPDIR` env var. Updated all consumers.

## Session 3: Remaining TMPDIR leak fixes (2026-03-14)

### Fixes applied

1. **`src/executor.ts` `#buildSafeEnv`** — Changed `TMPDIR: tmpDir` (which was the cwd param) to `TMPDIR: tmpdir()` so subprocesses (tsx, node) get `/tmp` instead of the project root.

2. **`hooks/core/routing.mjs`** — Replaced `import { tmpdir } from "node:os"` with inline `/tmp` fallback. This is the production hook code that creates `context-mode-guidance-*` marker dirs; it was leaking them into the project root.

3. **`vitest.config.ts`** — Added TMPDIR sanitization at config load time (`process.env.TMPDIR = "/tmp"`). Protects all vitest workers from polluted TMPDIR, preventing tsx cache (`tsx-1000/`) from landing in project root.

4. **`tests/lifecycle.test.ts`** — Pass `env: { ...process.env, TMPDIR: "/tmp" }` to spawned tsx subprocess.

5. **Test files migrated from `node:os` tmpdir to `src/tmpdir.js`:**
   - `tests/search-fallback-integration.test.ts`
   - `tests/search-and-semantics.test.ts`
   - `tests/search-wiring.test.ts`
   - `tests/fuzzy-search.test.ts`
   - `tests/hook-integration.test.ts`
   - `tests/hooks/vscode-hooks.test.ts`
   - `tests/guidance-throttle.test.ts` (inline `/tmp` fallback for `require("node:os")` usage)

### Persistent KB verified

- Updated `context-mode.json` with 3 topics: `docs` (*.md), `code` (src/**/*.ts), `general` (catch-all)
- Indexed `USAGE.md` → `.context-mode/docs.db` and `src/executor.ts` → `.context-mode/code.db`
- Cross-topic search works across all DBs

### Plugin cache symlinks

Both are symlinked — `npm run bundle` is all that's needed, no manual copying:
- `~/.claude/plugins/cache/.../server.bundle.mjs` → `~/Projects/ctx/server.bundle.mjs`
- `~/.claude/plugins/cache/.../hooks/` → `~/Projects/ctx/hooks/`

### Results

- **44/44 test files pass, 873 tests pass, 0 failures**
- **0 leaked files** even with `TMPDIR=/home/hz/Projects/ctx` (polluted)
- Bundle rebuilt and deployed via symlinks

## Next steps after restart

### 1. Run full test suite and verify zero leaks
```
npm test
# Then check:
ls -d context-mode-*.db context-mode-guidance-* tsx-* 2>/dev/null | wc -l
# Expected: 0
```

### 2. Verify ESM scripts work via ctx_execute
```
Run via ctx_execute (javascript):
  const os = require("os"); console.log("platform:", os.platform());
Expected: no "require is not defined" error
```

### 3. Verify persistent KB survives restart
```
Run via ctx_search:
  queries: ["persistent topic config schema", "PolyglotExecutor spawn"]
Expected: results from docs.db (USAGE.md) and code.db (executor.ts)
```

## All files modified (cumulative)

- `start.mjs` — CLAUDE_PROJECT_DIR fix
- `context-mode.json` — persistent topic config (3 topics: docs, code, general)
- `vitest.config.ts` — TMPDIR sanitization for test suite
- `src/tmpdir.ts` — **new** shared tmpdir() utility
- `src/executor.ts` — .cjs/.cts extensions + tmpdir in #buildSafeEnv
- `src/store.ts` — tmpdir import
- `src/db-base.ts` — tmpdir import
- `src/server.ts` — tmpdir import
- `src/cli.ts` — tmpdir import
- `hooks/core/routing.mjs` — inline tmpdir() replacing node:os import
- `tests/store.test.ts` — tmpdir import
- `tests/search-fallback-integration.test.ts` — tmpdir import
- `tests/search-and-semantics.test.ts` — tmpdir import
- `tests/search-wiring.test.ts` — tmpdir import
- `tests/fuzzy-search.test.ts` — tmpdir import
- `tests/hook-integration.test.ts` — tmpdir import
- `tests/hooks/vscode-hooks.test.ts` — tmpdir import
- `tests/guidance-throttle.test.ts` — inline tmpdir fix
- `tests/lifecycle.test.ts` — TMPDIR in spawn env
- `src/topic-store-manager.ts` — reads config, routes to persistent DBs
- `src/topic-config.ts` — loads `context-mode.json`
- `src/glob-match.ts` — glob-to-regex for topic pattern matching
