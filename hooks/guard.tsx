import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { BALANCED } from './dials'
import { crewRefusal, EDIT_TOOLS, foresightRefusal, isShellWrite, noteAgent, noteChange, notePlan, noteSaid, SUBAGENT_TOOLS } from './enforce'
import { noteRequest, pendingNote } from './tell'

const dials = atom({ plugin: 'fishstack', key: 'dials' } as const, BALANCED)
const isDialsOn = atom({ plugin: 'fishstack', key: 'isDialsOn' } as const, true)
const isEnforced = atom({ plugin: 'fishstack', key: 'isEnforced' } as const, true)
const refusals = atom({ plugin: 'fishstack', key: 'refusals' } as const, {})

// fishStack's refusals are its rules at work, not a failure: their rows in
// the transcript are drawn in teal, not as the engine's red error. Kept by
// call, the latest few.
const REFUSAL_COLOR = '#2ec4b6'
const REFUSALS_KEPT = 50

async function refuse($: EngineInterface, id: string | undefined, text: string): Promise<{ deny: string }> {
  if (id !== undefined) {
    await update($, refusals, now => Object.fromEntries([...Object.entries(now), [id, text]].slice(-REFUSALS_KEPT)))
  }
  return { deny: text }
}

type Call = { tool: string; agentId?: string; command?: unknown; plan?: unknown }

// Whether the dials are enforced now: on, and their Enforce switch on.
async function isEnforcing($: EngineInterface): Promise<boolean> {
  return (await read($, isDialsOn)) && (await read($, isEnforced))
}

// The dials' refusal of a call before it runs, or null. Any failure here
// lets the call through: enforcement must never be what stops a session.
async function refusalOf($: EngineInterface, call: Call): Promise<string | null> {
  try {
    // Subagents work as they are told; the dials hold the main agent.
    if (call.agentId !== undefined || !(await isEnforcing($))) return null
    const values = await read($, dials)
    if (SUBAGENT_TOOLS.has(call.tool)) return crewRefusal(values.crew)
    if (EDIT_TOOLS.has(call.tool)) return foresightRefusal(values.foresight)
    return null
  } catch {
    return null
  }
}

// What a call that ran tells the turn's facts. Never throws.
function record(call: Call, isError: boolean): void {
  try {
    if (call.tool === 'Bash' && typeof call.command === 'string') {
      if (!isError && isShellWrite(call.command)) noteChange()
      return
    }
    if (isError) return
    if (EDIT_TOOLS.has(call.tool)) noteChange()
    else if (call.agentId === undefined && SUBAGENT_TOOLS.has(call.tool)) noteAgent()
    else if (call.agentId === undefined && (call.tool === 'TodoWrite' || call.tool === 'ExitPlanMode')) notePlan()
  } catch {
    // The facts are a hint; a call is never failed over them.
  }
}

export function registerGuard(on: On): void {
  // What the main agent writes, noted as it streams and passed on untouched:
  // Foresight's spec, read before the edit that follows it in one response.
  on('turn.step', async function* ($, e, next) {
    // A main-loop request smaller than the last may have lost what the agent
    // was told of the dials and the context (tell.ts).
    if (e.agentId === undefined) await noteRequest($, e.messageCount).catch(() => undefined)
    const stream = next(e)
    let block: number | null = null
    for await (const chunk of stream) {
      if (e.agentId === undefined && chunk.kind === 'text') {
        // Blocks and steps apart, so a heading starts its own line.
        if (chunk.index !== block) noteSaid('\n')
        block = chunk.index
        noteSaid(chunk.text)
      }
      yield chunk
    }
    // Returning nothing lets the result beneath stand.
  })

  on('tool.call', async ($, e, next) => {
    const tool = String(e.tool)
    const call = { ...(e as unknown as Call), tool }
    const refusal = await refusalOf($, call)
    if (refusal !== null) return refuse($, e.tool_use_id, refusal)
    const done = await next(e)
    record(call, 'deny' in done || (done as { isError?: boolean }).isError === true)
    // A change made mid-turn reaches the agent before its next request, not
    // at the next prompt: the note rides after the tool's result, after
    // everything cached, so the cache holds. So does the whole style where
    // no prompt carried it (a slash command's turn, the request after a
    // compaction). The main loop's calls only: a subagent told would mark it
    // told for nobody. A failure here leaves the result as it is.
    try {
      if (call.agentId !== undefined || done.deny !== undefined) return done
      const note = await pendingNote($, true)
      return note === null ? done : { ...done, context: [...(done.context ?? []), note] }
    } catch {
      return done
    }
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: 'fishStack could not check this call, so it was refused.' },
  )

  // A call fishStack refused draws its reason in teal where the engine would
  // draw a red error.
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const text = e.props.isErrored ? (await read($, refusals))[e.props.tool_use_id] : undefined
    if (text === undefined) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    // The terminal hangs a result under its row with ⎿, as the engine does.
    return e.surface === 'terminal' ? (
      <Box>
        <Text dimColor>{'  ⎿  '}</Text>
        <Text color={REFUSAL_COLOR} wrap="wrap">
          {text}
        </Text>
      </Box>
    ) : (
      <Text color={REFUSAL_COLOR} wrap="wrap">
        {text}
      </Text>
    )
  })
}
