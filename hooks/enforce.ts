// The dials enforced in code, not only asked for in the prompt. Only rules a
// hook can check without guessing, and each built so it can never trap a
// session: a check that fails lets the call through, and a refused edit is
// refused twice at most. The end of a turn is never held back: what a dial
// asks of it (tests run, criteria listed) is left to its prompt.
//
// The facts are kept as the turn happens (turn.start resets them; guard.ts
// records each tool call and the text the agent streams), never parsed back
// from the transcript.
import type { DialKey } from '../types'

export type TurnFacts = {
  // What the main agent has written this turn, as it streamed: a spec
  // written in the same response as the edit counts before that edit runs,
  // which the transcript, written once the response ends, cannot show.
  said: string
  // Files or the working tree changed: Edit, Write and the like, a shell
  // command that is not a known read, by the agent or a subagent.
  changes: number
  // Subagents the main agent started this turn.
  agents: number
  // A plan the agent made with a tool: TodoWrite, or ExitPlanMode's plan.
  isPlanned: boolean
  // How many edits Foresight has refused this turn.
  foresightRefusals: number
}

export function freshTurn(): TurnFacts {
  return { said: '', changes: 0, agents: 0, isPlanned: false, foresightRefusals: 0 }
}

// The turn under way in this process; null outside one.
let facts: TurnFacts = freshTurn()

export function beginTurn(): void {
  facts = freshTurn()
}

export function turnFacts(): TurnFacts {
  return facts
}

export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
export const SUBAGENT_TOOLS = new Set(['Agent', 'Task'])
// Foresight never refuses more often than this in one turn: past it, the
// agent edits whatever it wrote first.
export const MAX_FORESIGHT_REFUSALS = 2

// A shell command that plainly writes a file: a redirect into one (not
// /dev/null, not 2>&1), an in-place edit, or a copy, move, touch or tee.
// Anything else, git and npm included, is not counted as a change: a
// command merely not known to be a read must never count as the turn's
// first edit.
const SHELL_WRITE = /(^|[^0-9&>])>{1,2}\s*(?!\/dev\/null|&)[^\s|;&]|\bsed\s+(-[a-zA-Z]*\s+)*-i\b|\bperl\s+-[a-z]*i|\btee\b|(^|[\s;&|(])(cp|mv|touch|install)\s/

export function isShellWrite(command: string): boolean {
  return SHELL_WRITE.test(command)
}

// A change, as guard.ts sees each call go through.
export function noteChange(): void {
  facts.changes++
}

export function noteAgent(): void {
  facts.agents++
}

export function notePlan(): void {
  facts.isPlanned = true
}

// A piece of the main agent's visible text, as guard.ts sees it stream.
export function noteSaid(text: string): void {
  facts.said += text
}

// What Foresight's spec levels look for in what the agent wrote this turn.
export function hasSpec(level: number, texts: string[]): boolean {
  const said = texts.join('\n')
  if (!/acceptance criteria/i.test(said)) return false
  if (level < 5) return true
  return ['problem', 'approach', 'alternatives'].every(heading => new RegExp(`(^|\\n)\\s*(#+\\s*|\\*\\*)?${heading}`, 'i').test(said))
}

// Foresight 4 and 5: the turn's first edit waits for a spec, once or twice.
// Levels 1 to 3 are left to the prompt: a plan of steps is too loose a thing
// to hold an edit back for.
export function foresightRefusal(level: number): string | null {
  if (level < 4 || facts.isPlanned || facts.changes > 0) return null
  if (facts.foresightRefusals >= MAX_FORESIGHT_REFUSALS) return null
  if (hasSpec(level, [facts.said])) return null
  facts.foresightRefusals++
  return level === 5
    ? 'fishStack dials, Foresight is Deep spec: before the first edit, post the spec as a message with the headings Problem, Constraints, Approach, Alternatives considered, Edge cases, Risks, Files, Acceptance criteria. Then edit.'
    : 'fishStack dials, Foresight is Write a spec: before the first edit, post a short spec as a message: the problem, your approach, the files involved and a list headed Acceptance criteria. Then edit.'
}

// Crew 1 and 2: no subagent, or one.
export function crewRefusal(level: number): string | null {
  if (level === 1) return 'Crew is set to Solo in fishStack: do the work yourself without subagents.'
  if (level === 2 && facts.agents >= 1) return 'fishStack dials, Crew is Scouts: one scout per request, and it has been sent. Do the rest yourself.'
  return null
}

// What a dial's level enforces, for its card; null when it is prompt-only.
export function enforcedRule(key: DialKey, level: number): string | null {
  switch (key) {
    case 'foresight':
      return level >= 4 ? `The first edit of a request waits for ${level === 5 ? 'the deep spec' : 'a spec with Acceptance criteria'} (asked twice at most).` : null
    case 'crew':
      return level === 1 ? 'Subagents are refused.' : level === 2 ? 'One subagent per request; more are refused.' : null
    case 'autonomy':
      return level === 5 ? 'A question nobody answers is answered with its recommended option after the wait.' : null
    default:
      return null
  }
}
