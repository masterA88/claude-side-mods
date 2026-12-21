import { describe, expect, test } from 'claude-code/testing'

import { CLAUDE_KEY, callDiff, detailOf, graphLine, skillOf, spawnDiff, startLine } from '../src/activity/activity'
import { assignColors } from '../src/graph/palette'
import { reduceAll } from '../src/model/reduce'
import type { GhostGraph, LedgerLine } from '../types'
import { START, bashAnswer, exploreView, feedLines, paneProps, world } from './world'

const PANE = { plugin: 'side-omnigraph-viz', surface: 'terminal', component: 'Pane', requestId: 'omnigraph' } as const
const HOME_SKILLS = '/Users/me/.claude/skills'

/** The activity graph after these lines, from a fresh seed. */
function graphAfter(...lines: LedgerLine[]): GhostGraph {
  return reduceAll([graphLine(0, '/work'), ...lines]).ghost!
}

const ofType = (g: GhostGraph, type: string) => g.nodes.filter(n => n.type === type)

describe('skillOf', () => {
  test('the Skill tool names its skill; a leading slash goes, a plugin prefix stays', () => {
    expect(skillOf('Skill', { skill: 'humanizer' })).toEqual({ key: 'humanizer', label: 'humanizer' })
    expect(skillOf('Skill', { skill: '/pause' })).toEqual({ key: 'pause', label: 'pause' })
    expect(skillOf('Skill', { skill: 'vercel:deploy', args: 'prod' })).toEqual({ key: 'vercel:deploy', label: 'vercel:deploy' })
    expect(skillOf('Skill', {})).toBeNull()
  })

  test('a Read of SKILL.md names the skill by its folder; a guide is <skill>/<guide>', () => {
    expect(skillOf('Read', { file_path: `${HOME_SKILLS}/excalidraw/SKILL.md` })).toEqual({ key: 'excalidraw', label: 'excalidraw' })
    expect(skillOf('Read', { file_path: '/tmp/bundled-skills/2.1.353/abc/plugin-authoring/SKILL.md' })?.key).toBe('plugin-authoring')
    expect(skillOf('Read', { file_path: `${HOME_SKILLS}/data-pipeline-design/guides/airflow/GUIDE.md` })).toEqual({
      key: 'data-pipeline-design/airflow',
      label: 'data-pipeline-design/airflow',
    })
  })

  test('other files and other tools are not skills', () => {
    expect(skillOf('Read', { file_path: `${HOME_SKILLS}/humanizer/references/indonesian.md` })).toBeNull()
    expect(skillOf('Read', { file_path: '/work/README.md' })).toBeNull()
    expect(skillOf('Edit', { file_path: `${HOME_SKILLS}/humanizer/SKILL.md` })).toBeNull()
    expect(skillOf('Bash', { command: `cat ${HOME_SKILLS}/humanizer/SKILL.md` })).toBeNull()
  })

  test("the Skill tool's detail is its skill and arguments", () => {
    expect(detailOf({ skill: 'humanizer' })).toBe('humanizer')
    expect(detailOf({ skill: 'code-review', args: 'high  --fix' })).toBe('code-review high --fix')
  })
})

describe('skill nodes', () => {
  test('the Skill tool from Claude adds one Skill node and a "uses skill" link, and no Tool node', () => {
    const input = { skill: 'humanizer' }
    const g = graphAfter(callDiff(1, 'op1', 'Skill', undefined, null, skillOf('Skill', input)))
    expect(ofType(g, 'Skill').map(n => n.label)).toEqual(['humanizer'])
    expect(ofType(g, 'Tool')).toHaveLength(0)
    expect(g.edges).toEqual([{ id: 'uses skill:claude>humanizer', type: 'uses skill', from: `Claude:${CLAUDE_KEY}`, to: 'Skill:humanizer' }])
  })

  test('from an agent, the link is "agent uses skill"', () => {
    const g = graphAfter(
      spawnDiff(1, 'spawn-a1', 'a1', 'Explore: look around', undefined),
      callDiff(2, 'op1', 'Skill', 'a1', null, { key: 'vercel:deploy', label: 'vercel:deploy' }),
    )
    const edge = g.edges.find(e => e.type === 'agent uses skill')
    expect(edge).toEqual({ id: 'agent uses skill:a1>vercel:deploy', type: 'agent uses skill', from: 'Agent:a1', to: 'Skill:vercel:deploy' })
  })

  test('a Read of SKILL.md shows the skill instead of the file, and keeps the Read tool', () => {
    const input = { file_path: `${HOME_SKILLS}/excalidraw/SKILL.md` }
    const g = graphAfter(callDiff(1, 'op1', 'Read', 'a1', input.file_path, skillOf('Read', input)))
    expect(ofType(g, 'Skill').map(n => n.key)).toEqual(['excalidraw'])
    expect(ofType(g, 'File')).toHaveLength(0)
    expect(ofType(g, 'Tool').map(n => n.key)).toEqual(['Read'])
  })

  test('a Read of a guide adds a <skill>/<guide> node', () => {
    const input = { file_path: `${HOME_SKILLS}/statistical-test-selection/guides/ab-tests/GUIDE.md` }
    const g = graphAfter(callDiff(1, 'op1', 'Read', undefined, input.file_path, skillOf('Read', input)))
    expect(ofType(g, 'Skill').map(n => n.label)).toEqual(['statistical-test-selection/ab-tests'])
    expect(ofType(g, 'File')).toHaveLength(0)
  })

  test('an ordinary Read is unchanged: a File node and a touches link, no Skill', () => {
    const input = { file_path: '/work/README.md' }
    const g = graphAfter(callDiff(1, 'op1', 'Read', undefined, input.file_path, skillOf('Read', input)))
    expect(ofType(g, 'Skill')).toHaveLength(0)
    expect(ofType(g, 'File').map(n => n.label)).toEqual(['README.md'])
    expect(g.edges.map(e => e.type).sort()).toEqual(['touches', 'uses'])
  })

  test('using a skill again, by either route, adds no second node or link', () => {
    const read = { file_path: `${HOME_SKILLS}/humanizer/SKILL.md` }
    const g = graphAfter(
      callDiff(1, 'op1', 'Skill', undefined, null, skillOf('Skill', { skill: 'humanizer' })),
      callDiff(2, 'op2', 'Skill', undefined, null, skillOf('Skill', { skill: 'humanizer' })),
      callDiff(3, 'op3', 'Read', undefined, read.file_path, skillOf('Read', read)),
    )
    expect(ofType(g, 'Skill')).toHaveLength(1)
    expect(g.edges.filter(e => e.type === 'uses skill')).toHaveLength(1)
  })

  test('the Feed names the skill: load claude:skill humanizer', () => {
    const line = startLine(1, 'op1', 'Skill', 'claude', 'humanizer', '/work', undefined, { key: 'humanizer', label: 'humanizer' })
    expect(line.t === 'op.start' && line.op.intent.verb).toBe('load')
    expect(line.t === 'op.start' && line.op.intent.queryName).toBe('claude:skill humanizer')
    const plain = startLine(1, 'op2', 'Read', 'claude', '/work/a.md', '/work')
    expect(plain.t === 'op.start' && plain.op.intent.queryName).toBe('claude:Read')
  })

  test('Skill gets a colour of its own beside the other activity types', () => {
    const colors = assignColors(['Claude', 'Tool', 'File', 'Agent', 'Skill'])
    expect(new Set(colors.values()).size).toBe(5)
  })
})

describe('skills in the pane', () => {
  test('a Skill call shows in the Feed by name and as a Skill type in the Graph tab', async ($, on) => {
    world(on)
    on('tool.call', async () => bashAnswer('ok\n'))
    await $.session.start(START)
    await $.tool.call({ tool: 'Skill', skill: 'humanizer' } as never)
    await $.tool.call({ tool: 'Read', file_path: `${HOME_SKILLS}/excalidraw/SKILL.md` } as never)
    const ui = await $.ui.mount({ ...PANE, props: paneProps(100, 30) })
    const lines = await feedLines(ui)
    expect(lines).toHaveLength(2)
    expect(lines[0]?.label).toMatch(/load\s+claude:skill huma…\s+humanizer\s/)
    await ui.press({ key: 'tab-graph' })
    // Following the latest op, the browser shows Claude with both skills under one "uses skill" relation.
    const { text } = await exploreView(ui)
    expect(text).toMatch(/→ uses skill · Skill 2/)
    expect(text).toMatch(/excalidraw/)
    expect(text).toMatch(/humanizer/)
    await ui.unmount()
    // A narrow pane uses the compact line, which has room for the whole skill name.
    const narrow = await $.ui.mount({ ...PANE, props: paneProps(50, 30) })
    const compact = await feedLines(narrow)
    expect(compact.map(l => l.label).join('\n')).toMatch(/load claude:skill humanizer/)
    expect(compact.map(l => l.label).join('\n')).toMatch(/load claude:skill excalidraw/)
    await narrow.unmount()
  })
})
