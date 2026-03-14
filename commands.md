# Context Mode — MCP Tool Reference

Full invocation reference for all `plugin:context-mode:context-mode` MCP tools.
Use the fully qualified tool name prefix: `mcp__plugin_context-mode_context-mode__`

---

## Topic Routing

All indexing tools support a `topic` parameter that routes content to a specific persistent SQLite DB defined in `context-mode.json`.

```json
{
  "storage_dir": ".context-mode",
  "default_topic": "general",
  "topics": {
    "docs":    { "patterns": ["*.md", "docs/**", "mkdocs.yml"] },
    "code":    { "patterns": ["src/**/*.ts", "*.ts", "*.mjs", "*.json"] },
    "general": { "description": "Catch-all for unmatched content" }
  }
}
```

**Auto-resolution**: When `topic` is omitted, the `source` (or `path`) is matched against topic patterns. Descriptive labels (e.g., `"React hooks docs"`) rarely match file-glob patterns — **pass `topic` explicitly** when using labels as `source`.

---

## 1. `ctx_batch_execute` — Primary Research Tool

Runs multiple shell commands, auto-indexes all output, and searches in ONE call.

**When to use**: Gathering information, exploring codebases, running multi-step analysis.

```
plugin:context-mode:context-mode - ctx_batch_execute (MCP)(
  commands: [
    { label: "Project Structure", command: "find src -type f -name '*.ts' | head -50" },
    { label: "Package Info",      command: "cat package.json" },
    { label: "Git Log",           command: "git log --oneline -20" }
  ],
  queries: [
    "project dependencies",
    "recent commits",
    "typescript source files"
  ],
  timeout: 60000,
  topic: "code"
)
```

| Parameter  | Type     | Required | Default | Description |
|------------|----------|----------|---------|-------------|
| `commands` | array    | **yes**  | —       | `[{ label: string, command: string }]` — each runs sequentially |
| `queries`  | array    | **yes**  | —       | `string[]` — search queries against indexed output (use 5-8) |
| `timeout`  | number   | no       | 60000   | Max execution time in ms |
| `topic`    | string   | no       | auto    | Target topic DB (`"docs"`, `"code"`, `"general"`, etc.) |

### Examples

**Codebase exploration:**
```
ctx_batch_execute(
  commands: [
    { label: "Source Tree",    command: "find src -type f | sort" },
    { label: "Test Tree",      command: "find tests -type f | sort" },
    { label: "Config Files",   command: "ls -la *.json *.yml *.yaml 2>/dev/null" }
  ],
  queries: ["entry points", "test files", "configuration files"],
  topic: "code"
)
```

**Documentation audit:**
```
ctx_batch_execute(
  commands: [
    { label: "Docs Tree",     command: "find docs -type f -name '*.md' | sort" },
    { label: "MkDocs Config",  command: "cat mkdocs.yml" },
    { label: "Nav Structure",  command: "grep -A 200 'nav:' mkdocs.yml" }
  ],
  queries: ["navigation structure", "missing pages", "documentation index"],
  topic: "docs"
)
```

**Debugging / diagnostics:**
```
ctx_batch_execute(
  commands: [
    { label: "Docker Status",  command: "docker ps -a" },
    { label: "Recent Logs",    command: "docker logs myapp --tail 100 2>&1" },
    { label: "Disk Usage",     command: "df -h" }
  ],
  queries: ["container errors", "disk space", "exited containers"]
)
```

---

## 2. `ctx_execute` — Sandboxed Code Execution

Runs code in an isolated subprocess. Only `stdout` enters context — raw data stays sandboxed.

**When to use**: API calls, data processing, test runs, any command producing >20 lines.

```
plugin:context-mode:context-mode - ctx_execute (MCP)(
  language: "shell",
  code: "npm test 2>&1",
  timeout: 30000,
  intent: "failing tests"
)
```

| Parameter    | Type     | Required | Default | Description |
|--------------|----------|----------|---------|-------------|
| `language`   | enum     | **yes**  | —       | `javascript` · `typescript` · `python` · `shell` · `ruby` · `go` · `rust` · `php` · `perl` · `r` · `elixir` |
| `code`       | string   | **yes**  | —       | Source code to execute |
| `timeout`    | number   | no       | 30000   | Max execution time in ms |
| `background` | boolean  | no       | false   | Keep process alive after timeout (servers/daemons) |
| `intent`     | string   | no       | —       | When output >5KB, indexes and returns matching sections only |

### Examples

**Shell command:**
```
ctx_execute(language: "shell", code: "git log --oneline -30")
```

**JavaScript processing:**
```
ctx_execute(
  language: "javascript",
  code: "const pkg = require('./package.json'); console.log(Object.keys(pkg.dependencies).join('\\n'));",
  intent: "project dependencies"
)
```

**Python analysis:**
```
ctx_execute(
  language: "python",
  code: "import json\nwith open('data.json') as f:\n    d = json.load(f)\nprint(f'Records: {len(d)}')",
  timeout: 10000
)
```

**Run tests with intent filtering:**
```
ctx_execute(
  language: "shell",
  code: "npx vitest run tests/store.test.ts 2>&1",
  intent: "failing tests and assertion errors",
  timeout: 60000
)
```

**Background server:**
```
ctx_execute(
  language: "shell",
  code: "node server.js",
  background: true,
  timeout: 5000
)
```

---

## 3. `ctx_execute_file` — File Processing Without Context Load

Reads a file into `FILE_CONTENT` variable inside the sandbox. Only your printed summary enters context.

**When to use**: Log files, CSV/JSON data, large source files — anything you need to analyze, not edit.

```
plugin:context-mode:context-mode - ctx_execute_file (MCP)(
  path: "/home/hz/Projects/ctx/src/server.ts",
  language: "javascript",
  code: "const lines = FILE_CONTENT.split('\\n'); console.log(`Lines: ${lines.length}`); console.log(lines.filter(l => l.includes('registerTool')).join('\\n'));",
  intent: "registered MCP tools"
)
```

| Parameter  | Type   | Required | Default | Description |
|------------|--------|----------|---------|-------------|
| `path`     | string | **yes**  | —       | Absolute or project-relative file path |
| `language` | enum   | **yes**  | —       | Same as `ctx_execute` |
| `code`     | string | **yes**  | —       | Code that processes `FILE_CONTENT` (or `file_content` in Elixir) |
| `timeout`  | number | no       | 30000   | Max execution time in ms |
| `intent`   | string | no       | —       | When output >5KB, returns matching sections only |

### Examples

**Analyze a log file:**
```
ctx_execute_file(
  path: "/var/log/app/error.log",
  language: "python",
  code: "lines = file_content.strip().split('\\n')\nerrors = [l for l in lines if 'ERROR' in l]\nprint(f'Total errors: {len(errors)}')\nfor e in errors[-10:]: print(e)"
)
```

**Extract exports from TypeScript:**
```
ctx_execute_file(
  path: "src/types.ts",
  language: "javascript",
  code: "const exports = FILE_CONTENT.split('\\n').filter(l => l.startsWith('export')); console.log(exports.join('\\n'));"
)
```

**Parse JSON data:**
```
ctx_execute_file(
  path: "data/sensors.json",
  language: "python",
  code: "import json\ndata = json.loads(file_content)\nprint(f'Keys: {list(data.keys())}')\nprint(f'Records: {len(data.get(\"readings\", []))}')"
)
```

**Summarize CSV:**
```
ctx_execute_file(
  path: "reports/metrics.csv",
  language: "python",
  code: "lines = file_content.strip().split('\\n')\nprint(f'Header: {lines[0]}')\nprint(f'Rows: {len(lines)-1}')\nprint(f'Sample: {lines[1]}')"
)
```

---

## 4. `ctx_index` — Index Content into Knowledge Base

Indexes text/markdown into the FTS5 knowledge base. Content does NOT enter context — only a brief confirmation is returned.

**When to use**: Documentation, API references, skill prompts, README files, any content with code examples you may reference later.

```
plugin:context-mode:context-mode - ctx_index (MCP)(
  path: "/home/hz/Projects/tenn/docs/getting-started/lut-registry.md",
  source: "LUT Registry — Process-Wide Memory Management",
  topic: "docs"
)
```

| Parameter | Type   | Required | Default | Description |
|-----------|--------|----------|---------|-------------|
| `content` | string | either¹ | —       | Raw text/markdown to index |
| `path`    | string | either¹ | —       | File path to read and index (content never enters context) |
| `source`  | string | no       | —       | Label for indexed content (used in search filtering) |
| `topic`   | string | no       | auto    | Target topic DB — **pass explicitly when using descriptive labels** |

> ¹ Provide `content` OR `path`, not both.

### Examples

**Index a documentation file by path:**
```
ctx_index(
  path: "/home/hz/Projects/tenn/docs/getting-started/lut-registry.md",
  source: "LUT Registry — Process-Wide Memory Management",
  topic: "docs"
)
```

**Index a source file:**
```
ctx_index(
  path: "/home/hz/Projects/ctx/src/executor.ts",
  source: "PolyglotExecutor — Sandboxed Code Execution",
  topic: "code"
)
```

**Index inline content (API spec, notes, etc.):**
```
ctx_index(
  content: "## Authentication\nAll endpoints require Bearer token...\n## Endpoints\n### GET /api/v1/users\n...",
  source: "Internal API Specification v2",
  topic: "docs"
)
```

**Index MkDocs config:**
```
ctx_index(
  path: "mkdocs.yml",
  source: "MkDocs Navigation Config",
  topic: "docs"
)
```

**Index multiple related files (call once per file):**
```
ctx_index(path: "src/store.ts",    source: "ContentStore — FTS5 Knowledge Base",   topic: "code")
ctx_index(path: "src/executor.ts", source: "PolyglotExecutor — Sandboxed Runner",  topic: "code")
ctx_index(path: "src/server.ts",   source: "MCP Server — Tool Registration",       topic: "code")
```

---

## 5. `ctx_search` — Query the Knowledge Base

Searches indexed content using BM25 ranking. Pass ALL queries in one call.

**When to use**: After indexing with `ctx_index`, `ctx_batch_execute`, or `ctx_fetch_and_index`.

```
plugin:context-mode:context-mode - ctx_search (MCP)(
  queries: ["FTS5 search implementation", "topic routing patterns"],
  source: "ContentStore",
  topic: "code",
  limit: 5
)
```

| Parameter | Type   | Required | Default | Description |
|-----------|--------|----------|---------|-------------|
| `queries` | array  | no       | —       | `string[]` — batch all questions in one call (2-4 terms per query) |
| `source`  | string | no       | —       | Filter to a specific indexed source (partial match) |
| `topic`   | string | no       | all     | Search a specific topic DB; omit to search across all topics |
| `limit`   | number | no       | 3       | Results per query |

### Examples

**Cross-topic search (all DBs):**
```
ctx_search(queries: ["authentication middleware", "session tokens", "RBAC permissions"])
```

**Scoped to a topic:**
```
ctx_search(
  queries: ["navigation structure", "page hierarchy"],
  topic: "docs"
)
```

**Scoped to a specific source:**
```
ctx_search(
  queries: ["registerTool parameters", "tool schema validation"],
  source: "MCP Server",
  topic: "code"
)
```

**High-limit deep search:**
```
ctx_search(
  queries: ["error handling patterns"],
  limit: 10,
  topic: "code"
)
```

---

## 6. `ctx_fetch_and_index` — Fetch URL and Index

Fetches a URL, converts HTML to markdown, indexes into the knowledge base, and returns a ~3KB preview.

**When to use**: Documentation sites, API references, GitHub READMEs, any web content.

```
plugin:context-mode:context-mode - ctx_fetch_and_index (MCP)(
  url: "https://docs.influxdata.com/influxdb/v2/query-data/flux/",
  source: "InfluxDB Flux Query Language Docs",
  topic: "docs"
)
```

| Parameter | Type   | Required | Default | Description |
|-----------|--------|----------|---------|-------------|
| `url`     | string | **yes**  | —       | URL to fetch |
| `source`  | string | no       | —       | Label for indexed content |
| `topic`   | string | no       | auto    | Target topic DB — **pass explicitly for URLs** (URLs never match file-glob patterns) |

### Examples

**Fetch framework documentation:**
```
ctx_fetch_and_index(
  url: "https://react.dev/reference/react/useEffect",
  source: "React useEffect API Reference",
  topic: "docs"
)
```

**Fetch GitHub README:**
```
ctx_fetch_and_index(
  url: "https://github.com/anthropics/claude-code/blob/main/README.md",
  source: "Claude Code README",
  topic: "docs"
)
```

**Fetch and then deep-search:**
```
# Step 1: Fetch
ctx_fetch_and_index(
  url: "https://kubernetes.io/docs/concepts/workloads/pods/",
  source: "Kubernetes Pod Concepts",
  topic: "docs"
)

# Step 2: Query specifics
ctx_search(
  queries: ["pod lifecycle phases", "init containers", "restart policy"],
  source: "Kubernetes Pod",
  topic: "docs"
)
```

---

## 7. `ctx_stats` — Session Statistics

Returns context consumption statistics: bytes returned, per-tool breakdown, call counts, savings ratio.

```
plugin:context-mode:context-mode - ctx_stats (MCP)()
```

No parameters.

---

## 8. `ctx_doctor` — Diagnose Installation

Returns a shell command to execute for diagnostics. Run the returned command via Bash and display as a checklist.

```
plugin:context-mode:context-mode - ctx_doctor (MCP)()
```

No parameters. Run the returned command with Bash.

---

## 9. `ctx_upgrade` — Update to Latest Version

Returns a shell command to execute for upgrading. Run the returned command via Bash. Restart session after.

```
plugin:context-mode:context-mode - ctx_upgrade (MCP)()
```

No parameters. Run the returned command with Bash.

---

## Quick Reference Card

| Task | Tool | Key Params |
|------|------|------------|
| Multi-command research | `ctx_batch_execute` | `commands`, `queries`, `topic` |
| Run code / shell | `ctx_execute` | `language`, `code`, `intent` |
| Analyze a file | `ctx_execute_file` | `path`, `language`, `code` |
| Index docs/content | `ctx_index` | `path` OR `content`, `source`, `topic` |
| Search knowledge base | `ctx_search` | `queries`, `source`, `topic` |
| Fetch & index URL | `ctx_fetch_and_index` | `url`, `source`, `topic` |
| Session stats | `ctx_stats` | — |
| Diagnose install | `ctx_doctor` | — |
| Upgrade | `ctx_upgrade` | — |

## Topic Parameter Cheat Sheet

| Scenario | `topic` needed? | Why |
|----------|-----------------|-----|
| `ctx_index` with file `path` only | Usually no | Path auto-resolves via glob patterns |
| `ctx_index` with descriptive `source` | **Yes** | Labels don't match file-glob patterns |
| `ctx_fetch_and_index` | **Yes** | URLs never match file-glob patterns |
| `ctx_batch_execute` | **Yes** | Source is `batch:label,...` — won't match globs |
| `ctx_execute` | N/A | No topic param — uses ephemeral store |
| `ctx_search` | Optional | Omit to search all topics; set to scope |
