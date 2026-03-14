/**
 * topic-store-manager — Multi-store manager for topic-partitioned knowledge bases.
 *
 * Replaces the singleton ContentStore with a manager that:
 * - Routes content to topic-specific SQLite DBs based on config patterns
 * - Supports cross-topic search (round-robin interleave)
 * - Falls back to ephemeral /tmp behavior when no config exists
 * - Keeps session events in a separate ephemeral store (Decision 4: Option B)
 */

import { ContentStore } from "./store.js";
import { loadTopicConfig, resolveTopicFromSource } from "./topic-config.js";
import type { TopicConfig } from "./topic-config.js";
import type { SearchResult, StoreStats, TopicSearchResult, AggregatedStoreStats } from "./types.js";
import { existsSync, mkdirSync, writeFileSync, statSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";
import { homedir } from "node:os";

export class TopicStoreManager {
  #stores: Map<string, ContentStore> = new Map();
  #config: TopicConfig | null;
  #projectDir: string;
  #storageDir: string;
  #ephemeralFallback: boolean;

  constructor(projectDir?: string) {
    this.#projectDir = projectDir ?? process.cwd();
    this.#config = loadTopicConfig(this.#projectDir);

    if (this.#config) {
      // Resolve storage_dir relative to project root (unless absolute or ~)
      let dir = this.#config.storage_dir;
      if (dir.startsWith("~")) {
        dir = join(homedir(), dir.slice(1));
      } else if (!isAbsolute(dir)) {
        dir = resolve(this.#projectDir, dir);
      }
      this.#storageDir = dir;
      this.#ephemeralFallback = false;
    } else {
      this.#storageDir = "";
      this.#ephemeralFallback = true;
    }
  }

  /** Whether the manager is in persistent mode (config found). */
  get persistent(): boolean {
    return !this.#ephemeralFallback;
  }

  /** The resolved storage directory (empty string if ephemeral). */
  get storageDir(): string {
    return this.#storageDir;
  }

  /** The loaded config, or null if ephemeral. */
  get config(): TopicConfig | null {
    return this.#config;
  }

  /**
   * Get or create a ContentStore for a specific topic.
   * In ephemeral mode, returns a single shared store (PID-based /tmp path).
   */
  getStore(topic?: string): ContentStore {
    if (this.#ephemeralFallback) {
      // Ephemeral: single store, keyed as "__ephemeral__"
      const key = "__ephemeral__";
      if (!this.#stores.has(key)) {
        this.#stores.set(key, new ContentStore());
      }
      return this.#stores.get(key)!;
    }

    const resolvedTopic = topic ?? this.#config!.default_topic;
    if (this.#stores.has(resolvedTopic)) {
      return this.#stores.get(resolvedTopic)!;
    }

    // Ensure storage directory exists with .gitignore
    this.#ensureStorageDir();

    const dbPath = join(this.#storageDir, `${resolvedTopic}.db`);
    const store = new ContentStore(dbPath);
    this.#stores.set(resolvedTopic, store);
    return store;
  }

  /**
   * Resolve topic from source label via pattern matching, then get store.
   * Falls back to default topic if no pattern matches.
   */
  getStoreForSource(source: string): ContentStore {
    if (this.#ephemeralFallback || !this.#config) {
      return this.getStore();
    }

    const topic = resolveTopicFromSource(this.#config, source, this.#projectDir);
    return this.getStore(topic ?? this.#config.default_topic);
  }

  /**
   * Search across ALL topic stores, round-robin interleaved.
   * Lazy-opens all configured topic DBs on first cross-topic search (Decision 3: Option C).
   */
  searchAll(
    query: string,
    limit: number,
    source?: string,
  ): TopicSearchResult[] {
    const stores = this.#getAllStores();
    return this.#roundRobinSearch(stores, (store) => store.search(query, limit, source));
  }

  /**
   * searchWithFallback across all stores, round-robin interleaved.
   */
  searchWithFallbackAll(
    query: string,
    limit: number,
    source?: string,
  ): TopicSearchResult[] {
    const stores = this.#getAllStores();
    return this.#roundRobinSearch(stores, (store) => store.searchWithFallback(query, limit, source));
  }

  /**
   * Aggregate stats from all open stores.
   */
  getAggregatedStats(): AggregatedStoreStats {
    const topics: Record<string, StoreStats> = {};
    const total: StoreStats = { sources: 0, chunks: 0, codeChunks: 0 };

    for (const [name, store] of this.#stores) {
      if (name === "__ephemeral__") continue;
      const stats = store.getStats();
      topics[name] = stats;
      total.sources += stats.sources;
      total.chunks += stats.chunks;
      total.codeChunks += stats.codeChunks;
    }

    return {
      topics,
      total,
      persistent: this.persistent,
      storageDir: this.persistent ? this.#storageDir : undefined,
    };
  }

  /**
   * Get DB file sizes for each topic (persistent mode only).
   */
  getTopicSizes(): Record<string, number> {
    if (this.#ephemeralFallback) return {};
    const sizes: Record<string, number> = {};
    for (const [name] of this.#stores) {
      if (name === "__ephemeral__") continue;
      const dbPath = join(this.#storageDir, `${name}.db`);
      try {
        sizes[name] = statSync(dbPath).size;
      } catch {
        sizes[name] = 0;
      }
    }
    return sizes;
  }

  /**
   * List sources across all open stores.
   */
  listAllSources(): Array<{ topic: string; label: string; chunkCount: number }> {
    const result: Array<{ topic: string; label: string; chunkCount: number }> = [];
    for (const [name, store] of this.#stores) {
      if (name === "__ephemeral__") continue;
      for (const src of store.listSources()) {
        result.push({ topic: name, label: src.label, chunkCount: src.chunkCount });
      }
    }
    return result;
  }

  /**
   * Graceful shutdown.
   * Persistent stores: close() (keep DB files).
   * Ephemeral stores: cleanup() (delete DB files).
   */
  shutdown(): void {
    for (const [name, store] of this.#stores) {
      try {
        if (name === "__ephemeral__") {
          store.cleanup();
        } else {
          store.close();
        }
      } catch { /* best-effort */ }
    }
    this.#stores.clear();
  }

  // ── Private helpers ──

  /**
   * Get all stores (open existing + lazy-open uncached topic DBs).
   * Only opens DBs that actually exist on disk — doesn't create empty ones.
   */
  #getAllStores(): Map<string, ContentStore> {
    if (this.#ephemeralFallback || !this.#config) {
      return this.#stores;
    }

    // Lazy-open any configured topic DBs that exist on disk but aren't loaded yet
    for (const topicName of Object.keys(this.#config.topics)) {
      if (this.#stores.has(topicName)) continue;
      const dbPath = join(this.#storageDir, `${topicName}.db`);
      if (existsSync(dbPath)) {
        this.getStore(topicName); // creates and caches
      }
    }

    return this.#stores;
  }

  /**
   * Round-robin interleave search results from multiple stores.
   * Each topic contributes up to ceil(limit/numTopics) results.
   */
  #roundRobinSearch(
    stores: Map<string, ContentStore>,
    searchFn: (store: ContentStore) => SearchResult[],
  ): TopicSearchResult[] {
    const perTopic: Array<{ topic: string; results: SearchResult[] }> = [];

    for (const [name, store] of stores) {
      const results = searchFn(store);
      if (results.length > 0) {
        perTopic.push({ topic: name, results });
      }
    }

    if (perTopic.length === 0) return [];

    // Round-robin interleave
    const merged: TopicSearchResult[] = [];
    let round = 0;
    let added = true;

    while (added) {
      added = false;
      for (const { topic, results } of perTopic) {
        if (round < results.length) {
          merged.push({ ...results[round], topic });
          added = true;
        }
      }
      round++;
    }

    return merged;
  }

  /**
   * Ensure the storage directory exists and has a .gitignore.
   */
  #ensureStorageDir(): void {
    if (!existsSync(this.#storageDir)) {
      mkdirSync(this.#storageDir, { recursive: true });
    }

    const gitignorePath = join(this.#storageDir, ".gitignore");
    if (!existsSync(gitignorePath)) {
      writeFileSync(gitignorePath, "*.db\n*.db-wal\n*.db-shm\n");
    }
  }
}
