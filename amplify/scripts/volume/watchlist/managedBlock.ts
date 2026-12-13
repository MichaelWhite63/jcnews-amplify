/**
 * The consumer owns only a marked block of the watchlist file. Every other line (hand-entered tickers, comments)
 * is kept as it is. The detector reads bare tickers one per line and ignores "#" lines.
 */
export const BLOCK_START = '# >>> jcnews-volume watchlist (managed by amplify/scripts/volume/watchlist; do not edit between the markers)'
export const BLOCK_END = '# <<< jcnews-volume watchlist'

/** The file with its managed block replaced by `tickers` (sorted). A missing block is appended at the end. */
export function renderWithBlock(current: string | null, tickers: Iterable<string>, date: string): string {
  const block = [BLOCK_START, `# ${date}: union of today's watchlists (symbols only)`, ...[...new Set(tickers)].sort(), BLOCK_END]
  const text = current ?? ''
  const lines = text.length ? text.replace(/\n$/, '').split('\n') : []
  const start = lines.findIndex(l => l.trim() === BLOCK_START)
  const end = start >= 0 ? lines.findIndex((l, i) => i > start && l.trim() === BLOCK_END) : -1
  let out: string[]
  if (start >= 0 && end > start) out = [...lines.slice(0, start), ...block, ...lines.slice(end + 1)]
  else if (start >= 0) out = [...lines.slice(0, start), ...block] // unterminated block: the rest was ours
  else out = [...lines, ...block]
  return out.join('\n') + '\n'
}

/** The tickers currently inside the managed block. */
export function readBlock(current: string | null): string[] {
  if (!current) return []
  const lines = current.split('\n')
  const start = lines.findIndex(l => l.trim() === BLOCK_START)
  if (start < 0) return []
  const out: string[] = []
  for (let i = start + 1; i < lines.length && lines[i].trim() !== BLOCK_END; i++) {
    const t = lines[i].trim()
    if (t && !t.startsWith('#')) out.push(t)
  }
  return out
}
