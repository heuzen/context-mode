import { tmpdir as osTmpdir } from "node:os";
import { existsSync } from "node:fs";

const isWin = process.platform === "win32";

/** Return a reliable system temp directory, ignoring any TMPDIR override
 *  that may have been injected by a parent executor or platform launcher.
 *
 *  On Linux/macOS, /tmp is always available and is the canonical temp dir.
 *  TMPDIR can be overridden to point inside the project tree (e.g. by
 *  Claude Code's MCP launcher), which causes temp files to leak into the
 *  working directory.  Falls back to os.tmpdir() on Windows or when
 *  /tmp doesn't exist. */
export function tmpdir(): string {
  if (!isWin && existsSync("/tmp")) return "/tmp";
  return osTmpdir();
}
