// The dials enforced in code: what each rule refuses or asks for, and that
// none of it can trap a session (refusals capped, the end of a request held
// back once, a failure letting things through, the switches turning it all off).
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { activate, mountPane, openCard, startSession, world } from './world'

// The test runner's own timer, which the mod's types leave out.
declare function setTimeout(run: () => void, ms: number): unknown

const AUTOPILOT = { foresight: 4, crew: 3, tenacity: 5, autonomy: 5, proof: 4, voice: 2 }

// The agent's turns: what it says arrives through turn.step, streamed in
// pieces as the engine streams a response.
function transcript(on: On) {
  let pieces: string[] = []
  on('turn.step', async function* ($, e) {
    for (const text of pieces) yield { kind: 'text', index: 0, text } as const
    return { turnId: e.turnId, index: e.index, answer: pieces.join(''), toolUses: [], stopReason: 'tool_use', usage: null } as never
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  let step = 0
  return {
    // Streams the text, as the tool calls of a response run after the text
    // before them; in two pieces, so a spec split mid-word still counts.
    say: async ($: Engine, text: string, agentId?: string) => {
      const half = Math.ceil(text.length / 2)
      pieces = [text.slice(0, half), text.slice(half)]
      const stream = $.turn.step({ turnId: 't', index: step++, model: 'claude', messageCount: 1, ...(agentId === undefined ? {} : { agentId }) })
      const seen: string[] = []
      for (;;) {
        const step = await stream.next()
        if (step.done) {
          // Passed on untouched, chunks and result.
          expect(seen.join('')).toBe(text)
          expect(step.value.answer).toBe(text)
          return
        }
        if (step.value.kind === 'text') seen.push(step.value.text)
      }
    },
  }
}

// A request of the person's: their prompt, and the turn it starts.
async function turn($: Engine, text: string) {
  await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text, turnId: `t-${text}` } as never)
}

const edit = ($: Engine, path = '/repo/src/a.ts', agentId?: string) =>
  $.tool.call({ tool: 'Edit', file_path: path, old_string: 'a', new_string: 'b', ...(agentId === undefined ? {} : { agentId }) } as never) as Promise<{ deny?: string }>
const bash = ($: Engine, command: string) => $.tool.call({ tool: 'Bash', command } as never) as Promise<{ deny?: string }>
// The main agent ends its turn on `last`: `block` is what fishStack sends it
// back to do, as a prompt of its own, if the dials still owe something.
const stop = async ($: Engine, prompts: string[], last: string, reason = 'answer', agentId?: string) => {
  const before = prompts.length
  await $.turn.complete({ answer: last, reason, durationMs: 1, turnId: 't', ...(agentId === undefined ? {} : { agentId }) } as never)
  // The prompt is sent without the turn's end waiting on it.
  await new Promise<void>(resolve => setTimeout(() => resolve(), 20))
  return { block: prompts.slice(before).join('\n') || undefined }
}

test('Foresight at Write a spec: the first edit waits for a spec, twice at most, and only the main agent', async ($, on) => {
  world(on, { isRepo: false, store: { dials: AUTOPILOT } })
  const chat = transcript(on)
  await startSession($)
  await turn($, 'add a field')
  await chat.say($, 'I will add it.')
  // A subagent's words are not the spec.
  await chat.say($, 'Acceptance criteria: mine.', 'agent-1')
  expect((await edit($)).deny).toContain('Foresight is Write a spec')
  await chat.say($, 'Spec: add createdAt.\n\nAcceptance criteria\n1. the field is saved')
  expect((await edit($)).deny).toBeUndefined()
  // A subagent's edit is its own business.
  expect((await edit($, '/repo/src/a.ts', 'agent-1')).deny).toBeUndefined()

  // A next request asks again; an agent that ignores it is refused twice,
  // then let through.
  await turn($, 'and another')
  expect((await edit($)).deny).toBeDefined()
  expect((await edit($)).deny).toBeDefined()
  expect((await edit($)).deny).toBeUndefined()
})

// The spec and the edit in one response: the edit runs while the response is
// still being written, so the transcript does not hold the spec yet.
test('a spec streamed in the same response as the edit lets it through, whatever the transcript holds', async ($, on) => {
  world(on, { isRepo: false, store: { dials: AUTOPILOT } })
  on('session.messages', () => ({ value: [] }))
  const chat = transcript(on)
  await startSession($)
  await turn($, 'add a field')
  await chat.say($, 'Spec: add createdAt.\n\nAcceptance criteria\n1. the field is saved')
  expect((await edit($)).deny).toBeUndefined()
})

test('Foresight at Deep spec wants its headings, each starting a line, across responses', async ($, on) => {
  world(on, { isRepo: false, store: { dials: { ...AUTOPILOT, foresight: 5 } } })
  const chat = transcript(on)
  await startSession($)
  await turn($, 'go')
  await chat.say($, 'Problem: slow.\nApproach: cache.')
  expect((await edit($)).deny).toContain('Deep spec')
  await chat.say($, 'Alternatives considered: none.\nAcceptance criteria: fast.')
  expect((await edit($)).deny).toBeUndefined()
})

test('TodoWrite as the plan', async ($, on) => {
  world(on, { isRepo: false, store: { dials: AUTOPILOT } })
  transcript(on)
  await startSession($)
  await turn($, 'go')
  await $.tool.call({ tool: 'TodoWrite', todos: [] } as never)
  expect((await edit($)).deny).toBeUndefined()
})

test('Crew: Solo refuses subagents, Scouts allows one per request', async ($, on) => {
  world(on, { isRepo: false, store: { dials: { ...AUTOPILOT, crew: 2 } } })
  transcript(on)
  await startSession($)
  await turn($, 'look')
  const agent = () => $.tool.call({ tool: 'Agent', prompt: 'find it' } as never) as Promise<{ deny?: string }>
  expect((await agent()).deny).toBeUndefined()
  expect((await agent()).deny).toContain('Crew is Scouts')
  await turn($, 'look again')
  expect((await agent()).deny).toBeUndefined()
})

test('the end of a request that changed code is held back once for its checks and its criteria, never twice', async ($, on) => {
  const { prompts } = world(on, { isRepo: false, store: { dials: { ...AUTOPILOT, foresight: 1 } } })
  transcript(on)
  await startSession($)
  await turn($, 'fix it')
  // A question answered, nothing changed: nothing is asked for.
  expect((await stop($, prompts, 'It is in a.ts.')).block).toBeUndefined()
  await edit($)
  // A subagent's end, an interrupt and an error are not the request's end.
  expect((await stop($, prompts, 'Done.', 'answer', 'agent-1')).block).toBeUndefined()
  expect((await stop($, prompts, 'Done.', 'aborted')).block).toBeUndefined()
  const held = (await stop($, prompts, 'Done.')).block ?? ''
  expect(held).toContain('run the tests')
  expect(held).toContain('Acceptance criteria')
  // Already held back once: the turn that prompt starts ends as it likes,
  // whatever it still owes.
  await $.turn.start({ text: held, turnId: 't-held' } as never)
  await edit($)
  expect((await stop($, prompts, 'Done.')).block).toBeUndefined()
  // The person's next request: tests run after the last change and criteria
  // given, nothing owed.
  await turn($, 'and the other file')
  await edit($)
  await bash($, 'npm test')
  expect((await stop($, prompts, 'Acceptance criteria\n1. VERIFIED: npm test passes')).block).toBeUndefined()
  // A change after the tests needs them again.
  await bash($, "sed -i '' s/a/b/ src/a.ts")
  expect((await stop($, prompts, 'Acceptance criteria\n1. VERIFIED')).block).toContain('run the tests')
})

test('commands that only look things up are not changes: no hold-back for them', async ($, on) => {
  const { prompts } = world(on, { isRepo: false, store: { dials: { ...AUTOPILOT, foresight: 1 } } })
  transcript(on)
  await startSession($)
  await turn($, 'is it pushed?')
  // The very commands that once held a request back that changed nothing.
  for (const command of ['git status --short | head; git log --oneline -1; git ls-remote github refs/heads/main', 'npm view claude-fish-stack-mod version 2>&1 | tail -1', 'gh release view v0.5.1 --json url', 'ls -la docs/media 2>/dev/null']) {
    await bash($, command)
  }
  expect((await stop($, prompts, 'Yes, all pushed.')).block).toBeUndefined()
  // A command that plainly writes a file still counts.
  for (const command of ["echo 'x' > src/a.ts", "sed -i '' s/a/b/ src/a.ts", 'cp a.ts b.ts']) {
    await turn($, command)
    await bash($, command)
    expect((await stop($, prompts, 'Done.')).block, command).toContain('run the tests')
  }
})

test('docs alone are not held back for tests', async ($, on) => {
  const { prompts } = world(on, { isRepo: false, store: { dials: { ...AUTOPILOT, foresight: 1, tenacity: 3 } } })
  transcript(on)
  await startSession($)
  await turn($, 'docs')
  await edit($, '/repo/README.md')
  expect((await stop($, prompts, 'Updated the README.')).block).toBeUndefined()
})

test('with Enforce off, or the dials off, nothing is refused or held back', async ($, on) => {
  const { prompts } = world(on, { isRepo: false, store: { dials: { ...AUTOPILOT, crew: 1 } } })
  transcript(on)
  await startSession($)
  const ui = await mountPane($, 'terminal')
  await openCard(ui, 'dials')
  // A dial's row, opened, says the rule its level enforces.
  await ui.press({ key: 'dial-foresight' })
  expect(await ui.find({ text: /Enforced: The first edit of a request waits for a spec/ })).toBeDefined()
  await activate(ui, 'dials-enforce-off')
  expect(await ui.find({ text: /Enforced:/ })).toBeUndefined()
  await turn($, 'go')
  expect((await edit($)).deny).toBeUndefined()
  expect((await $.tool.call({ tool: 'Agent', prompt: 'x' } as never) as { deny?: string }).deny).toBeUndefined()
  expect((await stop($, prompts, 'Done.')).block).toBeUndefined()

  await activate(ui, 'dials-enforce-on')
  await activate(ui, 'dials-on-off')
  await turn($, 'again')
  expect((await edit($)).deny).toBeUndefined()
  expect((await stop($, prompts, 'Done.')).block).toBeUndefined()
})

// A refusal is fishStack's rule at work, not a failure: its row is teal,
// and an error that is not fishStack's keeps the engine's own drawing.
test("a call fishStack refused draws its reason in teal, not as a red error", async ($, on) => {
  world(on, { isRepo: false, store: { dials: { foresight: 1, crew: 1, tenacity: 2, autonomy: 4, proof: 2, voice: 2 } } })
  // The engine's own drawing of an errored result, beneath the plugin's.
  on('ui.render', { component: 'ToolResult' }, () => ({ type: 'Text', props: { color: 'error' }, children: ['Error'] }) as never)
  await startSession($)
  const denied = await $.tool.call({ tool: 'Agent', description: 'scout', prompt: 'find the code', tool_use_id: 'call-refused' } as never)
  expect(denied.deny).toContain('Solo')
  const row = (id: string) =>
    $.ui.mount({ plugin: 'fishstack', surface: 'terminal', component: 'ToolResult', requestId: id, props: { tool_use_id: id, tool: 'Agent', output: null, isErrored: true } })
  const refused = (await (await row('call-refused')).findAll({ type: 'Text' })).find(one => one.props.color === '#2ec4b6')
  expect(JSON.stringify(refused)).toContain(String(denied.deny))
  expect(await (await row('call-other')).drawn()).toMatchObject({ props: { color: 'error' }, children: ['Error'] })
})
