// The Activity feed in plain words: what each tool call, prompt and agent did, said as a short sentence a person
// can follow, and runs of the same kind of step folded into one line. Kept apart from the engine so the tests can
// drive it.

import type { FeedItem } from '../types'

export type Actor = 'you' | 'claude' | 'agent'

// one sentence for a step: the text, a key that lets runs of the same step fold together (null: never folds), the
// thing it was done to (a file name, a search), and whether the step waits on you
export type Said = { text: string; group: string | null; item: string | null; isNeeds: boolean }

// one line of the feed as the pane draws it, after folding
export type StoryLine = {
  at: number
  who: string
  actor: Actor
  text: string
  isError: boolean
  isNeeds: boolean
  isStory: boolean
  count: number
  // set on a line kept from before this version, which draws the old way: the tool in bold, then its raw detail
  old: { tool: string; detail: string } | null
}

const str = (v: unknown) => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : null)

export const flat = (s: string) => s.replace(/\s+/g, ' ').trim()

export const cut = (s: string, n: number) => {
  const f = flat(s)
  return f.length <= n ? f : `${f.slice(0, Math.max(0, n - 1))}…`
}

const quote = (s: string, n = 120) => `“${cut(s, n)}”`

export const baseName = (path: string) => {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || path
}

const hostOf = (url: string) => {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#:]+)/i.exec(url.trim())
  return m?.[1] ? m[1].replace(/^www\./i, '') : cut(url, 40)
}

// a description written for people starts lower case in the feed, unless it opens with an acronym ("QA", "CSV")
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s)

// a skill or one of its guides, read as a file, reads as the skill
const skillOf = (path: string) => {
  const guide = /[\\/]skills[\\/]([^\\/]+)[\\/]guides[\\/]([^\\/]+)[\\/]GUIDE\.md$/i.exec(path)
  if (guide) return { text: `the guide ${quote(guide[2] ?? '')} of the skill ${quote(guide[1] ?? '')}`, item: quote(guide[2] ?? '', 24) }
  const skill = /[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i.exec(path)
  return skill ? { text: `the skill ${quote(skill[1] ?? '')}`, item: quote(skill[1] ?? '', 24) } : null
}

// the names of the services behind the MCP tools, where the server's own name says it badly
const SERVICE: Record<string, string> = {
  'claude-in-chrome': 'Chrome',
  'side-plan-progress': 'Plan',
  'plugin-authoring': 'Mods',
  'claude-artifacts': 'Artifacts',
}

// `mcp__claude_ai_Slack__slack_send_message` reads "Slack: send message"
export const mcpName = (tool: string) => {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool)
  if (!m?.[1] || !m[2]) return null
  const server = m[1].replace(/^claude_ai_/, '').replace(/^plugin_[^_]+_/, '')
  const service = SERVICE[server] ?? server.replace(/_/g, ' ')
  const lead = new RegExp(`^${server.replace(/[^a-z0-9]/gi, '.')}[_-]`, 'i')
  const action = m[2].replace(lead, '').replace(/[_-]+/g, ' ').trim() || m[2]
  return `${service}: ${action}`
}

// a tool named for a person: what Claude asks your OK for
export const toolPhrase = (tool: string) => {
  const mcp = mcpName(tool)
  if (mcp) return `use ${mcp}`
  const PHRASE: Record<string, string> = {
    Bash: 'run a command',
    Edit: 'change a file',
    Write: 'write a file',
    NotebookEdit: 'change a notebook',
    WebFetch: 'open a web page',
    WebSearch: 'search the web',
  }
  return PHRASE[tool] ?? `use ${tool}`
}

const said = (text: string, group: string | null = null, item: string | null = null, isNeeds = false): Said => ({ text, group, item, isNeeds })

// what a tool call did, in a few plain words; null for a call the feed tells another way (an agent's start)
export const sayWhat = (tool: string, input: Record<string, unknown>, isError: boolean): Said | null => {
  if (tool === 'Agent' || tool === 'Task') return null
  const failed = (s: Said): Said => (isError ? { ...s, text: `${s.text} (failed)`, group: null } : s)

  if (tool === 'Bash') {
    const what = str(input.description)
    const command = str(input.command) ?? ''
    return failed(what ? said(lowerFirst(cut(what, 300))) : said(`ran a command: ${cut(command, 160)}`))
  }
  if (tool === 'Read' || tool === 'Write' || tool === 'Edit' || tool === 'NotebookEdit') {
    const path = str(input.file_path) ?? str(input.notebook_path) ?? ''
    const name = path ? baseName(path) : 'a file'
    const VERB: Record<string, [string, string, string]> = {
      Read: ['read', 'read', 'read'],
      Write: ['wrote', 'write', 'write'],
      Edit: ['edited', 'edit', 'edit'],
      NotebookEdit: ['edited', 'edit', 'edit'],
    }
    const [done, verb, group] = VERB[tool] ?? ['used', 'use', 'file']
    const skill = tool === 'Read' && path ? skillOf(path) : null
    if (isError) return said(`could not ${verb} ${skill?.text ?? name}`)
    if (skill) return said(`read ${skill.text}`, 'skill', skill.item)
    return said(`${done} ${name}`, group, name)
  }
  if (tool === 'Grep') {
    const pattern = str(input.pattern) ?? ''
    return failed(said(`searched the code for ${quote(pattern)}`, 'grep', quote(pattern, 24)))
  }
  if (tool === 'Glob') {
    const pattern = str(input.pattern) ?? ''
    return failed(said(`looked for files matching ${quote(pattern)}`, 'glob', quote(pattern, 24)))
  }
  if (tool === 'WebSearch') {
    const query = str(input.query) ?? ''
    return failed(said(`searched the web for ${quote(query, 200)}`, 'web', quote(query, 24)))
  }
  if (tool === 'WebFetch') {
    const host = hostOf(str(input.url) ?? '')
    return failed(said(`opened a page on ${host}`, 'page', host))
  }
  if (tool === 'Skill') return failed(said(`used the skill ${quote(str(input.skill) ?? str(input.name) ?? '?')}`))
  if (tool === 'AskUserQuestion') {
    const questions = Array.isArray(input.questions) ? (input.questions as { question?: unknown }[]) : []
    const first = str(questions[0]?.question)
    return failed(said(first ? `asked you: ${quote(first, 300)}` : 'asked you a question', null, null, true))
  }
  if (tool === 'ExitPlanMode') return failed(said('showed you a plan to approve', null, null, true))
  if (tool === 'TodoWrite' || tool === 'TaskCreate' || tool === 'TaskUpdate') return failed(said('updated the to-do list', 'todo'))
  if (tool === 'TaskList' || tool === 'TaskGet') return failed(said('checked the to-do list', 'todo-read'))
  if (tool === 'ToolSearch') return failed(said('loaded more tools', 'tools'))
  if (tool === 'SendMessage') {
    const to = str(input.to) ?? 'another agent'
    return failed(said(`sent a message to ${cut(to, 30)}`))
  }
  const mcp = mcpName(tool)
  if (mcp) return failed(said(mcp, `mcp:${mcp}`))
  return failed(said(`used ${tool}`, `tool:${tool}`))
}

// what a folded run of one kind of step says: "read 4 files", then the first few names
const MANY: Record<string, string> = {
  read: 'read {n} files',
  edit: 'edited {n} files',
  write: 'wrote {n} files',
  skill: 'read {n} skills and guides',
  grep: 'searched the code for {n} things',
  glob: 'looked for files {n} times',
  web: 'searched the web for {n} things',
  page: 'opened {n} pages',
}

export const fold = (first: string, group: string, items: string[], count: number) => {
  const unique = [...new Set(items)]
  const many = MANY[group]
  if (!many || unique.length <= 1) return `${first} (${count} times)`
  const shown = unique.slice(0, 3).join(', ')
  const rest = unique.length > 3 ? ` +${unique.length - 3}` : ''
  return `${many.replace('{n}', String(unique.length))}: ${shown}${rest}`
}

// a line kept from before the plain-words feed has no actor: "claude" was the main loop, any other name an agent
const actorOf = (it: FeedItem): Actor => it.actor ?? (it.who === 'claude' ? 'claude' : 'agent')

// the feed as it is drawn: consecutive steps of one actor and one kind, each within `gapMs` of the last, fold into
// one line that carries the newest time
export const story = (items: FeedItem[], gapMs = 120_000): StoryLine[] => {
  const out: StoryLine[] = []
  let run: { line: StoryLine; group: string; items: string[]; first: string; lastAt: number } | null = null
  for (const it of items) {
    const actor = actorOf(it)
    if (it.text === undefined) {
      run = null
      out.push({ at: it.at, who: it.who, actor, text: '', isError: it.isError, isNeeds: false, isStory: false, count: 1, old: { tool: it.tool, detail: it.detail } })
      continue
    }
    const group = it.isError ? null : (it.group ?? null)
    if (run && group && run.group === group && run.line.who === it.who && it.at - run.lastAt <= gapMs) {
      run.items.push(it.item ?? '')
      run.lastAt = it.at
      run.line.at = it.at
      run.line.count += 1
      run.line.text = fold(run.first, group, run.items.filter(Boolean), run.line.count)
      continue
    }
    const line: StoryLine = {
      at: it.at,
      who: it.who,
      actor,
      text: it.text,
      isError: it.isError,
      isNeeds: it.tone === 'needs',
      isStory: it.tone === 'story',
      count: 1,
      old: null,
    }
    out.push(line)
    run = group ? { line, group, items: [it.item ?? ''], first: it.text, lastAt: it.at } : null
  }
  return out
}

// how long ago, the way a person says it
export const when = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 5) return 'now'
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`
}

// how long a turn took: "40s", "3m 10s", "1h 5m"
export const took = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

// the width of the who column: the longest name shown, between 3 and 16
export const whoWidth = (lines: StoryLine[]) => Math.min(16, Math.max(3, ...lines.map(l => l.who.length)))

// the story lines beyond tool calls
export const asked = (text: string) => {
  const t = text.trim()
  if (!t || t.startsWith('<')) return null
  return `asked: ${quote(t, 400)}`
}

export const mainDone = (reason: string, ms: number | null) => {
  const span = ms === null ? '' : took(ms)
  if (reason === 'answer') return span ? `finished answering (took ${span})` : 'finished answering'
  if (reason === 'aborted') return span ? `was stopped after ${span}` : 'was stopped'
  return span ? `hit an error after ${span}` : 'hit an error'
}

export const agentStarted = (type: string, description: string) =>
  description && description !== type ? `started ${type}: ${quote(description, 200)}` : `started ${type}`

export const agentDone = (reason: string, description: string, ms: number | null) => {
  const span = ms === null ? '' : ` (took ${took(ms)})`
  const what = description ? `: ${quote(description, 200)}` : ''
  if (reason === 'answer') return `finished${what}${span}`
  if (reason === 'aborted') return `was stopped${what}`
  return `failed${what}`
}

export const waitingFor = (tool: string) => `is waiting for your OK to ${toolPhrase(tool)}`
