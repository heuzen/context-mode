import { defineConfig } from "vitest/config";
import { existsSync } from "node:fs";

// Sanitize TMPDIR: MCP launchers (e.g. Claude Code) may set TMPDIR to the
// project directory, causing temp files to leak into the working tree.
if (process.platform !== "win32" && existsSync("/tmp")) {
  process.env.TMPDIR = "/tmp";
}

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 30_000,
    pool: process.platform === "win32" ? "forks" : "threads",
  },
});
