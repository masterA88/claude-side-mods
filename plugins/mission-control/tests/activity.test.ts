import { expect, mock, test } from 'claude-code/testing'

import type { FeedItem } from '../types'
import { agentDone, agentStarted, asked, fold, mainDone, mcpName, sayWhat, story, took, waitingFor, when, whoWidth } from '../src/activity'
import type { StoryLine } from '../src/activity'

const say = (tool: string, input: Record<string, unknown>, isError = false) => sayWhat(tool, input, isError)
const text = (tool: string, input: Record<string, unknown>, isError = false) => say(tool, input, isError)?.text

// a feed item as the hooks store it
const step = (at: number, who: string, tool: string, input: Record<string, unknown>, isError = false): FeedItem => {
  const s = sayWhat(tool, input, isError)
  if (!s) throw new Error('no line for ' + tool)
  return {
    at,
    who,
    tool,
    detail: '',
    isError,
    text: s.text,
    group: s.group,
    item: s.item,
    actor: who === 'Claude' ? 'claude' : who === 'you' ? 'you' : 'agent',
    tone: s.isNeeds ? 'needs' : null,
  }
}
const storyItem = (at: number, who: string, actor: 'you' | 'claude' | 'agent', line: string, isError = false): FeedItem => ({
  at,
  who,
  tool: '',
  detail: '',
  isError,
  text: line,
  group: null,
  item: null,
  actor,
  tone: 'story',
})

// a line as the pane lays it out, without the colours
const plain = (lines: StoryLine[], now: number) => {
  const w = whoWidth(lines)
  return lines.map(l => `${when(now - l.at).padStart(7)} ${l.who.padEnd(w).slice(0, w)} ${l.old ? `${l.old.tool} ${l.old.detail}` : l.text}`)
}

test('a command reads as its description, else as a short cut of the command', () => {
  expect(text('Bash', { command: 'git status', description: 'Show working tree status' })).toBe('show working tree status')
  expect(text('Bash', { command: 'ls', description: 'QA the deploy' })).toBe('QA the deploy')
  expect(text('Bash', { command: 'cd ~/.claude/mods && grep -n "feed" hooks/register.tsx | head -80 && echo done' })).toBe(
    'ran a command: cd ~/.claude/mods && grep -n "feed" hooks/register.tsx | head -80 && echo done',
  )
  expect(text('Bash', { command: 'npm test', description: 'Run the tests' }, true)).toBe('run the tests (failed)')
  expect(say('Bash', { command: 'ls' })?.group).toBeNull()
})

test('file tools name the file by its base name', () => {
  expect(text('Read', { file_path: '/Users/me/.claude/mods/mission-control/hooks/register.tsx' })).toBe('read register.tsx')
  expect(text('Write', { file_path: '/tmp/notes.md', content: 'x' })).toBe('wrote notes.md')
  expect(text('Edit', { file_path: 'C:\\work\\app.ts', old_string: 'a', new_string: 'b' })).toBe('edited app.ts')
  expect(text('NotebookEdit', { notebook_path: '/x/analysis.ipynb', new_source: '' })).toBe('edited analysis.ipynb')
  expect(say('Read', { file_path: '/a/b/c.ts' })).toEqual({ text: 'read c.ts', group: 'read', item: 'c.ts', isNeeds: false })
})

test('a failed file step says it could not, and never folds', () => {
  expect(say('Read', { file_path: '/a/missing.ts' }, true)).toEqual({ text: 'could not read missing.ts', group: null, item: null, isNeeds: false })
  expect(text('Edit', { file_path: '/a/app.ts' }, true)).toBe('could not edit app.ts')
  expect(text('Write', { file_path: '/a/out.json' }, true)).toBe('could not write out.json')
})

test('reading a skill or a guide reads as the skill', () => {
  expect(text('Read', { file_path: '/Users/me/.claude/skills/humanizer/SKILL.md' })).toBe('read the skill “humanizer”')
  expect(text('Read', { file_path: '/Users/me/.claude/skills/data-pipeline-design/guides/airflow/GUIDE.md' })).toBe(
    'read the guide “airflow” of the skill “data-pipeline-design”',
  )
})

test('searches say what was looked for', () => {
  expect(text('Grep', { pattern: 'tool.call', path: 'hooks' })).toBe('searched the code for “tool.call”')
  expect(text('Glob', { pattern: '**/*.test.ts' })).toBe('looked for files matching “**/*.test.ts”')
  expect(text('WebSearch', { query: 'claude code plugin api' })).toBe('searched the web for “claude code plugin api”')
  expect(text('WebFetch', { url: 'https://www.example.com/docs/page?x=1', prompt: 'read' })).toBe('opened a page on example.com')
  expect(text('WebFetch', { url: 'https://docs.github.com/x' }, true)).toBe('opened a page on docs.github.com (failed)')
})

test('skills, questions, plans, the to-do list, tool loading and messages', () => {
  expect(text('Skill', { skill: 'humanizer' })).toBe('used the skill “humanizer”')
  const q = say('AskUserQuestion', { questions: [{ question: 'Which build should I validate against?' }] })
  expect(q).toEqual({ text: 'asked you: “Which build should I validate against?”', group: null, item: null, isNeeds: true })
  expect(text('AskUserQuestion', {})).toBe('asked you a question')
  expect(say('ExitPlanMode', { plan: '...' })?.isNeeds).toBe(true)
  expect(text('ExitPlanMode', {})).toBe('showed you a plan to approve')
  for (const t of ['TodoWrite', 'TaskCreate', 'TaskUpdate']) expect(text(t, {})).toBe('updated the to-do list')
  expect(text('ToolSearch', { query: 'select:WebFetch' })).toBe('loaded more tools')
  expect(text('SendMessage', { to: 'data-researcher', message: 'hi' })).toBe('sent a message to data-researcher')
  expect(text('SendMessage', { to: { agentId: 'x' }, message: 'hi' })).toBe('sent a message to another agent')
})

test('an agent start is told by the spawn line, not as a tool line', () => {
  expect(say('Agent', { description: 'x', prompt: 'y' })).toBeNull()
  expect(say('Task', { description: 'x', prompt: 'y' })).toBeNull()
})

test('MCP tools read as the service and the action', () => {
  expect(mcpName('mcp__claude_ai_Slack__slack_send_message')).toBe('Slack: send message')
  expect(mcpName('mcp__claude-in-chrome__navigate')).toBe('Chrome: navigate')
  expect(mcpName('mcp__claude_ai_Google_Calendar__list_events')).toBe('Google Calendar: list events')
  expect(mcpName('mcp__plugin_consensus_Consensus__search')).toBe('Consensus: search')
  expect(mcpName('mcp__claude_ai_Linear__save_issue')).toBe('Linear: save issue')
  expect(mcpName('Read')).toBeNull()
  expect(text('mcp__claude_ai_Gmail__search_threads', { query: 'x' })).toBe('Gmail: search threads')
  expect(text('mcp__claude_ai_Gmail__send_message', {}, true)).toBe('Gmail: send message (failed)')
})

test('any other tool is used by name', () => {
  expect(text('Monitor', {})).toBe('used Monitor')
  expect(text('CronCreate', {}, true)).toBe('used CronCreate (failed)')
})

test('a run of one kind of step by one actor folds into one line', () => {
  const t = 1_000_000
  const lines = story([
    step(t, 'Claude', 'Read', { file_path: '/x/a.ts' }),
    step(t + 5_000, 'Claude', 'Read', { file_path: '/x/b.ts' }),
    step(t + 10_000, 'Claude', 'Read', { file_path: '/x/c.ts' }),
    step(t + 15_000, 'Claude', 'Read', { file_path: '/x/d.ts' }),
  ])
  expect(lines).toHaveLength(1)
  expect(lines[0]?.text).toBe('read 4 files: a.ts, b.ts, c.ts +1')
  expect(lines[0]?.at).toBe(t + 15_000)
  expect(lines[0]?.count).toBe(4)
})

test('folding stops at another actor, another kind, a failure or a long gap', () => {
  const t = 1_000_000
  const lines = story([
    step(t, 'Claude', 'Read', { file_path: '/x/a.ts' }),
    step(t + 1_000, 'data-researcher', 'Read', { file_path: '/x/b.ts' }),
    step(t + 2_000, 'data-researcher', 'Edit', { file_path: '/x/b.ts' }),
    step(t + 3_000, 'data-researcher', 'Edit', { file_path: '/x/c.ts' }, true),
    step(t + 4_000, 'data-researcher', 'Edit', { file_path: '/x/d.ts' }),
    step(t + 4_000 + 121_000, 'data-researcher', 'Edit', { file_path: '/x/e.ts' }),
  ])
  expect(lines.map(l => l.text)).toEqual(['read a.ts', 'read b.ts', 'edited b.ts', 'could not edit c.ts', 'edited d.ts', 'edited e.ts'])
})

test('the same thing again counts times, and steps with no item fold too', () => {
  const t = 1_000_000
  expect(story([step(t, 'Claude', 'Read', { file_path: '/x/a.ts' }), step(t + 1, 'Claude', 'Read', { file_path: '/y/a.ts' })])[0]?.text).toBe('read a.ts (2 times)')
  const todo = story([step(t, 'Claude', 'TodoWrite', {}), step(t + 1, 'Claude', 'TaskUpdate', {}), step(t + 2, 'Claude', 'TaskCreate', {})])
  expect(todo.map(l => l.text)).toEqual(['updated the to-do list (3 times)'])
  const slack = story([step(t, 'Claude', 'mcp__claude_ai_Slack__slack_read_channel', {}), step(t + 1, 'Claude', 'mcp__claude_ai_Slack__slack_read_channel', {})])
  expect(slack.map(l => l.text)).toEqual(['Slack: read channel (2 times)'])
  const grep = story([step(t, 'Claude', 'Grep', { pattern: 'feed' }), step(t + 1, 'Claude', 'Grep', { pattern: 'log(' })])
  expect(grep[0]?.text).toBe('searched the code for 2 things: “feed”, “log(”')
  expect(fold('opened a page on a.com', 'page', ['a.com', 'b.com'], 2)).toBe('opened 2 pages: a.com, b.com')
})

test('steps that wait on you, and story lines, are never folded and keep their tone', () => {
  const t = 1_000_000
  const lines = story([
    step(t, 'Claude', 'AskUserQuestion', {}),
    step(t + 1, 'Claude', 'AskUserQuestion', {}),
    storyItem(t + 2, 'you', 'you', 'asked: “hi”'),
  ])
  expect(lines.map(l => [l.text, l.isNeeds, l.isStory])).toEqual([
    ['asked you a question', true, false],
    ['asked you a question', true, false],
    ['asked: “hi”', false, true],
  ])
})

test('a line stored before this version draws the old way', () => {
  const old: FeedItem = { at: 5, who: 'claude', tool: 'Bash', detail: 'git status', isError: false }
  const [line] = story([old])
  expect(line?.old).toEqual({ tool: 'Bash', detail: 'git status' })
  expect(line?.actor).toBe('claude')
  expect(story([{ ...old, who: 'sfr' }])[0]?.actor).toBe('agent')
})

test('times read the way a person says them', () => {
  expect(when(2_000)).toBe('now')
  expect(when(40_000)).toBe('40s ago')
  expect(when(185_000)).toBe('3m ago')
  expect(when(3_700_000)).toBe('1h ago')
  expect(when(2 * 86_400_000)).toBe('2d ago')
  expect(took(40_000)).toBe('40s')
  expect(took(190_000)).toBe('3m 10s')
  expect(took(3_900_000)).toBe('1h 5m')
})

test('the story lines: what you asked, how a turn ended, agents starting and finishing, waiting for your OK', () => {
  expect(asked('fix the Activity section so I can read it')).toBe('asked: “fix the Activity section so I can read it”')
  expect(asked('<task-notification>done</task-notification>')).toBeNull()
  expect(asked('   ')).toBeNull()
  expect(asked('x'.repeat(500))?.length).toBe('asked: “”'.length + 400)
  expect(mainDone('answer', 190_000)).toBe('finished answering (took 3m 10s)')
  expect(mainDone('aborted', 12_000)).toBe('was stopped after 12s')
  expect(mainDone('error', null)).toBe('hit an error')
  expect(agentStarted('data-researcher', 'Scan agent memory papers')).toBe('started data-researcher: “Scan agent memory papers”')
  expect(agentStarted('Explore', '')).toBe('started Explore')
  expect(agentDone('answer', 'Scan agent memory papers', 610_000)).toBe('finished: “Scan agent memory papers” (took 10m 10s)')
  expect(agentDone('error', 'Scan agent memory papers', 5_000)).toBe('failed: “Scan agent memory papers”')
  expect(waitingFor('Bash')).toBe('is waiting for your OK to run a command')
  expect(waitingFor('mcp__claude_ai_Slack__slack_send_message')).toBe('is waiting for your OK to use Slack: send message')
  expect(waitingFor('Monitor')).toBe('is waiting for your OK to use Monitor')
})

test('the who column fits the longest name, up to 16', () => {
  const t = 0
  expect(whoWidth(story([storyItem(t, 'you', 'you', 'a')]))).toBe(3)
  expect(whoWidth(story([storyItem(t, 'Claude', 'claude', 'a'), storyItem(t, 'data-researcher', 'agent', 'b')]))).toBe(15)
  expect(whoWidth(story([storyItem(t, 'salesforce-feature-investigator', 'agent', 'a')]))).toBe(16)
})

test('a realistic session reads as a story', () => {
  const t = Date.parse('2026-12-21T09:00:00Z')
  const items: FeedItem[] = [
    storyItem(t, 'you', 'you', asked('can we make the Activity section something a person can read?') ?? ''),
    step(t + 3_000, 'Claude', 'Read', { file_path: '/Users/me/.claude/skills/humanizer/SKILL.md' }),
    step(t + 8_000, 'Claude', 'Bash', { command: 'rsync -a a/ b/', description: 'Copy the mod to scratch and read types and tests' }),
    step(t + 20_000, 'Claude', 'Read', { file_path: '/x/hooks/register.tsx' }),
    step(t + 25_000, 'Claude', 'Read', { file_path: '/x/types/index.d.ts' }),
    step(t + 30_000, 'Claude', 'Read', { file_path: '/x/tests/board.test.ts' }),
    step(t + 31_000, 'Claude', 'Read', { file_path: '/x/tests/usage.test.ts' }),
    storyItem(t + 40_000, 'Claude', 'claude', agentStarted('data-researcher', 'Scan agent memory papers')),
    step(t + 50_000, 'data-researcher', 'WebSearch', { query: 'agent memory benchmark 2026' }),
    storyItem(t + 55_000, 'data-researcher', 'agent', waitingFor('mcp__claude_ai_Slack__slack_send_message')),
    step(t + 65_000, 'data-researcher', 'mcp__claude_ai_Slack__slack_send_message', {}),
    step(t + 70_000, 'Claude', 'Edit', { file_path: '/x/hooks/register.tsx' }, true),
    step(t + 80_000, 'Claude', 'AskUserQuestion', { questions: [{ question: 'Deploy to the live mod now?' }] }),
    storyItem(t + 600_000, 'data-researcher', 'agent', agentDone('answer', 'Scan agent memory papers', 560_000)),
    storyItem(t + 610_000, 'Claude', 'claude', mainDone('answer', 610_000)),
  ]
  const shown = plain(story(items), t + 640_000)
  expect(shown).toEqual([
    '10m ago you             asked: “can we make the Activity section something a person can read?”',
    '10m ago Claude          read the skill “humanizer”',
    '10m ago Claude          copy the mod to scratch and read types and tests',
    '10m ago Claude          read 4 files: register.tsx, index.d.ts, board.test.ts +1',
    '10m ago Claude          started data-researcher: “Scan agent memory papers”',
    ' 9m ago data-researcher searched the web for “agent memory benchmark 2026”',
    ' 9m ago data-researcher is waiting for your OK to use Slack: send message',
    ' 9m ago data-researcher Slack: send message',
    ' 9m ago Claude          could not edit register.tsx',
    ' 9m ago Claude          asked you: “Deploy to the live mod now?”',
    '40s ago data-researcher finished: “Scan agent memory papers” (took 9m 20s)',
    '30s ago Claude          finished answering (took 10m 10s)',
  ])
})

// end to end through the hooks: a prompt, tool calls, an agent and a turn's end land in the pane in plain words
test('the pane draws the feed in plain words', async ($, on) => {
  mock.clock(on)
  on('agent.spawn', async () => ({ model: 'claude-haiku-5-5', agentId: 'a1' }))
  on('tool.call', async () => ({ result: {} }) as never)
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', async () => ({ text: '' }))
  await $.turn.start({ text: 'make the activity readable', turnId: 't1' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/x/hooks/register.tsx' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/x/types/index.d.ts' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git status', description: 'Show working tree status' } as never)
  await $.agent.spawn({ tool_use_id: 't2', prompt: 'look', description: 'Map the feed code', subagentType: 'Explore', provider: { plugin: 'engine' } } as never)
  await $.tool.call({ tool: 'Grep', pattern: 'feed', agentId: 'a1' } as never)
  await $.tool.call({ tool: 'Agent', description: 'x', prompt: 'y' } as never)
  await $.turn.complete({ reason: 'answer', turnId: 't3', agentId: 'a1' } as never)
  await $.turn.complete({ reason: 'answer', turnId: 't1' } as never)

  for (const surface of ['terminal', 'desktop'] as const) {
    const pane = await $.ui.mount({ plugin: 'mission-control', surface, component: 'Pane', requestId: 'mission-control', props: { bodyColumns: 100 } } as never)
    for (const line of [/asked: “make the activity readable”/, /read 2 files: register\.tsx, index\.d\.ts/, /show working tree status/, /started Explore: “Map the feed code”/, /searched the code for “feed”/, /finished: “Map the feed code”/, /finished answering \(took \d+s\)/]) {
      expect(await pane.find({ type: 'Text', text: line })).toBeDefined()
    }
    expect(await pane.find({ type: 'Text', text: /used Agent/ })).toBeUndefined()
    await pane.unmount()
  }
})
