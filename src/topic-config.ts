/**
 * topic-config — Config loader and topic resolver for persistent topic-separated DBs.
 *
 * Searches for context-mode.json in:
 *   1. ${projectDir}/context-mode.json
 *   2. ${projectDir}/.claude/context-mode.json
 *   3. null (fallback to ephemeral mode)
 *
 * Pattern matching uses glob syntax against source labels with
 * projectDir prefix stripped. First matching pattern wins (declaration order).
 */

import { existsSync, readFileSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { globMatch } from "./glob-match.js";

// ─────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────

export interface TopicDefinition {
  description?: string;
  patterns?: string[];
}

export interface TopicConfig {
  storage_dir: string;
  default_topic: string;
  topics: Record<string, TopicDefinition>;
}

// ─────────────────────────────────────────────────────────
// Config loader
// ─────────────────────────────────────────────────────────

/**
 * Search for context-mode.json in standard locations.
 * Returns parsed config or null if not found.
 */
export function loadTopicConfig(projectDir: string): TopicConfig | null {
  const candidates = [
    join(projectDir, "context-mode.json"),
    join(projectDir, ".claude", "context-mode.json"),
  ];

  for (const configPath of candidates) {
    if (!existsSync(configPath)) continue;

    try {
      const raw = readFileSync(configPath, "utf-8");
      const parsed = JSON.parse(raw);
      return {
        storage_dir: parsed.storage_dir ?? ".context-mode",
        default_topic: parsed.default_topic ?? "general",
        topics: parsed.topics ?? {},
      };
    } catch {
      // Malformed JSON — skip this candidate
      continue;
    }
  }

  return null;
}

// ─────────────────────────────────────────────────────────
// Topic resolver
// ─────────────────────────────────────────────────────────

/**
 * Normalize a source label for pattern matching:
 * - Strip projectDir prefix to get relative path
 * - Non-path sources (URLs, labels) pass through unchanged
 */
function normalizeSource(source: string, projectDir: string): string {
  if (source.startsWith("http://") || source.startsWith("https://")) {
    return source;
  }

  if (isAbsolute(source) && source.startsWith(projectDir)) {
    return relative(projectDir, source);
  }

  return source;
}

/**
 * Match a source label against topic patterns.
 * Iterates topics in declaration order; first matching pattern wins.
 * Returns topic name or null (caller falls back to default_topic).
 */
export function resolveTopicFromSource(
  config: TopicConfig,
  source: string,
  projectDir: string,
): string | null {
  const normalized = normalizeSource(source, projectDir);

  for (const [topicName, definition] of Object.entries(config.topics)) {
    if (!definition.patterns || definition.patterns.length === 0) continue;

    for (const pattern of definition.patterns) {
      if (globMatch(pattern, normalized)) {
        return topicName;
      }
    }
  }

  return null;
}
