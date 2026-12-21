export type RowState = 'running' | 'done' | 'needs' | 'failed'

export type Row = {
  id: string
  kind: 'main' | 'agent'
  title: string
  state: RowState
  startedAt: number
  endedAt: number | null
  tool: string
  model: string | null
  parentId: string | null
}

// one step in the Activity feed. Since 0.5.0 a step also carries its plain-words sentence (`text`), a key that folds
// runs of the same step (`group`) with the thing it was done to (`item`), who did it (`actor`), and its tone: one
// that waits on you, or a turn's or an agent's start and end. A step stored without `text` draws the old way.
export type FeedItem = {
  at: number
  who: string
  tool: string
  detail: string
  isError: boolean
  text?: string
  group?: string | null
  item?: string | null
  actor?: 'you' | 'claude' | 'agent'
  tone?: 'needs' | 'story' | null
}

export type Disk = { label: string; freeGb: number; usedPct: number; totalGb?: number }

// what /usage shows, kept live from session.measure: the plan's rate-limit windows, the context fill and the cost
export type Limit = { kind: string; percentUsed: number; resetsAt: string | null }
export type Usage = { limits: Limit[]; contextPct: number | null; contextTokens: number | null; window: number; costUsd: number | null }

// one line of an agent's own story for the bottom panel: a tool it ran, what it said, what you sent it, how it ended
export type TrailLine = { at: number; kind: 'tool' | 'say' | 'you' | 'error' | 'end'; text: string }

// The Sessions tab. Token counts of a transcript's responses, in the API's four kinds.
export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }

// how far one transcript file has been counted: bytes read up to a line start, the counts so far, the last few
// response ids (a response is written as several lines), the model and title last seen, and the last response's time
export type FileCursor = {
  offset: number
  size: number
  recent: string[]
  tokens: Tokens
  model: string | null
  title: string | null
  lastAt: number | null
  skip: boolean
}

// this session's count of its own transcript and its agents' transcripts; a reload goes on from it
export type Count = { sessionId: string; main: string; files: Record<string, FileCursor>; listedAt: number; isCaughtUp: boolean }

export type SessionContext = { tokens: number | null; window: number | null; pct: number | null }

// what each session writes to ~/.claude/side-mods/sessions/<id>.json for the other sessions' Sessions tab
export type Beacon = {
  v: 1
  id: string
  name: string | null
  title: string | null
  cwd: string
  model: string | null
  isInteractive: boolean
  status: string
  startedAt: number | null
  updatedAt: number
  endedAt: number | null
  context: SessionContext | null
  costUsd: number | null
  limits: Limit[]
  limitsAt: number | null
  tokens: Tokens
  agentTokens: Tokens
  isCounted: boolean
  lastAt: number | null
}

// the fields of Claude Code's own list of running sessions (~/.claude/sessions/<pid>.json) that the tab uses
export type RegistryEntry = { pid: number; sessionId: string; name: string | null; cwd: string; status: string; startedAt: number | null; updatedAt: number | null; kind: string | null }

// a status line's reading of a session's context, where one writes ~/.claude/.ctx/<id>.json
export type CtxReading = { pct: number; tokens: number | null; window: number | null; at: number | null }

// one session as the tab draws it
export type SessionRow = {
  id: string
  name: string
  title: string | null
  cwd: string
  model: string | null
  status: string
  isLive: boolean
  isSelf: boolean
  startedAt: number | null
  lastActive: number | null
  endedAt: number | null
  context: SessionContext | null
  tokens: Tokens | null
  agentTokens: Tokens | null
  isCounted: boolean
  costUsd: number | null
}

export type SessionsView = { live: SessionRow[]; ended: SessionRow[]; limits: Limit[]; limitsAt: number | null; readAt: number }

// RAM for the Sessions tab: one app's processes added up (its footprint, or resident size where top is missing),
// how many processes that took, and how many of them are Claude Code sessions
export type AppMem = { name: string; bytes: number; procs: number; sessions: number }

// one reading of the machine's RAM: total and in use where known, the biggest apps, and how the apps were measured
// pressure is macOS's level (1 normal, 2 warning, 4 critical) and swap the bytes swapped out, each null where unknown
export type RamReading = {
  total: number | null
  used: number | null
  pressure: number | null
  swap: number | null
  apps: AppMem[]
  at: number
  metric: 'footprint' | 'resident'
}

declare module 'claude-code' {
  interface PluginState {
    'mission-control': {
      rows: Row[]
      feed: FeedItem[]
      isOn: boolean
      tick: number
      disk: Disk | null
      usage: Usage | null
      // the agent whose panel is open at the bottom, and every agent's trail keyed by its id
      selected: string | null
      trails: Record<string, TrailLine[]>
      // the Sessions tab's rows, and this session's own token count
      sessions: SessionsView | null
      count: Count | null
      // the last RAM reading the Sessions tab drew
      ram: RamReading | null
    }
  }
}
