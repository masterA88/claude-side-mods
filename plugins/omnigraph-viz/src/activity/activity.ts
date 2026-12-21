// Fork: the session's own activity as a graph, so the browser has something to follow without the omnigraph CLI.
// Claude is one node; each agent, each tool, each skill and each file touched is another; links say who spawned,
// used or touched what. Every builder here returns ledger lines, so live activity takes the same path as omnigraph operations.
import type { EntityChange, GhostGraph, LedgerLine, OpEvent, Target, Verb } from '../../types'

export const ACTIVITY_TARGET: Target = { graph: 'this session' }
export const CLAUDE_KEY = 'claude'

const EDGE_ENDS: Record<string, [string, string]> = {
  spawned: ['Claude', 'Agent'],
  'spawned sub': ['Agent', 'Agent'],
  uses: ['Claude', 'Tool'],
  'agent uses': ['Agent', 'Tool'],
  touches: ['Claude', 'File'],
  'agent touches': ['Agent', 'File'],
  'uses skill': ['Claude', 'Skill'],
  'agent uses skill': ['Agent', 'Skill'],
}

const FILE_KEYS = ['file_path', 'notebook_path', 'path'] as const
const DETAIL_KEYS = ['command', 'file_path', 'pattern', 'url', 'query', 'description', 'prompt', 'path'] as const

export function seedGraph(): GhostGraph {
  return {
    nodes: [{ id: `Claude:${CLAUDE_KEY}`, type: 'Claude', key: CLAUDE_KEY, label: 'Claude' }],
    edges: [],
    truncated: false,
    edgeEnds: EDGE_ENDS,
  }
}

export function graphLine(at: number, cwd: string): LedgerLine {
  return { v: 1, t: 'graph', at, target: ACTIVITY_TARGET, cwd, graph: seedGraph() }
}

const short = (text: string, width: number) => (text.length <= width ? text : `${text.slice(0, width - 1)}…`)

const tidy = (text: string) => text.replace(/^\/Users\/[^/]+/, '~').replace(/\s+/g, ' ').trim()

export function detailOf(input: Record<string, unknown>): string {
  for (const key of DETAIL_KEYS) {
    const v = input[key]
    if (typeof v === 'string' && v.length > 0) return tidy(v)
  }
  // The Skill tool: its skill, then any arguments.
  if (typeof input.skill === 'string' && input.skill.length > 0) {
    return tidy(typeof input.args === 'string' && input.args.length > 0 ? `${input.skill} ${input.args}` : input.skill)
  }
  return ''
}

/** A skill a call loads: one node per skill (or per guide of a skill), keyed and labelled by its name. */
export interface SkillUse {
  key: string
  label: string
}

/**
 * The skill a call loads: the Skill tool's `skill` (plugin skills keep their `plugin:` prefix), or a Read of a
 * skill's `SKILL.md` (named by its folder) or of one of its guides, `<skill>/guides/<guide>/GUIDE.md`, which is
 * keyed and labelled `<skill>/<guide>`. Agents without the Skill tool load a skill this second way.
 */
export function skillOf(tool: string, input: Record<string, unknown>): SkillUse | null {
  if (tool === 'Skill') {
    const name = typeof input.skill === 'string' ? input.skill.trim().replace(/^\//, '') : ''
    return name ? { key: name, label: name } : null
  }
  if (tool !== 'Read' || typeof input.file_path !== 'string') return null
  const path = input.file_path
  const guide = path.match(/\/([^/]+)\/guides\/([^/]+)\/GUIDE\.md$/)
  if (guide) {
    const name = `${guide[1]}/${guide[2]}`
    return { key: name, label: name }
  }
  const skill = path.match(/\/([^/]+)\/SKILL\.md$/)
  return skill ? { key: skill[1]!, label: skill[1]! } : null
}

export function fileOf(tool: string, input: Record<string, unknown>): string | null {
  if (tool === 'Bash' || tool === 'Agent') return null
  for (const key of FILE_KEYS) {
    const v = input[key]
    if (typeof v === 'string' && v.startsWith('/')) return v
  }
  return null
}

export function verbOf(tool: string): Verb {
  if (tool === 'Skill') return 'load'
  if (/^(Read|Grep|Glob|WebFetch|WebSearch|ToolSearch)$/.test(tool)) return 'query'
  if (/^(Edit|Write|NotebookEdit)$/.test(tool)) return 'mutate'
  if (tool === 'Agent') return 'branch'
  return 'other'
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1) || path

/**
 * The start of one tool call, as the Feed lists it: `query  Explore:Read   ~/…/README.md`. A call that loads a
 * skill is named by the skill, `load  claude:skill humanizer`, with room for the name in a narrow pane.
 */
export function startLine(
  at: number,
  id: string,
  tool: string,
  who: string,
  detail: string,
  cwd: string,
  agentId?: string,
  skill?: SkillUse | null,
): LedgerLine {
  const op: OpEvent = {
    id,
    startedAt: at,
    intent: {
      verb: skill ? 'load' : verbOf(tool),
      sub: tool,
      queryName: skill ? short(`${who}:skill ${skill.label}`, 40) : short(`${who}:${tool.replace(/^mcp__[^_]+__/, '')}`, 18),
      isInline: false,
      target: ACTIVITY_TARGET,
      isJson: false,
      argv: [tool, detail],
      cwd,
    },
    status: 'running',
    ...(agentId ? { agentId } : {}),
  }
  return { v: 1, t: 'op.start', at, op }
}

export function endLine(at: number, id: string, startedAt: number, isError: boolean, detail: string): LedgerLine {
  return {
    v: 1,
    t: 'op.end',
    at,
    id,
    status: isError ? 'error' : 'ok',
    durationMs: Math.max(0, at - startedAt),
    outcome: isError ? { kind: 'error', message: short(detail || 'failed', 80) } : { kind: 'other', firstLine: short(detail, 80) },
    output: '',
  }
}

/**
 * The nodes and links one finished tool call adds: its tool, the file it touched, and the skill it loaded. The
 * skill takes the place of the generic `Skill` tool node, and of the File node for a read `SKILL.md` or `GUIDE.md`.
 */
export function callDiff(
  at: number,
  opId: string,
  tool: string,
  agentId: string | undefined,
  file: string | null,
  skill: SkillUse | null = null,
): LedgerLine {
  const actor = agentId ?? CLAUDE_KEY
  const isAgent = agentId !== undefined
  const toolKey = tool.replace(/^mcp__[^_]+__/, '')
  const changes: EntityChange[] = []
  if (!(skill && tool === 'Skill')) {
    const uses = isAgent ? 'agent uses' : 'uses'
    changes.push({ kind: 'node', type: 'Tool', id: toolKey, op: 'insert', label: toolKey })
    changes.push({ kind: 'edge', type: uses, id: `${uses}:${actor}>${toolKey}`, op: 'insert', from: actor, to: toolKey })
  }
  if (skill) {
    const usesSkill = isAgent ? 'agent uses skill' : 'uses skill'
    changes.push({ kind: 'node', type: 'Skill', id: skill.key, op: 'insert', label: skill.label })
    changes.push({ kind: 'edge', type: usesSkill, id: `${usesSkill}:${actor}>${skill.key}`, op: 'insert', from: actor, to: skill.key })
  } else if (file) {
    const touches = isAgent ? 'agent touches' : 'touches'
    changes.push({ kind: 'node', type: 'File', id: file, op: 'insert', label: baseName(file) })
    changes.push({ kind: 'edge', type: touches, id: `${touches}:${actor}>${file}`, op: 'insert', from: actor, to: file })
  }
  return { v: 1, t: 'diff', at, opId, commitId: opId, changes, more: 0 }
}

/** A new agent, linked from Claude or from the agent that spawned it. */
export function spawnDiff(at: number, opId: string, agentId: string, label: string, parentId: string | undefined): LedgerLine {
  const edge = parentId ? 'spawned sub' : 'spawned'
  const from = parentId ?? CLAUDE_KEY
  return {
    v: 1,
    t: 'diff',
    at,
    opId,
    commitId: opId,
    changes: [
      { kind: 'node', type: 'Agent', id: agentId, op: 'insert', label: short(label, 28) },
      { kind: 'edge', type: edge, id: `${edge}:${from}>${agentId}`, op: 'insert', from, to: agentId },
    ],
    more: 0,
  }
}
