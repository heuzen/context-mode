# Persistent Topic-Separated Knowledge Base

This document explains the persistent topic-separated knowledge base feature added to context-mode. It allows indexed content to survive across sessions and be organized into topic-specific SQLite databases.

## How It Works

By default, context-mode stores all indexed content in a single ephemeral SQLite database at `/tmp/context-mode-<pid>.db`. When the session ends, everything is lost.

With this feature, you place a `context-mode.json` config file in your project. context-mode detects it automatically and switches to **persistent mode**: each topic gets its own SQLite database stored in your project directory. Content indexed in one session is available in the next.

When no config file exists, behavior is identical to upstream context-mode. Zero breaking changes.

## Quick Start

### 1. Create `context-mode.json` in your project root

```json
{
  "storage_dir": ".context-mode",
  "default_topic": "general",
  "topics": {
    "docs": {
      "description": "Documentation and markdown files",
      "patterns": ["*.md", "docs/**", "mkdocs.yml"]
    },
    "python": {
      "description": "Python source code",
      "patterns": ["*.py", "src/**/*.py"]
    },
    "data": {
      "description": "Data pipeline and ETL",
      "patterns": ["src/data/**", "data/**", "*.csv"]
    },
    "general": {
      "description": "Catch-all for unmatched content"
    }
  }
}
```

### 2. Add `.context-mode/` to your `.gitignore`

context-mode auto-creates a `.gitignore` inside `.context-mode/` that excludes `*.db`, `*.db-wal`, and `*.db-shm`. However, you should also add `.context-mode/` to your project's root `.gitignore` to keep the directory itself out of version control:

```
# .gitignore
.context-mode/
```

### 3. Use context-mode as usual

No changes to your workflow. The MCP tools (`ctx_batch_execute`, `ctx_index`, `ctx_search`, `ctx_fetch_and_index`) work exactly as before, but now content persists and is routed to topic databases automatically.

## Config File Reference

### Location

context-mode searches for the config file in two locations (first match wins):

1. `<project_root>/context-mode.json`
2. `<project_root>/.claude/context-mode.json`

If neither exists, context-mode runs in ephemeral mode (original behavior).

### Schema

```json
{
  "storage_dir": ".context-mode",
  "default_topic": "general",
  "topics": {
    "<topic_name>": {
      "description": "Human-readable description (optional)",
      "patterns": ["glob-pattern-1", "glob-pattern-2"]
    }
  }
}
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `storage_dir` | string | `".context-mode"` | Directory for topic databases. Relative paths resolve from the project root. Absolute paths and `~/` paths are supported. |
| `default_topic` | string | `"general"` | Topic used when no pattern matches the source label. |
| `topics` | object | `{}` | Map of topic names to definitions. Declaration order matters for pattern priority. |

### Topic Definition

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `description` | string | No | Human-readable description shown in `ctx_stats`. |
| `patterns` | string[] | No | Glob patterns for auto-routing. A topic without patterns only receives explicitly routed content and serves as the catch-all if it matches `default_topic`. |

### Glob Pattern Syntax

Patterns match against **source labels** (the `source` parameter in tool calls). Absolute file paths have the project directory prefix stripped before matching, so patterns use relative paths.

| Pattern | Matches |
|---------|---------|
| `*.py` | Any `.py` file in the project root |
| `src/**/*.py` | Any `.py` file anywhere under `src/` |
| `docs/**` | Anything under `docs/` |
| `mkdocs.yml` | Exact filename |
| `*.md` | Any markdown file in the project root |
| `src/data/**` | Anything under `src/data/` |

Supported wildcards:

- `*` matches anything except `/`
- `**` matches anything including `/` (recursive)
- `?` matches a single character

### Pattern Priority

Topics are matched in **declaration order**. The first topic with a matching pattern wins. If no pattern matches, content goes to `default_topic`.

This means you should declare more specific topics before general ones:

```json
{
  "topics": {
    "data": {
      "patterns": ["src/data/**"]
    },
    "python": {
      "patterns": ["src/**/*.py"]
    },
    "general": {}
  }
}
```

Here, `src/data/etl.py` matches `data` (first match), not `python`.

## Tool Parameters

All four indexing/search tools accept an optional `topic` parameter:

### `ctx_index`

```
topic: string (optional)
```

Explicitly route indexed content to a specific topic DB. When omitted, the topic is auto-resolved from the `source` parameter using pattern matching.

### `ctx_search`

```
topic: string (optional)
```

Search a specific topic DB. When omitted, searches **across all topic databases** using round-robin interleaving (each topic contributes results, interleaved by rank).

### `ctx_batch_execute`

```
topic: string (optional)
```

Route all batch output to a specific topic DB. When omitted, auto-resolved from the batch source label.

### `ctx_fetch_and_index`

```
topic: string (optional)
```

Route fetched web content to a specific topic DB. When omitted, auto-resolved from the `source` or URL.

## Cross-Topic Search

When `ctx_search` is called without a `topic` parameter and persistent mode is active, context-mode searches all topic databases simultaneously.

Results are merged using **round-robin interleaving**: each topic contributes results interleaved by per-topic BM25 rank. This ensures fair representation from every topic rather than one topic dominating. Each result includes a `topic` field indicating which database it came from.

Topic databases are lazy-opened on first cross-topic search. If a configured topic has no `.db` file on disk yet (nothing indexed into it), it is skipped. After first open, all stores are cached in memory. SQLite open is ~1ms per DB.

## Session Events

Session events (file edits, git operations, user decisions tracked by the SessionStart hook) are **always stored in an ephemeral database**, even when persistent mode is active. This prevents transient session noise from polluting the long-lived topic knowledge bases.

## Storage and Cleanup

### Where databases live

In persistent mode, databases are stored at `<project_root>/<storage_dir>/`:

```
.context-mode/
  .gitignore       # auto-created: *.db, *.db-wal, *.db-shm
  docs.db
  python.db
  data.db
  general.db
```

Each topic gets its own SQLite database using WAL mode. Multiple sessions can read concurrently. Writers serialize via SQLite's built-in locking.

### Monitoring size

Use `ctx_stats` to see per-topic breakdown:

```
### Knowledge Base (persistent)

Storage: `/home/user/my-project/.context-mode`

| Topic   | Sources | Chunks | DB Size |
|---------|--------:|-------:|--------:|
| python  |      23 |    456 |   1.2MB |
| docs    |      15 |    234 |   0.8MB |
| data    |       8 |    120 |   0.4MB |
| general |       3 |     45 |   0.1MB |
| Total   |      49 |    855 |         |
```

### Manual cleanup

To clear a specific topic, delete its database file:

```bash
rm .context-mode/data.db .context-mode/data.db-wal .context-mode/data.db-shm
```

To clear everything:

```bash
rm -rf .context-mode/
```

context-mode recreates the directory and `.gitignore` automatically on next use.

## Example Configurations

### Python Data Science Project

```json
{
  "storage_dir": ".context-mode",
  "default_topic": "general",
  "topics": {
    "notebooks": {
      "description": "Jupyter notebooks and analysis",
      "patterns": ["*.ipynb", "notebooks/**"]
    },
    "models": {
      "description": "ML model code",
      "patterns": ["models/**", "src/models/**"]
    },
    "data": {
      "description": "Data loading and preprocessing",
      "patterns": ["data/**", "src/data/**", "*.csv", "*.parquet"]
    },
    "docs": {
      "description": "Documentation",
      "patterns": ["*.md", "docs/**"]
    },
    "general": {}
  }
}
```

### Full-Stack Web Application

```json
{
  "storage_dir": ".context-mode",
  "default_topic": "general",
  "topics": {
    "frontend": {
      "description": "React frontend",
      "patterns": ["src/components/**", "src/pages/**", "*.tsx", "*.jsx", "*.css"]
    },
    "api": {
      "description": "Backend API",
      "patterns": ["api/**", "src/api/**", "routes/**"]
    },
    "database": {
      "description": "Database schemas and migrations",
      "patterns": ["migrations/**", "prisma/**", "*.sql"]
    },
    "infra": {
      "description": "Infrastructure and deployment",
      "patterns": ["k8s/**", "*.Dockerfile", "docker-compose*", ".github/**"]
    },
    "docs": {
      "description": "Documentation",
      "patterns": ["*.md", "docs/**"]
    },
    "general": {}
  }
}
```

### Academic Research Project

```json
{
  "storage_dir": ".context-mode",
  "default_topic": "general",
  "topics": {
    "research": {
      "description": "Papers, bibliography, and thesis materials",
      "patterns": ["*.bib", "*.pdf", "papers/**", "thesis/**"]
    },
    "mkdocs": {
      "description": "Documentation site",
      "patterns": ["*.md", "mkdocs.yml", "docs/**"]
    },
    "code": {
      "description": "Source code and utilities",
      "patterns": ["src/**/*.py", "*.py"]
    },
    "data": {
      "description": "Datasets and pipeline configs",
      "patterns": ["data/**", "config/*.yaml"]
    },
    "infra": {
      "description": "Kubernetes and deployment",
      "patterns": ["k8s/**", "helm/**", "*.Dockerfile"]
    },
    "general": {}
  }
}
```

## Integration with Local Fork

If you are developing against a local fork of context-mode (rather than the npm package), configure Claude Code to use your local build:

```bash
# Build the fork
cd ~/Projects/ctx
npm run build && npm run bundle

# Symlink the bundle into the plugin cache
ln -sf ~/Projects/ctx/server.bundle.mjs \
  ~/.claude/plugins/cache/context-mode/context-mode/1.0.21/server.bundle.mjs
```

Or modify `~/.claude/settings.json` to point the MCP server at your local fork.

## Architecture Summary

```
context-mode.json          Config file (project root or .claude/)
        |
  loadTopicConfig()        Parsed into TopicConfig
        |
  TopicStoreManager        Replaces singleton ContentStore
        |
   getStore(topic?)        Routes to topic-specific SQLite DB
   getStoreForSource(src)  Auto-resolves topic via glob patterns
   searchWithFallbackAll() Cross-topic round-robin search
        |
  .context-mode/           Storage directory (auto-created)
    docs.db                One SQLite+FTS5 DB per topic
    python.db
    general.db
```

### New Files

| File | Purpose |
|------|---------|
| `src/glob-match.ts` | Glob-to-regex converter (`*`, `**`, `?`). No dependencies. |
| `src/topic-config.ts` | Config loader and source-to-topic resolver. |
| `src/topic-store-manager.ts` | Multi-store manager with cross-topic search. |

### Modified Files

| File | Changes |
|------|---------|
| `src/types.ts` | Added `TopicSearchResult` and `AggregatedStoreStats` interfaces. |
| `src/server.ts` | Replaced singleton with `TopicStoreManager`. Added `topic` parameter to `ctx_index`, `ctx_search`, `ctx_batch_execute`, `ctx_fetch_and_index`. Added per-topic breakdown to `ctx_stats`. |
