// Raw source text of the game's modules, bundled as strings (Vite `?raw`), so the docs page can find
// declaration lines, doc comments and non-exported constants without importing three.js or running the game.
// Paths are repo-relative, e.g. 'src/sim/pacing.ts'.

const raw = import.meta.glob<string>(
  ['../main.ts', '../sim/*.ts', '../render/*.ts', '../ui/*.ts', '../docs/*.ts'],
  { query: '?raw', import: 'default', eager: true },
);

/** Glob keys are relative to this file (src/docs/): '../sim/x.ts' or './x.ts'. */
const repoPath = (k: string): string => (k.startsWith('./') ? `src/docs/${k.slice(2)}` : `src/${k.replace(/^\.\.\//, '')}`);

/** Repo-relative path -> file text. */
export const SOURCES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(raw).map(([k, v]) => [repoPath(k), v]),
);

export const REPO_URL = 'https://github.com/RandoRos/godgame-ai';
export const BLOB_URL = `${REPO_URL}/blob/main/`;

const lineCache = new Map<string, string[]>();
export function linesOf(path: string): string[] {
  let l = lineCache.get(path);
  if (!l) {
    l = (SOURCES[path] ?? '').split('\n');
    lineCache.set(path, l);
  }
  return l;
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 1-based line where `sym` is declared in `path` (same priority as scripts/docs-links.mjs:
 * declaration keyword, then object field / method, then first occurrence). 0 if not found.
 */
export function findDecl(path: string, sym: string): number {
  const lines = linesOf(path);
  const e = esc(sym);
  const res = [
    new RegExp(`\\b(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|interface|type|class|enum)\\s+${e}\\b`),
    new RegExp(`^\\s*(?:readonly\\s+)?['"]?${e}['"]?\\??\\s*[:(]`),
    new RegExp(`(?<![\\w$])${e}(?![\\w$])`),
  ];
  for (const re of res) {
    const i = lines.findIndex((l) => re.test(l));
    if (i >= 0) return i + 1;
  }
  return 0;
}

/** GitHub URL for a repo path, optionally at a line. */
export function githubUrl(path: string, line = 0): string {
  return `${BLOB_URL}${path}${line > 0 ? `#L${line}` : ''}`;
}

/** Doc comment (JSDoc block or // lines) directly above `line`, flattened to one string. */
export function docCommentAbove(path: string, line: number): string {
  const lines = linesOf(path);
  let i = line - 2;
  if (i < 0) return '';
  const out: string[] = [];
  if (/\*\/\s*$/.test(lines[i] ?? '')) {
    for (; i >= 0; i--) {
      const l = lines[i]!;
      out.unshift(l);
      if (/\/\*\*?/.test(l)) break;
    }
  } else {
    for (; i >= 0 && /^\s*\/\//.test(lines[i]!); i--) out.unshift(lines[i]!);
    if (out.some((l) => /^\s*\/\/\s*-{5,}/.test(l))) return ''; // section separator, not a doc comment
  }
  return out
    .map((l) => l.replace(/^\s*(\/\*\*?|\*\/|\*|\/\/)\s?/, '').replace(/\*\/\s*$/, ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Trailing `// comment` on a line, if any. */
export function trailingComment(path: string, line: number): string {
  const l = linesOf(path)[line - 1] ?? '';
  const m = /\/\/\s?(.*)$/.exec(l.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, ''));
  return m ? m[1]!.trim() : '';
}

/**
 * Numeric value of a top-level `const NAME = <number>` (optionally exported / typed) in `path`,
 * or null when the pattern isn't found (the code changed shape).
 */
export function constNumber(path: string, name: string): number | null {
  const re = new RegExp(`(?:export\\s+)?const\\s+${esc(name)}(?:\\s*:[^=]+)?\\s*=\\s*(-?[\\d.]+(?:e-?\\d+)?)\\s*[;,]`);
  const m = re.exec(SOURCES[path] ?? '');
  return m ? Number(m[1]) : null;
}

/** First capture group of `re` in `path`, as a number; null if absent. */
export function matchNumber(path: string, re: RegExp): number | null {
  const m = re.exec(SOURCES[path] ?? '');
  return m && m[1] !== undefined ? Number(m[1]) : null;
}

/** 1-based line of the first match of `re` in `path`, 0 if absent. */
export function lineOfMatch(path: string, re: RegExp): number {
  return linesOf(path).findIndex((l) => re.test(l)) + 1;
}
