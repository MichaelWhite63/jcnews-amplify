// The view menu (src/NavMenu.tsx). There is no DOM library in this repo, so mount() runs the component
// with a small stand-in for React's hook dispatcher and reads handlers and text from the returned element tree.
// Outside clicks and Escape go through a real EventTarget installed as `document`.
import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React, { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import NavMenu, { navGroups } from '../../NavMenu'
import { VolumeNavCount } from '../VolumeChip'

type Props = Parameters<typeof NavMenu>[0]
const dispatcher = (React as any).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentDispatcher
const INSIDE = new EventTarget()

beforeEach(() => { (globalThis as any).document = new EventTarget() })
afterEach(() => { delete (globalThis as any).document })

function mount(over: Partial<Props> = {}) {
  const calls: string[] = []
  const props: Props = {
    activeView: 'db', unreadScreens: {}, volumeOn: true,
    setActiveView: v => calls.push(`view ${v}`), clearUnread: k => calls.push(`clear ${k}`), ...over,
  }
  let focused = 0
  const slots: any[] = []
  let tree!: ReactElement
  const render = () => {
    let n = 0
    const effects: (() => void)[] = []
    const prev = dispatcher.current
    dispatcher.current = {
      useState(init: unknown) {
        const i = n++
        slots[i] ??= { value: init }
        return [slots[i].value, (next: any) => {
          const value = typeof next === 'function' ? next(slots[i].value) : next
          if (value !== slots[i].value) { slots[i].value = value; render() }
        }]
      },
      useRef(init: unknown) { return slots[n++] ??= { current: init } },
      useEffect(run: () => void | (() => void), deps: unknown[]) {
        const i = n++
        const old = slots[i]
        if (old && deps.every((d, k) => d === old.deps[k])) return
        effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: run() } })
      },
    }
    try { tree = NavMenu(props) } finally { dispatcher.current = prev }
    // The root element's ref: contains() is what the outside-click check uses.
    ;(tree as any).ref.current = { contains: (t: unknown) => t === INSIDE, querySelector: () => ({ focus: () => { focused++ } }) }
    effects.forEach(f => f())
  }
  render()
  const all = (node: ReactNode): ReactElement<any>[] =>
    Array.isArray(node) ? node.flatMap(all)
      : React.isValidElement(node) ? [node as ReactElement<any>, ...all((node.props as any).children)] : []
  const trigger = () => all(tree).find(e => e.props['aria-haspopup'] === 'menu')!
  const items = () => all(tree).filter(e => e.props.role === 'menuitem')
  const label = (e: ReactElement<any>) => [e.props.children].flat()[0] as string
  return {
    calls, trigger, items, label,
    labels: () => items().map(label),
    item: (l: string) => items().find(e => label(e) === l)!,
    isOpen: () => all(tree).some(e => e.props.role === 'menu'),
    has: (type: string) => all(tree).some(e => e.props.role === type),
    toggle: () => trigger().props.onClick(),
    enter: (pointerType = 'mouse') => (tree.props as any).onPointerEnter({ pointerType }),
    leave: (pointerType = 'mouse') => (tree.props as any).onPointerLeave({ pointerType }),
    focused: () => focused,
  }
}
const html = (e: ReactElement) => renderToStaticMarkup(e)
const pill = (count: number) => createElement(VolumeNavCount, { count })
const MACRO = ['Oil', 'Rates', 'FX', 'Inflation', 'Employment', 'Trade']

/** A document event, optionally with a key or a given target. */
function fire(type: string, o: { key?: string; target?: unknown } = {}) {
  const e = new Event(type)
  if (o.key) Object.defineProperty(e, 'key', { value: o.key })
  if (o.target) Object.defineProperty(e, 'target', { value: o.target }) // dispatchEvent would say `document`
  document.dispatchEvent(e)
}

test('opens to every view in one menu; Heatmap and Volume only with the Volume page on', () => {
  const m = mount()
  assert.equal(m.isOpen(), false)
  assert.equal(m.trigger().props['aria-expanded'], false)
  m.toggle()
  assert.equal(m.trigger().props['aria-expanded'], true)
  assert.deepEqual(m.labels(), ['Equity News', 'Timeline', 'Volume', 'Sector Map', 'Watchlist', 'Heatmap', ...MACRO])
  assert.ok(m.has('separator'), 'divider before the macro group')
  const off = mount({ volumeOn: false })
  off.toggle()
  assert.deepEqual(off.labels(), ['Equity News', 'Timeline', 'Watchlist', ...MACRO])
  const admin = mount({ usageOn: true })
  admin.toggle()
  assert.deepEqual(admin.labels(), ['Equity News', 'Timeline', 'Volume', 'Sector Map', 'Watchlist', 'Heatmap', 'Usage', ...MACRO])
  m.toggle()
  assert.equal(m.isOpen(), false, 'the trigger closes it again')
})

test('the trigger names the active view, and its item is marked', () => {
  for (const item of navGroups(true).flat()) {
    const m = mount({ activeView: item.view })
    assert.equal(m.label(m.trigger()), item.label)
    m.toggle()
    assert.deepEqual(m.items().filter(e => e.props['aria-current']).map(m.label), [item.label])
    assert.match(html(m.item(item.label)), /nav-menu-item active.*✓/)
    m.toggle()
  }
})

test('count pill: on the Volume item, and on the trigger only while Volume is open', () => {
  const m = mount({ volumeCount: pill(257) })
  m.toggle()
  assert.match(html(m.item('Volume')), /class="vol-nav-count"[^>]*>257</)
  assert.equal(m.items().filter(e => html(e).includes('vol-nav-count')).length, 1)
  assert.ok(!html(m.trigger()).includes('vol-nav-count'))
  assert.match(html(mount({ activeView: 'volume', volumeCount: pill(257) }).trigger()), />257</)
  const none = mount({ volumeCount: pill(0) })
  none.toggle()
  assert.ok(!html(none.item('Volume')).includes('vol-nav-count'))
})

test('unread dots: on the unread items, and on the trigger for another view only', () => {
  const dot = (e: ReactElement) => html(e).includes('unread-dot')
  const m = mount({ unreadScreens: { oil: true, volume: true, fx: false } })
  assert.ok(dot(m.trigger()))
  m.toggle()
  assert.deepEqual(m.items().filter(dot).map(m.label), ['Volume', 'Oil'])
  assert.ok(!dot(mount({ activeView: 'oil_news', unreadScreens: { oil: true } }).trigger()), 'the open view itself')
  assert.ok(!dot(mount({ unreadScreens: { 'NVDA US': true } }).trigger()), 'a ticker, shown on its history pill')
  assert.ok(!dot(mount({ volumeOn: false, unreadScreens: { volume: true } }).trigger()), 'a view not in the menu')
})

test('selecting a view clears its unread key, opens it and closes the menu', () => {
  const m = mount()
  m.toggle()
  m.item('Oil').props.onClick()
  assert.deepEqual(m.calls, ['clear oil', 'view oil_news'])
  assert.equal(m.isOpen(), false)
  const back = mount({ activeView: 'volume' })
  back.toggle()
  back.item('Equity News').props.onClick()
  assert.deepEqual(back.calls, ['view db'], 'Equity News has no unread key')
})

test('Escape and an outside press close the menu; other keys and presses inside do not', () => {
  const m = mount()
  m.toggle()
  fire('keydown', { key: 'a' })
  fire('pointerdown', { target: INSIDE })
  assert.equal(m.isOpen(), true)
  fire('keydown', { key: 'Escape' })
  assert.equal(m.isOpen(), false)
  m.toggle()
  fire('pointerdown', { target: new EventTarget() })
  assert.equal(m.isOpen(), false)
  assert.deepEqual(m.calls, [])
})

test('mouse hover opens the menu without taking focus; leaving closes it after a short delay', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const m = mount()
  m.enter()
  assert.equal(m.isOpen(), true)
  assert.equal(m.focused(), 0, 'typing elsewhere is not interrupted')
  m.leave()
  t.mock.timers.tick(100)
  m.enter()
  t.mock.timers.tick(1000)
  assert.equal(m.isOpen(), true, 'back in time')
  m.leave()
  t.mock.timers.tick(200)
  assert.equal(m.isOpen(), false)
})

test('a click on a menu opened by hover keeps it open, a second closes it; a tap only toggles', () => {
  const m = mount()
  m.enter()
  m.toggle()
  assert.equal(m.isOpen(), true)
  m.toggle()
  assert.equal(m.isOpen(), false)
  const tap = mount()
  tap.enter('touch')
  assert.equal(tap.isOpen(), false)
  tap.toggle()
  assert.equal(tap.isOpen(), true)
  assert.equal(tap.focused(), 1, 'click and keyboard move focus into the menu')
})

test('App: one menu for every view, no Sign out button, right column only on Equity News, lazy count', () => {
  const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8')
  assert.equal((app.match(/<NavMenu/g) ?? []).length, 1)
  assert.ok(!/signout|>Sign out</i.test(app))
  assert.match(app, /\{activeView === 'db' && \(\s*<div className="right-column">/)
  assert.match(app, /const VolumeNavCount = VOLUME_PAGE_ON \? lazy\(/)
})
