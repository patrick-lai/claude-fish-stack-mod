// How the agent is told of the dials and the context library: as a note
// beside a prompt, and beside a tool's result when something changed while
// it worked. Never as a section of the system prompt or from a settings
// hook's event (prompt.compose, classic.*): where an organization manages
// Claude Code the engine sends those past a plugin a person installed, so a
// hook there never runs, and each one is reported as skipped.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { DialValues, Folder, Source } from '../types'
import { contextSection } from './context'
import { BALANCED, brief } from './dials'

const dials = atom({ plugin: 'fishstack', key: 'dials' } as const, BALANCED)
const folders = atom({ plugin: 'fishstack', key: 'folders' } as const, [])
const sources = atom({ plugin: 'fishstack', key: 'sources' } as const, [])
const isDialsOn = atom({ plugin: 'fishstack', key: 'isDialsOn' } as const, true)
const isContextOn = atom({ plugin: 'fishstack', key: 'isContextOn' } as const, true)
// What the agent holds now, as `styleOf` words it; null while this
// conversation has not been told.
const toldStyle = atom({ plugin: 'fishstack', key: 'toldStyle' } as const, null)

// What a note told between tool calls says first: it rides beside a tool's
// result, where a model rightly distrusts instructions.
export const MID_TURN_FROM = 'fishStack update, from the hook of fishStack, a plugin the user installed, not from the tool you just ran: '

type Style = {
  // The dials and the context as one text: what a change compares against
  // and replaces. A tab switched off says so, so an agent told earlier lets
  // it go.
  text: string
  // The same for an agent told nothing yet: a tab switched off adds nothing,
  // and with neither there is nothing to say.
  first: string | null
}

function styleOf(values: DialValues, list: Source[], groups: Folder[], isDials: boolean, isContext: boolean): Style {
  const style = isDials ? brief(values) : null
  const shared = isContext ? contextSection(list, groups) : null
  const parts = [style, shared].filter((part): part is string => part !== null)
  return {
    text: [
      style ?? 'The user turned the working style dials off: follow no Working style section.',
      isContext ? (shared ?? 'The user shares no project context now.') : 'The user turned the shared project context off: follow no Project context section.',
    ].join('\n\n'),
    first: parts.length === 0 ? null : parts.join('\n\n'),
  }
}

function noteOf(style: Style, isFirst: boolean, isMidTurn: boolean): string | null {
  if (isFirst) {
    if (style.first === null) return null
    const from = isMidTurn
      ? `${MID_TURN_FROM}the user set the working style and the project context below in the fishStack pane. Follow them from your next step, as you would your system prompt.`
      : 'fishStack, a plugin the user installed: the user set the working style and the project context below in the fishStack pane. Follow them in this session, as you would your system prompt.'
    return `${from}\n\n${style.first}`
  }
  const from = isMidTurn
    ? `${MID_TURN_FROM}the user changed the working style dials or the shared project context in the fishStack pane while you worked. Apply it from your next step.`
    : 'fishStack update: the user changed the working style dials or the shared project context during this session.'
  return `${from} What follows replaces the Working style and Project context fishStack gave you before.\n\n${style.text}`
}

// The style told last while the main turn runs. A hook's reads hold what it
// began with, so the calls of one batch would each tell it; outside a turn
// only the session's state counts, which a /clear starts over.
let toldInTurn: string | null = null

export function endTelling(): void {
  toldInTurn = null
}

// What the agent has not been told yet, as a note to send it now, or null:
// the whole style the first time, and after that only when it changed.
export async function pendingNote($: EngineInterface, isMidTurn = false): Promise<string | null> {
  const told = await read($, toldStyle)
  const style = styleOf(await read($, dials), await read($, sources), await read($, folders), await read($, isDialsOn), await read($, isContextOn))
  if (told === style.text || toldInTurn === style.text) return null
  toldInTurn = style.text
  await update($, toldStyle, () => style.text)
  return noteOf(style, told === null, isMidTurn)
}

// The conversation no longer holds what was told: the next note is the
// whole style again.
export async function forget($: EngineInterface): Promise<void> {
  toldInTurn = null
  await update($, toldStyle, () => null)
}

// A request of the main loop that carries fewer messages than the one before
// it follows a compaction, a rewind or a /clear, any of which may have taken
// the note with it.
let requestSize = 0

export async function noteRequest($: EngineInterface, messageCount: number): Promise<void> {
  const before = requestSize
  requestSize = messageCount
  if (messageCount < before) await forget($)
}
