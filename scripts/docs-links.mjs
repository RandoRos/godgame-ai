#!/usr/bin/env node
// Checks (and with --fix, repairs) line anchors in the Markdown docs.
//
// A docs link like [`PACING`](../../src/sim/pacing.ts#L6) promises that the symbol in backticks
// appears on line 6 of that file. Other agents edit src/ all the time, so line numbers drift.
// This script scans docs/**/*.md (docs/art is skipped), and for every relative link with a #Lnn
// anchor whose link text contains a backticked symbol it checks that the symbol is on that line.
//
//   node scripts/docs-links.mjs          report problems, exit 1 if any
//   node scripts/docs-links.mjs --fix    rewrite wrong anchors to the symbol's declaration line
//
// The symbol checked is the last dotted segment of the backticked text, without a trailing "()",
// so [`PACING.maxMana`](...) looks for `maxMana`. The fix prefers a declaration
// (export/function/const/let/var/interface/type/class/enum NAME), then an object field or method
// definition at the start of a line (`NAME:` / `NAME(`), then the first occurrence.
// Plain Node, no dependencies.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = join(ROOT, 'docs');
const SKIP_DIRS = new Set([join(DOCS, 'art')]);
const FIX = process.argv.includes('--fix');

/** Every .md file under docs/, except skipped folders. */
function mdFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (SKIP_DIRS.has(p)) continue;
    const st = statSync(p);
    if (st.isDirectory()) out.push(...mdFiles(p));
    else if (name.endsWith('.md')) out.push(p);
  }
  return out;
}

const fileCache = new Map();
function linesOf(path) {
  if (!fileCache.has(path)) fileCache.set(path, readFileSync(path, 'utf8').split('\n'));
  return fileCache.get(path);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The identifier to look for, or null if the backticked text is not symbol-like. */
function symbolOf(text) {
  const m = /`([^`]+)`/.exec(text);
  if (!m) return null;
  let s = m[1].trim().replace(/\(\)$/, '');
  if (/\.(?:ts|tsx|js|mjs|md|html|json|css)$/.test(s)) return null; // a file name, not a symbol
  const parts = s.split('.');
  s = parts[parts.length - 1];
  return /^[A-Za-z_$][\w$]*$/.test(s) ? s : null;
}

/** 1-based line of the best match for `sym` in `lines`, or 0 if absent. */
function findLine(lines, sym) {
  const e = escapeRe(sym);
  const decl = new RegExp(`\\b(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|interface|type|class|enum)\\s+${e}\\b`);
  const field = new RegExp(`^\\s*(?:readonly\\s+)?(?:get\\s+|set\\s+)?['"]?${e}['"]?\\??\\s*[:(]`);
  const word = new RegExp(`(?<![\\w$])${e}(?![\\w$])`);
  for (const re of [decl, field, word]) {
    const i = lines.findIndex((l) => re.test(l));
    if (i >= 0) return i + 1;
  }
  return 0;
}

const LINK = /\[([^\[\]\n]*)\]\(([^)\s]+?)#L(\d+)(?:-L?(\d+))?\)/g;

let problems = 0;
let fixed = 0;
let checked = 0;
for (const md of mdFiles(DOCS)) {
  const src = readFileSync(md, 'utf8');
  const rel = relative(ROOT, md);
  let changed = false;
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') lineStarts.push(i + 1);
  const lineNo = (idx) => {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= idx) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
  const out = src.replace(LINK, (whole, text, href, a, b, offset) => {
    if (/^[a-z]+:/i.test(href)) return whole; // external URL
    const sym = symbolOf(text);
    if (!sym) return whole;
    const target = resolve(dirname(md), href);
    if (!target.startsWith(ROOT + sep)) return whole;
    checked++;
    const where = `${rel}:${lineNo(offset)}`;
    if (!existsSync(target)) {
      problems++;
      console.log(`${where}  missing file ${href} (symbol ${sym})`);
      return whole;
    }
    const lines = linesOf(target);
    const start = Number(a);
    const end = b ? Number(b) : start;
    const re = new RegExp(`(?<![\\w$])${escapeRe(sym)}(?![\\w$])`);
    let ok = false;
    for (let l = start; l <= end && l <= lines.length; l++) if (re.test(lines[l - 1])) { ok = true; break; }
    if (ok) return whole;
    const found = findLine(lines, sym);
    if (!found) {
      problems++;
      console.log(`${where}  \`${sym}\` not found in ${relative(ROOT, target)}`);
      return whole;
    }
    if (!FIX) {
      problems++;
      console.log(`${where}  \`${sym}\` is not on ${relative(ROOT, target)}#L${start}; expected #L${found}`);
      return whole;
    }
    fixed++;
    changed = true;
    const span = b ? `#L${found}-L${found + (end - start)}` : `#L${found}`;
    return `[${text}](${href}${span})`;
  });
  if (changed) writeFileSync(md, out);
}

if (FIX) console.log(`docs-links: ${checked} anchored links checked, ${fixed} fixed, ${problems} unresolved.`);
else console.log(`docs-links: ${checked} anchored links checked, ${problems} problem(s).`);
process.exit(problems > 0 ? 1 : 0);
