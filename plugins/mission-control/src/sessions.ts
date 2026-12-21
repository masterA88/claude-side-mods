// The Sessions tab's own logic, kept apart from the engine so the tests can drive it: counting the tokens in a
// transcript, reading the files the sessions leave, and merging them into one row per session.

import type { Beacon, CtxReading, FileCursor, Limit, RegistryEntry, SessionContext, SessionRow, SessionsView, Tokens } from '../types'

export const DAY = 86_400_000

// Claude Code's own list of running sessions: <pid>.json, and never the <pid>.<hash>.key files that sit beside them
export const REGISTRY_NAME = /^\d+\.json$/
// a status file this mod writes for one session, named by the session's id (a plain name, never a path)
export const BEACON_NAME = /^[\w-]{1,64}\.json$/

export const ZERO: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

export const FRESH: FileCursor = { offset: 0, size: 0, recent: [], tokens: ZERO, model: null, title: null, lastAt: null, skip: false }

export const plus = (a: Tokens, b: Tokens): Tokens => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
})

export const total = (t: Tokens) => t.input + t.output + t.cacheRead + t.cacheWrite

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const strOrNull = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null)

// the bytes a text takes in UTF-8, so the next read starts where the last whole line ended
export const utf8Len = (s: string) => {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && s.charCodeAt(i + 1) >= 0xdc00 && s.charCodeAt(i + 1) <= 0xdfff) {
      n += 4
      i++
    } else n += 3
  }
  return n
}

// Counts the whole lines of one read of a transcript. A response is written as one line per content block, every
// line with the same message id and the same usage, so each id counts once. Returns the cursor moved past those
// lines (the offset is the caller's to add) and how many bytes they took; 0 when the read holds no whole line.
export const countLines = (text: string, cur: FileCursor): { cur: FileCursor; used: number } => {
  const cut = text.lastIndexOf('\n')
  if (cut < 0) return { cur, used: 0 }
  const whole = text.slice(0, cut + 1)
  const tokens = { ...cur.tokens }
  const recent = [...cur.recent]
  let { model, title, lastAt } = cur
  let start = 0
  while (start < whole.length) {
    const end = whole.indexOf('\n', start)
    const line = whole.slice(start, end)
    start = end + 1
    // quotes inside a JSON string are escaped, so these words in quotes only match the record's own fields
    if (line.includes('"ai-title"')) {
      try {
        const d = JSON.parse(line) as { type?: unknown; aiTitle?: unknown }
        if (d.type === 'ai-title' && typeof d.aiTitle === 'string') title = d.aiTitle
      } catch {
        // a torn line: leave it
      }
      continue
    }
    if (!line.includes('"usage"') || !line.includes('"assistant"')) continue
    let d: { type?: unknown; timestamp?: unknown; message?: { id?: unknown; model?: unknown; usage?: Record<string, unknown> } }
    try {
      d = JSON.parse(line)
    } catch {
      continue
    }
    const m = d.message
    if (d.type !== 'assistant' || !m || typeof m.id !== 'string' || !m.usage) continue
    if (recent.includes(m.id)) continue
    recent.push(m.id)
    if (recent.length > 8) recent.shift()
    tokens.input += num(m.usage.input_tokens)
    tokens.output += num(m.usage.output_tokens)
    tokens.cacheRead += num(m.usage.cache_read_input_tokens)
    tokens.cacheWrite += num(m.usage.cache_creation_input_tokens)
    if (typeof m.model === 'string' && !m.model.startsWith('<')) model = m.model
    const at = typeof d.timestamp === 'string' ? Date.parse(d.timestamp) : Number.NaN
    if (!Number.isNaN(at)) lastAt = at
  }

  return { cur: { ...cur, tokens, recent, model, title, lastAt }, used: utf8Len(whole) }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_CODE = new Int16Array(128).fill(-1)
for (let i = 0; i < B64.length; i++) B64_CODE[B64.charCodeAt(i)] = i

// how many bytes a base64 text holds
export const b64Bytes = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0)

// where the first newline byte is in a base64 read, or -1: how a line longer than one read is stepped over
export const newlineAt = (b64: string) => {
  // the 6-bit value of the character at i, or -1 past the end or at padding
  const at6 = (i: number) => (i < b64.length ? (B64_CODE[b64.charCodeAt(i) & 127] ?? -1) : -1)
  for (let i = 0, byte = 0; i + 1 < b64.length; i += 4, byte += 3) {
    const a = at6(i)
    const b = at6(i + 1)
    const c = at6(i + 2)
    const d = at6(i + 3)
    if (a < 0 || b < 0) return -1
    if (((a << 2) | (b >> 4)) === 10) return byte
    if (c < 0) return -1
    if ((((b & 15) << 4) | (c >> 2)) === 10) return byte + 1
    if (d < 0) return -1
    if ((((c & 3) << 6) | d) === 10) return byte + 2
  }
  return -1
}

// one entry of Claude Code's session list, the fields this tab uses and nothing else
export const parseRegistry = (text: string): RegistryEntry | null => {
  try {
    const d = JSON.parse(text) as Record<string, unknown>
    if (typeof d.pid !== 'number' || typeof d.sessionId !== 'string') return null
    return {
      pid: d.pid,
      sessionId: d.sessionId,
      name: strOrNull(d.name),
      cwd: typeof d.cwd === 'string' ? d.cwd : '',
      status: typeof d.status === 'string' ? d.status : 'idle',
      startedAt: numOrNull(d.startedAt),
      updatedAt: numOrNull(d.updatedAt),
      kind: strOrNull(d.kind),
    }
  } catch {
    return null
  }
}

const tokensOf = (v: unknown): Tokens => {
  const t = (v ?? {}) as Record<string, unknown>
  return { input: num(t.input), output: num(t.output), cacheRead: num(t.cacheRead), cacheWrite: num(t.cacheWrite) }
}

const contextOf = (v: unknown): SessionContext | null => {
  if (!v || typeof v !== 'object') return null
  const c = v as Record<string, unknown>
  return { tokens: numOrNull(c.tokens), window: numOrNull(c.window), pct: numOrNull(c.pct) }
}

const limitsOf = (v: unknown): Limit[] =>
  Array.isArray(v)
    ? v
        .filter((l): l is Record<string, unknown> => !!l && typeof l === 'object' && typeof (l as Limit).kind === 'string' && typeof (l as Limit).percentUsed === 'number')
        .map(l => ({ kind: l.kind as string, percentUsed: l.percentUsed as number, resetsAt: typeof l.resetsAt === 'string' ? l.resetsAt : null }))
    : []

// a status file another session wrote; anything that does not read as one is left out
export const parseBeacon = (text: string): Beacon | null => {
  try {
    const d = JSON.parse(text) as Record<string, unknown>
    if (d.v !== 1 || typeof d.id !== 'string' || typeof d.updatedAt !== 'number') return null
    return {
      v: 1,
      id: d.id,
      name: strOrNull(d.name),
      title: strOrNull(d.title),
      cwd: typeof d.cwd === 'string' ? d.cwd : '',
      model: strOrNull(d.model),
      isInteractive: d.isInteractive !== false,
      status: typeof d.status === 'string' ? d.status : 'idle',
      startedAt: numOrNull(d.startedAt),
      updatedAt: d.updatedAt,
      endedAt: numOrNull(d.endedAt),
      context: contextOf(d.context),
      costUsd: numOrNull(d.costUsd),
      limits: limitsOf(d.limits),
      limitsAt: numOrNull(d.limitsAt),
      tokens: tokensOf(d.tokens),
      agentTokens: tokensOf(d.agentTokens),
      isCounted: d.isCounted === true,
      lastAt: numOrNull(d.lastAt),
    }
  } catch {
    return null
  }
}

// a status line that writes <config>/.ctx/<session id>.json as {pct, tokens, size, at} (seconds) can stand in for a
// session that writes no status file of its own yet
export const parseCtx = (text: string): CtxReading | null => {
  try {
    const d = JSON.parse(text) as Record<string, unknown>
    if (typeof d.pct !== 'number') return null
    const at = numOrNull(d.at)
    return { pct: d.pct, tokens: numOrNull(d.tokens), window: numOrNull(d.size), at: at === null ? null : at < 1e12 ? at * 1000 : at }
  } catch {
    return null
  }
}

// `ps -o pid=,comm= -p <pids>` lines: the pids that still run Claude Code (a reused pid runs something else)
export const parsePs = (stdout: string) => {
  const alive = new Set<number>()
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(.+)$/.exec(line)
    if (m && /claude|node/i.test(m[2] ?? '')) alive.add(Number(m[1]))
  }
  return alive
}

export type SelfReading = {
  id: string
  name: string | null
  cwd: string
  status: string
  context: SessionContext | null
  limits: Limit[]
  limitsAt: number | null
  costUsd: number | null
  count: { tokens: Tokens; agentTokens: Tokens; isCounted: boolean; model: string | null; title: string | null; lastAt: number | null } | null
}

export type ViewInput = {
  registry: RegistryEntry[]
  alive: Set<number> | null
  beacons: Beacon[]
  ctx: Record<string, CtxReading>
  self: SelfReading
  now: number
}

const ORDER: Record<string, number> = { busy: 0, waiting: 1, shell: 2, idle: 3 }

const base = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path

// one row: Claude Code's list says who runs and how it is named, the session's own status file gives the counts,
// and this session's own figures stand in for its file
function rowOf(id: string, r: RegistryEntry | null, b: Beacon | null, v: ViewInput, isEnded: boolean): SessionRow {
  const isSelf = id === v.self.id
  const own = isSelf ? v.self.count : null
  const ctx = v.ctx[id]
  let context: SessionContext | null = null
  if (!isEnded) {
    if (isSelf && v.self.context) context = v.self.context
    else if (b?.context && (!ctx || (ctx.at ?? 0) <= b.updatedAt)) context = b.context
    else if (ctx) context = { tokens: ctx.tokens, window: ctx.window, pct: ctx.pct }
    else if (b?.context) context = b.context
  }
  const tokens = own ? plus(own.tokens, own.agentTokens) : b ? plus(b.tokens, b.agentTokens) : null
  const cwd = r?.cwd || b?.cwd || (isSelf ? v.self.cwd : '')
  // Claude Code's list knows busy, idle and shell; a session's own file also knows when it waits on the person
  const isFresh = !!b && v.now - b.updatedAt < 90_000
  const status = isEnded
    ? 'ended'
    : isSelf
      ? v.self.status === 'waiting' ? 'waiting' : (r?.status ?? v.self.status)
      : isFresh && b?.status === 'waiting' ? 'waiting' : (r?.status ?? b?.status ?? 'idle')
  const lastActive = Math.max(own?.lastAt ?? 0, b?.lastAt ?? 0, isEnded ? 0 : (r?.updatedAt ?? 0)) || null

  return {
    id,
    name: r?.name ?? b?.name ?? (isSelf ? v.self.name : null) ?? (base(cwd) || id.slice(0, 8)),
    title: own?.title ?? b?.title ?? null,
    cwd,
    model: own?.model ?? b?.model ?? null,
    status,
    isLive: !isEnded,
    isSelf,
    startedAt: b?.startedAt ?? r?.startedAt ?? null,
    lastActive,
    endedAt: isEnded ? (b?.endedAt ?? b?.updatedAt ?? null) : null,
    context,
    tokens,
    agentTokens: own ? own.agentTokens : (b?.agentTokens ?? null),
    isCounted: own ? own.isCounted : (b?.isCounted ?? false),
    costUsd: isSelf && v.self.costUsd !== null ? v.self.costUsd : (b?.costUsd ?? null),
  }
}

// Every session on this machine: the live ones from Claude Code's list (whose process still runs) and from fresh
// status files, then the ones that ended in the last seven days. The limits are the freshest reading any session has.
export function buildView(v: ViewInput): SessionsView {
  const byId = new Map(v.beacons.map(b => [b.id, b]))
  const seen = new Set<string>()
  const live: SessionRow[] = []
  for (const r of v.registry) {
    if (seen.has(r.sessionId) || (v.alive && !v.alive.has(r.pid))) continue
    seen.add(r.sessionId)
    live.push(rowOf(r.sessionId, r, byId.get(r.sessionId) ?? null, v, false))
  }
  for (const b of v.beacons) {
    if (seen.has(b.id) || b.endedAt !== null || v.now - b.updatedAt > 90_000) continue
    seen.add(b.id)
    live.push(rowOf(b.id, null, b, v, false))
  }
  if (!seen.has(v.self.id)) {
    seen.add(v.self.id)
    live.push(rowOf(v.self.id, null, byId.get(v.self.id) ?? null, v, false))
  }
  const ended = v.beacons
    .filter(b => !seen.has(b.id) && v.now - (b.endedAt ?? b.updatedAt) < 7 * DAY)
    .map(b => rowOf(b.id, null, b, v, true))
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
  live.sort((a, b) => (ORDER[a.status] ?? 4) - (ORDER[b.status] ?? 4) || (b.lastActive ?? 0) - (a.lastActive ?? 0))

  // the limits are the account's, so each one comes from the freshest reading that has it
  const readings = [{ limits: v.self.limits, at: v.self.limitsAt }, ...v.beacons.map(b => ({ limits: b.limits, at: b.limitsAt }))].filter(x => x.limits.length > 0)
  readings.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  const limits: Limit[] = []
  for (const r of readings) for (const l of r.limits) if (!limits.some(x => x.kind === l.kind)) limits.push(l)

  return { live, ended, limits, limitsAt: readings[0]?.at ?? null, readAt: v.now }
}

// 14.2M, 238k, 950
export const tok = (n: number) => {
  const one = (x: number) => x.toFixed(1).replace(/\.0$/, '')
  if (n >= 1e9) return `${one(n / 1e9)}B`
  if (n >= 1e6) return `${one(n / 1e6)}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`
  return String(Math.round(n))
}

// 45s, 12m, 3h 5m, 4d
export const ago = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d`
}

// the fill at which a session is due for a rollover: 40 % on a window of 500k tokens or more, else 70 %
export const warnAt = (window: number | null) => ((window ?? 0) >= 500_000 ? 40 : 70)

// the weekly limit first, then the 5-hour one, then any other
export const limitOrder = (limits: Limit[]) => {
  const rank = (k: string) => (k === 'seven_day' ? 0 : k === 'five_hour' ? 1 : 2)
  return [...limits].sort((a, b) => rank(a.kind) - rank(b.kind))
}
