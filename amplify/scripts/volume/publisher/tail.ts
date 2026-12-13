/**
 * Follows a growing JSONL file without ever writing to it: reads only the bytes after `offset`, returns complete
 * lines, keeps a partial last line for the next read, treats a missing file as empty, and starts over if the file
 * shrank (rotated or rewritten).
 */
export interface TailFs {
  size(path: string): number | null
  read(path: string, start: number, length: number): Buffer
}

export interface TailResult {
  lines: string[]
  /** Byte offset just after each returned line (same order as `lines`): lets several readers share one tail. */
  ends: number[]
  /** Offset just after the last complete line returned (where the next read starts). */
  offset: number
  /** The file shrank below the previous offset and was read from the start. */
  reset: boolean
}

const MAX_READ = 16 * 1024 * 1024

export function readNewLines(fs: TailFs, path: string, offset: number): TailResult {
  const size = fs.size(path)
  if (size === null) return { lines: [], ends: [], offset, reset: false }
  let start = offset
  let reset = false
  if (size < offset) { start = 0; reset = true }
  if (size === start) return { lines: [], ends: [], offset: start, reset }
  const buf = fs.read(path, start, Math.min(size - start, MAX_READ))
  const lastNl = buf.lastIndexOf(0x0a)
  if (lastNl < 0) return { lines: [], ends: [], offset: start, reset } // only a partial line so far
  const lines: string[] = []
  const ends: number[] = []
  // Split on the newline byte (never part of a multi-byte UTF-8 character), keeping each line's end offset.
  for (let pos = 0; pos <= lastNl;) {
    const nl = buf.indexOf(0x0a, pos)
    const l = buf.subarray(pos, nl).toString('utf8').replace(/\r$/, '')
    if (l.trim() !== '') { lines.push(l); ends.push(start + nl + 1) }
    pos = nl + 1
  }
  return { lines, ends, offset: start + lastNl + 1, reset }
}

/** The complete lines in bytes [0, end) of a file (rebuilding state from what was already sent). */
export function readLinesBefore(fs: TailFs, path: string, end: number): string[] {
  const size = fs.size(path)
  if (size === null || end <= 0) return []
  const buf = fs.read(path, 0, Math.min(end, size))
  return buf.toString('utf8').split('\n').map(l => l.replace(/\r$/, '')).filter(l => l.trim() !== '')
}
