/**
 * glob-match — Minimal glob→regex converter for topic pattern matching.
 *
 * Supports:
 *   *     → match anything except /
 *   **    → match anything including /
 *   ?     → match single char
 *   *.py, src/**\/*.py, docs/** patterns
 *
 * No external dependencies.
 */

/**
 * Convert a glob pattern to a RegExp.
 * The regex is anchored (^...$) for full-string matching.
 */
export function globToRegex(pattern: string): RegExp {
  let regex = "";
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i];

    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        // ** — match anything including /
        // consume optional trailing /
        i += 2;
        if (pattern[i] === "/") i++;
        regex += ".*";
      } else {
        // * — match anything except /
        i++;
        regex += "[^/]*";
      }
    } else if (ch === "?") {
      regex += "[^/]";
      i++;
    } else if (ch === ".") {
      regex += "\\.";
      i++;
    } else if (ch === "/" || ch === "-" || ch === "_") {
      regex += ch;
      i++;
    } else if ("[({+^$|\\})].".includes(ch)) {
      regex += "\\" + ch;
      i++;
    } else {
      regex += ch;
      i++;
    }
  }

  return new RegExp(`^${regex}$`);
}

/**
 * Test whether a string matches a glob pattern.
 */
export function globMatch(pattern: string, value: string): boolean {
  return globToRegex(pattern).test(value);
}
