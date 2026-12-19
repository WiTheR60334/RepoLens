import "server-only";

/*
 * Cuts an indexed file into line ranges that are small enough to show the
 * model and cite precisely. No model is involved: boundaries prefer blank
 * lines and lines that start a new top-level declaration near the target
 * size, so a chunk usually holds whole functions. Line numbers are 1-based
 * and inclusive, and match the file as indexed (LF line endings).
 */

export const TARGET_CHUNK_LINES = 60;
export const MAX_CHUNK_LINES = 90;
export const MIN_CHUNK_LINES = 20;
/** Characters kept per chunk; very long lines are rare after minified files are skipped. */
export const MAX_CHUNK_CHARS = 8_000;

export type Chunk = { startLine: number; endLine: number; content: string };

const DECLARATION =
  /^(export\s|async\s|def\s|class\s|func\s|fn\s|pub\s|function\s|interface\s|type\s|struct\s|impl\s|module\s|public\s|private\s|protected\s|const\s|let\s|var\s|@)/;

function boundaryScore(line: string | undefined, next: string | undefined): number {
  if (line === undefined) return 0;
  if (line.trim() === "" && next !== undefined && DECLARATION.test(next)) return 3;
  if (line.trim() === "") return 2;
  if (/^[}\])]/.test(line)) return 1;
  return 0;
}

export function chunkLines(content: string): Chunk[] {
  const lines = content.split("\n");
  // A trailing newline does not start another line.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const chunks: Chunk[] = [];
  let start = 0;
  while (start < lines.length) {
    let end = Math.min(lines.length, start + TARGET_CHUNK_LINES);
    if (lines.length - start > MAX_CHUNK_LINES) {
      // Best boundary between MIN and MAX lines, nearest the target on ties.
      let best = end;
      let bestScore = -1;
      for (let i = start + MIN_CHUNK_LINES; i <= start + MAX_CHUNK_LINES; i++) {
        const score = boundaryScore(lines[i - 1], lines[i]);
        const distance = Math.abs(i - (start + TARGET_CHUNK_LINES));
        const bestDistance = Math.abs(best - (start + TARGET_CHUNK_LINES));
        if (score > bestScore || (score === bestScore && distance < bestDistance)) {
          best = i;
          bestScore = score;
        }
      }
      end = best;
    } else {
      end = lines.length;
    }
    const text = lines.slice(start, end).join("\n");
    chunks.push({
      startLine: start + 1,
      endLine: end,
      content: text.length > MAX_CHUNK_CHARS ? text.slice(0, MAX_CHUNK_CHARS) : text,
    });
    start = end;
  }
  if (chunks.length === 0) chunks.push({ startLine: 1, endLine: 1, content: "" });
  return chunks;
}

/** Splits identifiers into words: getUserById → get user by id; snake_case too. */
export function identifierWords(identifier: string): string[] {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .map((word) => word.toLowerCase())
    .filter((word) => word.length >= 2);
}

const IDENTIFIER = /[A-Za-z_$][A-Za-z0-9_$]{2,63}/g;

/**
 * Text indexed for a chunk: path segments, then each identifier whole
 * (lowercased) and split into words. Postgres's 'simple' configuration
 * keeps these as they are, without English stemming that mangles code.
 */
export function chunkSearchText(path: string, content: string): string {
  const words = new Set<string>();
  for (const segment of path.split(/[/.\-_]+/)) {
    for (const word of identifierWords(segment)) words.add(word);
  }
  const terms: string[] = [...words];
  const seen = new Set<string>();
  for (const match of content.matchAll(IDENTIFIER)) {
    const identifier = match[0];
    if (seen.has(identifier)) continue;
    seen.add(identifier);
    const lower = identifier.toLowerCase();
    terms.push(lower);
    const parts = identifierWords(identifier);
    if (parts.length > 1) terms.push(...parts);
    if (terms.length > 4_000) break;
  }
  return terms.join(" ");
}
