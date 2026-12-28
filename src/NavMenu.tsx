import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'

export type NavView =
  | 'db' | 'interest_list' | 'watchlist_timeline' | 'watchlist_heatmap3' | 'volume' | 'sector_map' | 'signal_trial'
  | 'usage'
  | 'oil_news' | 'rates_news' | 'fx_news' | 'inflation_news' | 'employment_news' | 'trade_news'

export interface NavItem {
  view: NavView
  label: string
  /** Key in App's unreadScreens map; Equity News has none (its unread dots are on the ticker history pills). */
  unreadKey?: string
}

/**
 * The menu's groups, in order. Heatmap and Volume are present only with the Volume page on, Volume Alerts only for the
 * people the backend lets read it. Usage is last in the first group and only for admins, so regular users keep the
 * existing order.
 */
export function navGroups(volumeOn: boolean, signalTrialOn = false, usageOn = false): NavItem[][] {
  return [
    [
      { view: 'db', label: 'Equity News' },
      { view: 'watchlist_timeline', label: 'Timeline', unreadKey: 'watchlist_timeline' },
      ...(volumeOn ? [
        { view: 'volume' as const, label: 'Volume', unreadKey: 'volume' },
        { view: 'sector_map' as const, label: 'Sector Map' },
      ] : []),
      { view: 'interest_list', label: 'Watchlist', unreadKey: 'interest_list' },
      ...(volumeOn ? [
        { view: 'watchlist_heatmap3' as const, label: 'Heatmap', unreadKey: 'watchlist_heatmap3' },
      ] : []),
      ...(signalTrialOn ? [{ view: 'signal_trial' as const, label: 'Volume Alerts' }] : []),
      ...(usageOn ? [{ view: 'usage' as const, label: 'Usage' }] : []),
    ],
    [
      { view: 'oil_news', label: 'Oil', unreadKey: 'oil' },
      { view: 'rates_news', label: 'Rates', unreadKey: 'rates' },
      { view: 'fx_news', label: 'FX', unreadKey: 'fx' },
      { view: 'inflation_news', label: 'Inflation', unreadKey: 'inflation' },
      { view: 'employment_news', label: 'Employment', unreadKey: 'employment' },
      { view: 'trade_news', label: 'Trade', unreadKey: 'trade' },
    ],
  ]
}

interface Props {
  activeView: NavView
  setActiveView: (view: NavView) => void
  unreadScreens: Record<string, boolean>
  clearUnread: (key: string) => void
  volumeOn: boolean
  signalTrialOn?: boolean
  usageOn?: boolean
  /** The flagged-names pill (VolumeNavCount): on the Volume item, and on the trigger while Volume is open. */
  volumeCount?: ReactNode
}

const unreadDot = <span className="unread-dot" role="img" aria-label="unread" />

/** Time to cross the gap under the trigger, or to slip off the menu briefly, before it closes. */
const HOVER_CLOSE_MS = 200

/** The view menu at the top right of every view. Opens on mouse hover, or on click / tap / keyboard. */
export default function NavMenu({ activeView, setActiveView, unreadScreens, clearUnread, volumeOn, signalTrialOn, usageOn, volumeCount }: Props) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  /** Open because of hover: focus stays where it is, and a click on the trigger keeps the menu open. */
  const byHover = useRef(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => clearTimeout(closeTimer.current), [])

  const groups = navGroups(volumeOn, signalTrialOn, usageOn)
  const items = groups.flat()
  const isUnread = (i: NavItem) => !!i.unreadKey && !!unreadScreens[i.unreadKey]
  const otherUnread = items.some(i => i.view !== activeView && isUnread(i))

  useEffect(() => {
    if (!open) return
    if (!byHover.current) rootRef.current?.querySelector<HTMLElement>('[aria-current]')?.focus()
    const onPointerDown = (e: Event) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: Event) => {
      if ((e as globalThis.KeyboardEvent).key !== 'Escape') return
      setOpen(false)
      if (rootRef.current?.contains(document.activeElement)) triggerRef.current?.focus()
    }
    // Capture: a view that stops propagation must not keep the menu open.
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  const select = (item: NavItem) => {
    if (item.unreadKey) clearUnread(item.unreadKey)
    setActiveView(item.view)
    setOpen(false)
  }

  // Mouse only: a tap also sends pointerenter, and would open the menu just before its click closes it.
  const onPointerEnter = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    clearTimeout(closeTimer.current)
    if (open) return
    byHover.current = true
    setOpen(true)
  }
  const onPointerLeave = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(() => setOpen(false), HOVER_CLOSE_MS)
  }
  const onTriggerClick = () => {
    const keepOpen = open && byHover.current
    byHover.current = false
    if (!keepOpen) setOpen(!open)
  }

  const onMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') { setOpen(false); return }
    const els = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    const at = els.indexOf(document.activeElement as HTMLElement)
    const to = e.key === 'ArrowDown' ? (at + 1) % els.length
      : e.key === 'ArrowUp' ? (at <= 0 ? els.length : at) - 1
      : e.key === 'Home' ? 0
      : e.key === 'End' ? els.length - 1
      : null
    if (to === null) return
    e.preventDefault()
    els[to].focus()
  }

  return (
    <div className="nav-menu" ref={rootRef} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
      <button
        ref={triggerRef}
        type="button"
        className="nav-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={onTriggerClick}
      >
        {items.find(i => i.view === activeView)?.label}
        {activeView === 'volume' && volumeCount}
        {otherUnread && unreadDot}
        <span className="nav-menu-chevron" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="nav-menu-popover" role="menu" aria-label="View" onKeyDown={onMenuKeyDown}>
          {groups.map((group, g) => (
            <Fragment key={g}>
              {g > 0 && <div className="nav-menu-divider" role="separator" />}
              {group.map(item => {
                const active = item.view === activeView
                return (
                  <button
                    key={item.view}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className={`nav-menu-item${active ? ' active' : ''}`}
                    aria-current={active ? 'true' : undefined}
                    onClick={() => select(item)}
                  >
                    {item.label}
                    {item.view === 'volume' && volumeCount}
                    {isUnread(item) && unreadDot}
                    {active && <span className="nav-menu-check" aria-hidden="true">✓</span>}
                  </button>
                )
              })}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
}
