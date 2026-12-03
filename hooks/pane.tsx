import { atom, read, update } from 'claude-code'
import type { CommandSpec, EngineInterface, On } from 'claude-code'

import type { Tab } from '../types'
import { hoverHandlers, pressHandlers } from './kit'
import { paneHeads } from './state'
import { DEFAULT_TAB, frame, isTab, PANE, PANE_COLUMNS, PANE_TITLE, resolveUi, TABS } from './ui'
import type { Ui } from './ui'

const tab = atom({ plugin: 'fishstack', key: 'tab' } as const, null)
const isClientDown = atom({ plugin: 'fishstack', key: 'isClientDown' } as const, false)

// /fishstack opens a card, and /fs is its short form: bare /fish reads as the
// fish shell. Where the surface docks a pane the card shows in it, on the
// right; elsewhere under the rail, above the prompt. /fs panel opens the pane.
export const FISH_COMMANDS: CommandSpec[] = [
  { name: 'fishstack', description: 'Open a fishStack card above the prompt: dials or context', argumentHint: '[dials|context|panel]' },
  { name: 'fs', description: 'Open a fishStack card (short for /fishstack)', argumentHint: '[dials|context|panel]' },
]

async function openCard($: EngineInterface, args: string, isDocking: boolean): Promise<{ text: string }> {
  const wanted = args.trim().toLowerCase()
  if (wanted === 'panel') {
    await $.ui.open({ id: PANE, title: PANE_TITLE, columns: PANE_COLUMNS, focus: true })
    return { text: 'Opened the fishStack panel.' }
  }
  if (wanted !== '' && !isTab(wanted)) {
    return { text: `No card named "${wanted}". Try /fs dials, context or panel.` }
  }
  const card: Tab = isTab(wanted) ? wanted : ((await read($, tab)) ?? DEFAULT_TAB)
  await update($, tab, () => card)
  const label = TABS.find(one => one.id === card)!.label
  // Where the pane docks, the card shows there, on the right.
  if (isDocking) {
    await $.ui.open({ id: PANE, title: PANE_TITLE, columns: PANE_COLUMNS, focus: true })
    return { text: `Opened fishStack · ${label}.` }
  }
  return { text: `Opened fishStack · ${label}, above the prompt.` }
}

const FAULT_RETRY_MS = 60_000
const FAULT_RETRIES = 2

// How long the Buttons stand in after a Client's fault before the drawn
// controls are tried again, or null to keep them down for the session: a
// module that never loaded will not load on a retry, and a third fall in
// one load is no passing hiccup.
export function faultRetryMs(phase: 'load' | 'render' | 'run', fallsSoFar: number): number | null {
  return phase === 'load' || fallsSoFar > FAULT_RETRIES ? null : FAULT_RETRY_MS
}

export type FaultVerdict = { kind: 'same-fall' } | { kind: 'retry'; ms: number } | { kind: 'give-up' }

// One stall of the desktop faults every Client on screen at once (the rail's
// pills, a card's switches), each its own ui.fault. Those are one fall, so
// they count once: a fault heard while the Clients are already down joins
// the fall in hand, unless it is a module that never loaded, which gives up
// a fall that was going to be retried. Module state: a reload starts over.
export function faultTracker() {
  let falls = 0
  let state: 'up' | 'retrying' | 'given-up' = 'up'
  return {
    hear(phase: 'load' | 'render' | 'run'): FaultVerdict {
      if (state === 'given-up') return { kind: 'same-fall' }
      if (state === 'retrying') {
        if (phase !== 'load') return { kind: 'same-fall' }
        state = 'given-up'
        return { kind: 'give-up' }
      }
      falls += 1
      const ms = faultRetryMs(phase, falls)
      state = ms === null ? 'given-up' : 'retrying'
      return ms === null ? { kind: 'give-up' } : { kind: 'retry', ms }
    },
    // The retry's time has come: the drawn controls are drawn again.
    up(): void {
      if (state === 'retrying') state = 'up'
    },
    // A session start draws them again whatever came before (session.ts).
    reset(): void {
      falls = 0
      state = 'up'
    },
  }
}

const faults = faultTracker()
let retry: { cancel: () => void } | null = null

// session.ts at session.start, as it clears isClientDown: a /clear runs it
// without a reload, so the module's count would otherwise carry over.
export function resetFaults(): void {
  retry?.cancel()
  retry = null
  faults.reset()
}

export function registerPane(on: On): void {
  // Every other drawn control: its press, or the pointer entering or leaving
  // it, runs what its drawing registered.
  on('ui.message', async ($, e, next) => {
    const data = e.data as { press?: unknown; hover?: unknown } | null
    if (data?.press === true) pressHandlers.get(e.element)?.()
    else if (typeof data?.hover === 'boolean') hoverHandlers.get(e.element)?.(data.hover)
    return next(e)
  })

  // A Client that failed stays drawn as the desktop's placeholder unless the
  // redraw the engine makes leaves it out: every drawn control falls back to
  // its Button at once. A slow or failed render is often the desktop busy for
  // a moment, so the controls come back after a while and try again; a module
  // that never loaded, or one that keeps failing, stays down until a load
  // (session.ts clears it at session.start). All of it is the debug log's,
  // giving up too: the Buttons do everything the drawn controls do, so a
  // line in the transcript would report a failure the person never meets.
  on('ui.fault', async ($, e, next) => {
    // Judged before any await, so a burst of faults from one stall, heard
    // together, still counts as one fall.
    const verdict = faults.hear(e.phase)
    const what = `drawn control ${e.element} (${e.module}) failed at ${e.phase} on ${e.surface}: ${e.reason}`
    if (verdict.kind === 'same-fall') {
      $.ui.log(`${what}; one fall with the fault before it`, { to: 'debug' })
      return next(e)
    }
    if (verdict.kind === 'give-up') {
      retry?.cancel()
      retry = null
      $.ui.log(`${what}; Buttons stand in until the next session`, { to: 'debug' })
    } else {
      $.ui.log(`${what}; Buttons stand in, trying again in ${verdict.ms / 1000}s`, { to: 'debug' })
      retry = $.clock.after(verdict.ms, () => {
        retry = null
        faults.up()
        void update($, isClientDown, () => false)
      })
    }
    await update($, isClientDown, () => true)
    return next(e)
  })

  // With every card closed, the pane is their heads alone; an open card's
  // file draws the pane instead.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if ((await read($, tab)) !== null) return next(e)
    const ui: Ui = resolveUi($.ui.resolve(e), e.surface, await read($, isClientDown))
    return frame(ui, null, e.props.bodyColumns, (id: Tab | null) => void update($, tab, () => id), null, await paneHeads($))
  })

  on('command.run', { command: 'fishstack' }, async ($, e) => openCard($, e.args, e.presentation.isFullscreen))
  on('command.run', { command: 'fs' }, async ($, e) => openCard($, e.args, e.presentation.isFullscreen))
}
