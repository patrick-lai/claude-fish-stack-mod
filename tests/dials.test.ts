import { expect, test } from 'claude-code/testing'

import { activate, mountPane, openCard, startSession, styleTold, toldWith, world } from './world'

const dialsSection = styleTold

test('dragging a dot on the desktop radar sets that dial, and the agent is told', async ($, on) => {
  world(on, { isRepo: false })
  await startSession($)
  const ui = await mountPane($, 'desktop')
  await openCard(ui, 'dials')
  // The radar is 360 by 300 pixels; laid out at 45 by 15 cells, a cell is 8 by 20.
  await ui.resize({ columns: 45, rows: 15, in: 'radar-drag' })

  // Tenacity's spoke points down and right; press near the centre, then drag out.
  await ui.pointer({ type: 'down', x: 24, y: 8, button: 'left', in: 'radar-drag' })
  expect(await dialsSection($)).toContain('Tenacity (One pass)')
  await ui.pointer({ type: 'move', x: 33, y: 10, button: 'left', in: 'radar-drag' })
  await ui.pointer({ type: 'up', x: 33, y: 10, button: 'left', in: 'radar-drag' })
  expect(await dialsSection($)).toContain('Tenacity (Goal mode)')
  // The dial dragged is the one selected: its row opens on what it does now.
  expect(await ui.find({ text: /How hard it pushes to finish: Sets acceptance criteria/ })).toBeDefined()

  // Arrow keys move the focus to Autonomy and lower it.
  await ui.key({ key: 'right', in: 'radar-drag' })
  await ui.key({ key: 'down', in: 'radar-drag' })
  expect(await dialsSection($)).toContain('Autonomy (Check in)')
})

test('the working style the model is told follows the dials', async ($, on) => {
  world(on, { isRepo: false })
  await startSession($)
  expect(await dialsSection($)).toContain('Foresight (Plan steps)')

  const ui = await mountPane($, 'terminal')
  await openCard(ui, 'dials')
  await ui.press({ key: 'pip-foresight-5' })
  await ui.press({ key: 'pip-voice-1' })
  const section = await dialsSection($)
  expect(section).toContain('Foresight (Deep spec)')
  expect(section).toContain('Voice (Silent)')
  expect(await ui.find({ text: /Custom/ })).toBeDefined()

  await activate(ui, 'preset-Quick')
  expect(await dialsSection($)).toContain('Crew (Solo)')
})

test('Crew set to Solo refuses subagents', async ($, on) => {
  world(on, { isRepo: false })
  await startSession($)
  const agent = { tool: 'Agent', description: 'scout', prompt: 'find the code' } as const
  expect((await $.tool.call(agent)).deny).toBeUndefined()

  const ui = await mountPane($, 'terminal')
  await openCard(ui, 'dials')
  await ui.press({ key: 'pip-crew-1' })
  expect((await $.tool.call(agent)).deny).toContain('Solo')
})

test('the working style reaches the model with the first prompt, a change with the next, each once', async ($, on) => {
  world(on, { isRepo: false })
  await startSession($)
  const first = await toldWith($)
  expect(first).toContain('fishStack, a plugin the user installed')
  expect(first).toContain('Foresight (Plan steps)')
  expect(await toldWith($)).toBe('')

  const ui = await mountPane($, 'terminal')
  await openCard(ui, 'dials')
  await ui.press({ key: 'pip-voice-5' })
  const told = await toldWith($)
  expect(told).toContain('fishStack update')
  expect(told).toContain('Voice (Teach)')
  expect(await toldWith($)).toBe('')
})

test('a dial changed mid-turn reaches the agent after its next tool call, not only at the next prompt', async ($, on) => {
  world(on, { isRepo: false })
  await startSession($)
  await toldWith($)
  const call = async (agentId?: string) =>
    ((await $.tool.call({ tool: 'Read', file_path: '/repo/a.ts', ...(agentId === undefined ? {} : { agentId }) } as never)).context ?? []).join('\n')
  expect(await call()).toBe('')

  const ui = await mountPane($, 'terminal')
  await openCard(ui, 'dials')
  await ui.press({ key: 'pip-voice-5' })
  // A subagent's call does not take it: the main agent has not been told.
  expect(await call('sub-1')).toBe('')
  const told = await call()
  expect(told).toContain('not from the tool you just ran')
  expect(told).toContain('Voice (Teach)')
  // Told once: neither the next call nor the next prompt says it again.
  expect(await call()).toBe('')
  expect(await toldWith($)).toBe('')
})

test('a turn no prompt told (a slash command, a compaction) is told after its first tool call, once a batch', async ($, on) => {
  world(on, { isRepo: false })
  on('turn.step', async function* ($, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'tool_use', usage: null } as never
  })
  await startSession($)
  const call = async () => ((await $.tool.call({ tool: 'Read', file_path: '/repo/a.ts' } as never)).context ?? []).join('\n')
  const step = async (messageCount: number) => {
    const stream = $.turn.step({ turnId: 't', index: 0, model: 'claude', messageCount })
    while (!(await stream.next()).done);
  }
  // A slash command's line carries no note; the calls it leads to do, and
  // of two that run together only one.
  expect((await $.prompt.submit({ text: '/review', command: { name: 'review' }, wait: false, origin: { kind: 'composer' } } as never)).context ?? []).toEqual([])
  const together = await Promise.all([call(), call()])
  expect(together.filter(note => note.includes('Foresight (Plan steps)'))).toHaveLength(1)
  expect(await call()).toBe('')

  // A request smaller than the last: the conversation was compacted, and
  // what it held of the style may be gone.
  await step(40)
  expect(await call()).toBe('')
  await step(3)
  expect(await call()).toContain('Foresight (Plan steps)')
  expect(await call()).toBe('')
})
