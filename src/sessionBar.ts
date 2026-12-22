// The ticker table's "Before 4PM <day>" bar. It is always shown, so readers can see that nothing before the prior
// session's close is missing: above the first older story, or at the end when every story is newer (or none shows).

export type SessionBarItem<T> = { kind: 'article'; article: T } | { kind: 'bar' }

/** `sorted` is newest first; `timeOf` gives a story's time in ms. */
export function withSessionBar<T>(sorted: T[], cutoffMs: number, timeOf: (a: T) => number): SessionBarItem<T>[] {
  const out: SessionBarItem<T>[] = []
  let barPlaced = false
  for (const article of sorted) {
    if (!barPlaced && timeOf(article) < cutoffMs) {
      out.push({ kind: 'bar' })
      barPlaced = true
    }
    out.push({ kind: 'article', article })
  }
  if (!barPlaced) out.push({ kind: 'bar' })
  return out
}
