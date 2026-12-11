import { useState } from 'react'

/** A choice that survives reloads (localStorage), limited to `allowed`. Generalises useSavedWindow. */
export function useSavedSetting<T extends string>(key: string, allowed: readonly T[], fallback: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(key)
      return allowed.includes(saved as T) ? (saved as T) : fallback
    } catch { return fallback }
  })
  const save = (v: T) => {
    setValue(v)
    try { localStorage.setItem(key, v) } catch {}
  }
  return [value, save]
}
