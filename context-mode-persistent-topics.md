# context-mode Fork: Persistent Topic-Separated Knowledge Base

## Plan Version: 1.0 | Date: 2026-03-14

---

## 1. Problem Statement

context-mode v1.0.21 stores all indexed content in a single ephemeral SQLite DB
at `/tmp/context-mode-${pid}.db`. This means:

- All indexed knowledge is **lost** when the session ends
- Every new conversation starts from zero — re-indexing the same docs, code, research
- No separation between **domains** (documentation, research, code, data pipeline)
- Cross-session accumulated knowledge is impossible

## 2. Goal

Transform context-mode into a **persistent, topic-partitioned knowledge base** that:

1. Stores DBs in the **project directory** (survives sessions)
2. Separates content by **topic** (mkdocs, research, python, modules, data, general)
3. Routes content to the correct topic DB **automatically** (via config patterns)
4. Supports **cross-topic search** and **topic-scoped search**
5. Falls back to ephemeral `/tmp` behavior when no config exists (zero breaking changes)

---

## 3. Architecture Overview

```
                          context-mode.json (project root)
                                   │
                          loadTopicConfig()
                                   │
                          ┌────────▼────────┐
                          │ TopicStoreManager│
                          │   (replaces      │
                          │    singleton)    │
                          └────────┬────────┘
                                   │
               ┌───────────────────┼───────────────────┐
               │                   │                   │
     ┌─────────▼──────┐ ┌─────────▼──────┐ ┌─────────▼──────┐
     │ ContentStore    │ │ ContentStore    │ │ ContentStore    │
     │ mkdocs.db       │ │ research.db     │ │ python.db       │
     │ (docs, md, yml) │ │ (papers, bib)   │ │ (src/**/*.py)   │
     └────────────────┘ └────────────────┘ └────────────────┘
               │                   │                   │
     ┌─────────▼──────┐ ┌─────────▼──────┐ ┌─────────▼──────┐
     │ ContentStore    │ │ ContentStore    │ │ ContentStore    │
     │ modules.db      │ │ data.db         │ │ general.db      │
     │ (Part 0 impl)   │ │ (ETL pipeline)  │ │ (catch-all)     │
     └────────────────┘ └────────────────┘ └────────────────┘

Storage: .context-mode/   (in project root, gitignored)
```

### Data Flow

```
Tool call (ctx_batch_execute, ctx_index, ctx_fetch_and_index)
  │
  ├─ explicit topic param?  ──yes──▶ getStore("research")
  │
  ├─ source label matches pattern? ──yes──▶ getStoreForSource("src/data/etl_fetch.py")
  │                                                  ↓ matches "src/data/**"
  │                                            getStore("data")
  │
  └─ no match ──▶ getStore(default_topic)  ──▶ general.db


Tool call (ctx_search)
  │
  ├─ topic specified?  ──yes──▶ search single topic DB
  │
  └─ no topic ──▶ searchAll() ──▶ round-robin merge from all open topic DBs
```

---

## 4. Files Overview

### New Files (3)

| File | Purpose | Lines (est.) |
|------|---------|-------------|
| `src/topic-config.ts` | Config loader + topic resolver (glob matching) | ~120 |
| `src/topic-store-manager.ts` | Multi-store manager replacing singleton | ~200 |
| `src/glob-match.ts` | Simple glob→regex converter (no external deps) | ~50 |

### Modified Files (2)

| File | Changes | Impact |
|------|---------|--------|
| `src/server.ts` | Replace `_store` singleton with `TopicStoreManager`; add optional `topic` param to 4 tools; update shutdown | Medium-high |
| `src/types.ts` | Add `TopicConfig`, `TopicDefinition`, `AggregatedStoreStats` interfaces | Low |

### Unchanged Files

| File | Why unchanged |
|------|---------------|
| `src/store.ts` | Constructor already accepts `dbPath?`. `close()` vs `cleanup()` already differentiated. No changes needed. |
| `src/db-base.ts` | Foundation utilities remain valid |
| `src/session/db.ts` | SessionDB is independent, already persistent |
| `src/executor.ts` | Sandbox execution is orthogonal |
| `src/security.ts` | Security policies unchanged |

---

## 5. Detailed Design

### 5.1 `src/topic-config.ts`

```typescript
export interface TopicDefinition {
  description?: string;
  patterns?: string[];       // glob patterns for auto-routing from source labels
}

export interface TopicConfig {
  storage_dir: string;       // default: ".context-mode"
  default_topic: string;     // default: "general"
  topics: Record<string, TopicDefinition>;
}

/**
 * Search order for config file:
 *   1. ${projectDir}/context-mode.json
 *   2. ${projectDir}/.claude/context-mode.json
 *   3. null (fallback to ephemeral mode)
 */
export function loadTopicConfig(projectDir: string): TopicConfig | null;

/**
 * Match a source label against topic patterns.
 * Returns topic name or null (caller falls back to default_topic).
 *
 * Pattern matching: iterate topics in declaration order,
 * first matching pattern wins.
 */
export function resolveTopicFromSource(
  config: TopicConfig,
  source: string,
): string | null;
```

### 5.2 `src/glob-match.ts`

Minimal glob→regex converter supporting:
- `*` → match anything except `/`
- `**` → match anything including `/`
- `?` → match single char
- `*.py`, `src/**/*.py`, `docs/**` patterns

No external dependencies. ~50 lines.

### 5.3 `src/topic-store-manager.ts`

```typescript
export class TopicStoreManager {
  #stores: Map<string, ContentStore>;
  #config: TopicConfig | null;
  #projectDir: string;
  #storageDir: string;           // resolved absolute path
  #ephemeralFallback: boolean;   // true when no config found

  constructor(projectDir?: string);

  /** Get or create store for explicit topic name */
  getStore(topic?: string): ContentStore;

  /** Resolve topic from source label, then get store */
  getStoreForSource(source: string): ContentStore;

  /** Search across ALL open topic stores, merge results */
  searchAll(
    query: string,
    limit: number,
    source?: string,
  ): Array<SearchResult & { topic: string }>;

  /** searchWithFallback across all stores */
  searchWithFallbackAll(
    query: string,
    limit: number,
    source?: string,
  ): Array<SearchResult & { topic: string }>;

  /** Aggregate stats from all open stores */
  getAggregatedStats(): {
    topics: Record<string, StoreStats>;
    total: StoreStats;
    persistent: boolean;
  };

  /** List sources across all stores */
  listAllSources(): Array<{ topic: string; label: string; chunkCount: number }>;

  /** Graceful shutdown: close() for persistent, cleanup() for ephemeral */
  shutdown(): void;
}
```

**Cross-topic search strategy:**

BM25 scores are NOT comparable across different FTS5 databases (each has independent
document frequency statistics). Two options:

| Strategy | Pros | Cons |
|----------|------|------|
| **Round-robin interleave** | Predictable, fair representation from each topic | May return irrelevant topic results |
| **Score normalization** | Better relevance ranking | Fragile with small corpora, complex |

**Recommendation: Round-robin interleave for v1.** Each topic contributes up to
`ceil(limit / numTopics)` results, interleaved by per-topic rank. Results include
a `topic` field so the consumer knows where each came from.

### 5.4 `src/server.ts` Modifications

#### 5.4.1 Replace singleton (lines 50–80)

```typescript
// BEFORE:
let _store: ContentStore | null = null;
function getStore(): ContentStore {
  if (!_store) _store = new ContentStore();
  maybeIndexSessionEvents(_store);
  return _store;
}

// AFTER:
import { TopicStoreManager } from "./topic-store-manager.js";

let _manager: TopicStoreManager | null = null;

function getManager(): TopicStoreManager {
  if (!_manager) {
    _manager = new TopicStoreManager(process.env.CLAUDE_PROJECT_DIR);
  }
  return _manager;
}

// Backward-compatible wrapper — existing getStore() callers work unchanged
function getStore(topic?: string, source?: string): ContentStore {
  const mgr = getManager();
  if (topic) return mgr.getStore(topic);
  if (source) return mgr.getStoreForSource(source);
  return mgr.getStore(); // default topic
}
```

#### 5.4.2 Add `topic` parameter to tools (all optional — backward compatible)

**ctx_index** (line 756):
```typescript
// Add to schema:
topic: z.string().optional().describe(
  "Topic DB to index into (from context-mode.json). Auto-resolved from source if omitted."
),
// In handler:
const store = getStore(topic, source);
```

**ctx_search** (line 850):
```typescript
// Add to schema:
topic: z.string().optional().describe(
  "Search a specific topic DB. Omit to search across all topics."
),
// In handler:
if (topic) {
  const store = getStore(topic);
  // single-store search (existing logic)
} else {
  const mgr = getManager();
  results = mgr.searchWithFallbackAll(query, limit, source);
  // results include { ...SearchResult, topic: string }
}
```

**ctx_batch_execute** (line 1193):
```typescript
// Add to schema:
topic: z.string().optional().describe(
  "Topic DB for indexing batch output. Auto-resolved from labels if omitted."
),
// In handler — pass topic to indexStdout() and intentSearch()
```

**ctx_fetch_and_index** (line 1066):
```typescript
// Add to schema:
topic: z.string().optional().describe(
  "Topic DB to store fetched content."
),
// In handler:
const store = getStore(topic, source);
```

#### 5.4.3 Update helper functions

**indexStdout()** — add topic parameter:
```typescript
function indexStdout(stdout: string, source: string, topic?: string) {
  const store = getStore(topic, source);
  // ... rest unchanged
}
```

**intentSearch()** — add topic parameter:
```typescript
function intentSearch(stdout: string, intent: string, source: string, topic?: string) {
  const store = getStore(topic, source);
  // ... rest uses store.indexPlainText(), store.searchWithFallback()
}
```

#### 5.4.4 Update ctx_stats

Show per-topic breakdown when persistent mode is active:
```
### Knowledge Base (persistent)
| Topic | Sources | Chunks | DB Size |
|-------|---------|--------|---------|
| python | 23 | 456 | 1.2MB |
| research | 8 | 234 | 0.8MB |
| ...
```

#### 5.4.5 Update shutdown (lines 1723–1737)

```typescript
// BEFORE:
if (_store) _store.cleanup();

// AFTER:
if (_manager) _manager.shutdown();
```

### 5.5 `src/types.ts` Additions

```typescript
export interface TopicSearchResult extends SearchResult {
  topic: string;  // which topic DB this result came from
}

export interface AggregatedStoreStats {
  topics: Record<string, StoreStats>;
  total: StoreStats;
  persistent: boolean;
  storageDir?: string;
}
```

---

## 6. Example Config (`context-mode.json`)

For the TENN project:

```json
{
  "storage_dir": ".context-mode",
  "default_topic": "general",
  "topics": {
    "mkdocs": {
      "description": "MkDocs documentation site and markdown content",
      "patterns": ["*.md", "mkdocs.yml", "docs/**", "documentation/**"]
    },
    "research": {
      "description": "Academic papers, bibliography, and thesis materials",
      "patterns": ["*.bib", "*.pdf", "documentation/diss/**", "sources/**"]
    },
    "python": {
      "description": "Python source code and utilities",
      "patterns": ["src/**/*.py", "*.py", "src/utils.py", "src/api/**"]
    },
    "modules": {
      "description": "TENN Part 0 module implementations",
      "patterns": ["src/modules/**"]
    },
    "data": {
      "description": "ETL pipeline, data operations, InfluxDB queries",
      "patterns": ["src/data/**", "data.py", "config/*.yaml"]
    },
    "infra": {
      "description": "Kubernetes, Docker, deployment configurations",
      "patterns": ["k8s/**", "*.Dockerfile", "docker-compose*", "helm/**"]
    },
    "general": {
      "description": "Catch-all for unmatched content"
    }
  }
}
```

---

## 7. Decisions Required

### DECISION 1: Config file location

| Option | Path | Pros | Cons |
|--------|------|------|------|
| **A** | `context-mode.json` (project root) | Visible, easy to find | Adds file to project root |
| **B** | `.claude/context-mode.json` | Clean, grouped with Claude config | Hidden, less discoverable |
| **C** | Both (search A first, fallback to B) | Flexible | Confusion about which takes precedence |

**Recommendation: Option C** — search project root first, then `.claude/`.

User decision: Option C

### DECISION 2: Storage directory location

| Option | Path | Pros | Cons |
|--------|------|------|------|
| **A** | `.context-mode/` (project root) | Visible, consistent with config name | Visible in file tree |
| **B** | `.claude/context-mode/` | Grouped with Claude data | Nested |
| **C** | Configurable via `storage_dir` in config | Maximum flexibility | Needs default anyway |

**Recommendation: Option C** with default `.context-mode/`. The config `storage_dir`
is relative to project root unless it starts with `/` or `~`.

User decision: Option C

### DECISION 3: Cross-topic search behavior (when `topic` is omitted in ctx_search)

| Option | Behavior | Pros | Cons |
|--------|----------|------|------|
| **A** | Search ALL topic DBs, round-robin merge | Complete results | May be slow with many topics |
| **B** | Search only OPEN (already loaded) topic DBs | Fast, no cold-start | May miss results |
| **C** | Search all topics but lazy-open them | Complete, cached after first search | First search may be slow |

**Recommendation: Option C** — lazy-open all topic DBs on first cross-topic search.
After that, all stores are cached in memory. SQLite open is ~1ms per DB.

User decision: Option C

### DECISION 4: What happens to ephemeral session data?

When persistent mode is active, should `maybeIndexSessionEvents()` (the session
continuity feature) index into the default topic DB or keep using an ephemeral store?

| Option | Behavior | Pros | Cons |
|--------|----------|------|------|
| **A** | Index session events into default topic | Everything persists | Session noise pollutes knowledge base |
| **B** | Keep a separate ephemeral store for session events | Clean separation | Two storage modes coexist |
| **C** | Disable session event indexing in persistent mode | Simplest | Loses session continuity feature |

**Recommendation: Option B** — session events are transient by nature. Keep ephemeral.

User decision: Option B

### DECISION 5: DB growth management

Persistent DBs will grow indefinitely. How to handle?

| Option | Mechanism | Pros | Cons |
|--------|-----------|------|------|
| **A** | No management (user runs manual cleanup) | Simple | DBs grow forever |
| **B** | `max_age_days` per topic in config | Automatic pruning | Needs timestamp tracking |
| **C** | `max_size_mb` per topic in config | Size-bounded | May lose useful content |
| **D** | New tool `ctx_prune` for manual cleanup | User-controlled, explicit | Requires new tool |

**Recommendation: Option D** for v1 (keep it simple). Add `max_age_days` in v2.
Also extend `ctx_stats` to show per-topic disk usage so users know when to prune.

User decision: Your recommendation

### DECISION 6: How to handle the fork

The plugin is managed by Claude Code's plugin system at
`~/.claude/plugins/cache/context-mode/context-mode/1.0.21/`.

| Option | Approach | Pros | Cons |
|--------|----------|------|------|
| **A** | Fork on GitHub, modify, point plugin config to fork | Clean, updatable | Need to maintain fork |
| **B** | Modify in-place in plugin cache | Quick | Overwritten on plugin update |
| **C** | Fork locally, symlink into plugin cache | Local dev, testable | Manual symlink management |
| **D** | Clone fork to ~/Projects/, develop there, install via npm link | Best dev workflow | Needs plugin reconfiguration |

**Recommendation: Option D** — clone fork to `~/Projects/ctx/`, develop and
test there, then configure Claude Code to use local install instead of npm package.

User decision: Option D

### DECISION 7: Pattern matching — source labels vs file paths

The `source` parameter in tool calls contains either:
- A file path (from `ctx_index path="/home/hz/Projects/tenn/src/data/etl_fetch.py"`)
- A descriptive label (from `ctx_batch_execute` command labels like "Build output")
- A URL (from `ctx_fetch_and_index`)

Patterns need to match against **source labels**. Should we:

| Option | Behavior | Pros | Cons |
|--------|----------|------|------|
| **A** | Match against source as-is | Simple | Full paths won't match `src/**` |
| **B** | Strip project dir prefix, then match | `src/data/etl.py` matches `src/data/**` | Needs projectDir knowledge |
| **C** | Match against both full path and relative path | Robust | Slightly more complex |

**Recommendation: Option B** — strip `projectDir` prefix from source labels before
matching. This makes patterns intuitive: `src/data/**` matches any file in that subtree.
Non-path sources (labels, URLs) match as-is.

User decision: Option B

---

## 8. Implementation Order

### Phase 1: Foundation (no server.ts changes yet)

1. **`src/glob-match.ts`** — glob→regex converter, unit testable
2. **`src/topic-config.ts`** — config loader + topic resolver, unit testable
3. **Add types to `src/types.ts`** — TopicSearchResult, AggregatedStoreStats
4. **`src/topic-store-manager.ts`** — multi-store manager, testable with mock configs

### Phase 2: Integration

5. **`src/server.ts`** — replace singleton, wire topic params
6. **Update `indexStdout()` and `intentSearch()`** — pass topic through
7. **Update `ctx_stats`** — show per-topic breakdown
8. **Update shutdown** — manager.shutdown()

### Phase 3: Polish

9. **Auto-create `.context-mode/.gitignore`** on first store creation
10. **Add `ctx_topics` tool** (optional) — list configured topics, their patterns, DB sizes
11. **Build and bundle** — `npm run build && npm run bundle`
12. **Test** — manual testing with TENN project config

---

## 9. Build & Test

```bash
# In the forked repo:
npm run build          # tsc → build/
npm run bundle         # esbuild → server.bundle.mjs + cli.bundle.mjs

# The bundle command (from package.json):
esbuild src/server.ts --bundle --platform=node --target=node18 \
  --format=esm --outfile=server.bundle.mjs \
  --external:better-sqlite3 --external:turndown \
  --external:turndown-plugin-gfm --external:@mixmark-io/domino \
  --minify

# Run tests:
npm test               # vitest run
```

### Local development testing

```bash
# Option 1: Symlink server.bundle.mjs into plugin cache
ln -sf ~/Projects/context-mode/server.bundle.mjs \
  ~/.claude/plugins/cache/context-mode/context-mode/1.0.21/server.bundle.mjs

# Option 2: Modify ~/.claude/settings.json to point MCP server at local fork
# (check Claude Code MCP server configuration docs)
```

---

## 10. Fallback / Migration

| Scenario | Behavior |
|----------|----------|
| No `context-mode.json` exists | Ephemeral mode — identical to upstream v1.0.21 |
| Config exists but `topics` is empty | Single persistent DB at `{storage_dir}/general.db` |
| `topic` param passed but no config | Ignored, uses ephemeral mode |
| Upstream updates | Fork needs manual merge — only `server.ts` has significant changes |

---

## 11. Risk Assessment

| Risk | Severity | Mitigation |
|------|----------|------------|
| Multiple Claude sessions write to same topic DB simultaneously | Low | SQLite WAL mode handles concurrent readers. Writers serialize via built-in locking. Acceptable for this use case. |
| DB corruption from unclean shutdown | Low | WAL mode with NORMAL synchronous is crash-safe. SQLite auto-recovers on next open. |
| Storage growth | Medium | Phase 1: `ctx_stats` shows sizes. Phase 2: `ctx_prune` or `max_age_days`. |
| Pattern conflicts (source matches multiple topics) | Low | First-match wins (topic declaration order). Document this. |
| Upstream divergence makes merging hard | Medium | Changes are isolated: 3 new files + localized `server.ts` edits. The singleton→manager swap is the only structural change. |
| Performance with many topic DBs open | Low | Each SQLite connection is ~50KB RAM. 10 topics = 500KB. Negligible. |

---

## 12. File Inventory (Ready for Implementation)

```
src/
├── glob-match.ts           ← NEW (Phase 1, Step 1)
├── topic-config.ts         ← NEW (Phase 1, Step 2)
├── topic-store-manager.ts  ← NEW (Phase 1, Step 4)
├── types.ts                ← MODIFY (Phase 1, Step 3)
├── server.ts               ← MODIFY (Phase 2, Steps 5-8)
├── store.ts                ← UNCHANGED
├── db-base.ts              ← UNCHANGED
├── executor.ts             ← UNCHANGED
├── security.ts             ← UNCHANGED
├── runtime.ts              ← UNCHANGED
├── lifecycle.ts            ← UNCHANGED
├── exit-classify.ts        ← UNCHANGED
├── cli.ts                  ← UNCHANGED
├── session/
│   └── db.ts               ← UNCHANGED
└── ...

Project root:
├── context-mode.json       ← NEW (user creates per-project)
└── .context-mode/          ← NEW (auto-created by TopicStoreManager)
    ├── .gitignore           ← NEW (auto-created: *.db*)
    ├── mkdocs.db
    ├── research.db
    ├── python.db
    ├── modules.db
    ├── data.db
    ├── infra.db
    └── general.db
```
