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
  /** Offset just after the last complete line returned (where the next read starts). */
  offset: number
  /** The file shrank below the previous offset and was read from the start. */
  reset: boolean
}

const MAX_READ = 16 * 1024 * 1024

export function readNewLines(fs: TailFs, path: string, offset: number): TailResult {
  const size = fs.size(path)
  if (size === null) return { lines: [], offset, reset: false }
  let start = offset
  let reset = false
  if (size < offset) { start = 0; reset = true }
  if (size === start) return { lines: [], offset: start, reset }
  const buf = fs.read(path, start, Math.min(size - start, MAX_READ))
  const lastNl = buf.lastIndexOf(0x0a)
  if (lastNl < 0) return { lines: [], offset: start, reset } // only a partial line so far
  const text = buf.subarray(0, lastNl).toString('utf8')
  const lines = text.split('\n').map(l => l.replace(/\r$/, '')).filter(l => l.trim() !== '')
  return { lines, offset: start + lastNl + 1, reset }
}

/** The complete lines in bytes [0, end) of a file (rebuilding state from what was already sent). */
export function readLinesBefore(fs: TailFs, path: string, end: number): string[] {
  const size = fs.size(path)
  if (size === null || end <= 0) return []
  const buf = fs.read(path, 0, Math.min(end, size))
  return buf.toString('utf8').split('\n').map(l => l.replace(/\r$/, '')).filter(l => l.trim() !== '')
}
