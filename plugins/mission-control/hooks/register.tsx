import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Beacon, Count, CtxReading, Disk, FeedItem, FileCursor, Limit, RamReading, RegistryEntry, Row, RowState, SessionRow, SessionsView, TrailLine, Usage } from '../types'
import { agentDone, agentStarted, asked, mainDone, sayWhat, story, waitingFor, when, whoWidth } from '../src/activity'
import type { Actor, StoryLine } from '../src/activity'
import { groupApps, parseMeminfo, parsePsTree, parseRam, parseSwap, parseTopMem, parseVmStat, pressureName, shownName, size } from '../src/machine'
import type { Proc } from '../src/machine'
import {
  BEACON_NAME,
  DAY,
  FRESH,
  REGISTRY_NAME,
  ZERO,
  ago,
  b64Bytes,
  buildView,
  countLines,
  limitOrder,
  newlineAt,
  parseBeacon,
  parseCtx,
  parsePs,
  parseRegistry,
  plus,
  tok,
  total,
  warnAt,
} from '../src/sessions'

const PANE = 'mission-control'
const SESSIONS = 'mc-sessions'
const MAIN = 'main'

const rows = atom({ plugin: 'mission-control', key: 'rows' } as const, [] as Row[])
const feed = atom({ plugin: 'mission-control', key: 'feed' } as const, [] as FeedItem[])
const isOn = atom({ plugin: 'mission-control', key: 'isOn' } as const, false)
const tick = atom({ plugin: 'mission-control', key: 'tick' } as const, 0)
const disk = atom({ plugin: 'mission-control', key: 'disk' } as const, null as Disk | null)
const usage = atom({ plugin: 'mission-control', key: 'usage' } as const, null as Usage | null)
const selected = atom({ plugin: 'mission-control', key: 'selected' } as const, null as string | null)
const trails = atom({ plugin: 'mission-control', key: 'trails' } as const, {} as Record<string, TrailLine[]>)
const sessionsView = atom({ plugin: 'mission-control', key: 'sessions' } as const, null as SessionsView | null)
const ownCount = atom({ plugin: 'mission-control', key: 'count' } as const, null as Count | null)
const ramView = atom({ plugin: 'mission-control', key: 'ram' } as const, null as RamReading | null)

// the plan bars belong to the plan-progress mod (its plan_progress tool writes them); this pane only reads them
type PlanStep = { title: string; status: string }
type Plan = { id: string; title: string; state: string; stages: { name: string; steps: PlanStep[] }[]; note: string | null }
const PLANS = { plugin: 'side-plan-progress', key: 'plans' } as const
const AUTO_AGENTS = 'agents:auto' // plan-progress's own bar for spawned agents, which the board already shows

async function readPlans($: EngineInterface): Promise<Plan[]> {
  try {
    const got = (await $.state.get(PLANS as never)) as { value?: Plan[] }
    return (got.value ?? []).filter(p => p.id !== AUTO_AGENTS)
  } catch {
    return []
  }
}

const COLOR = {
  running: '#d97757',
  done: '#6cbf84',
  needs: '#e0604f',
  failed: '#e0604f',
  warn: '#e5a54b',
  dim: '#7a7a7a',
  you: '#6fa8dc',
} as const

const LABEL: Record<RowState, string> = {
  running: '✱ running',
  done: '✓ done',
  needs: '! needs you',
  failed: '! failed',
}

export const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(s / 60)
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`
}

export const fit = (text: string, width: number) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= width) return flat.padEnd(width)
  return `${flat.slice(0, Math.max(0, width - 1))}…`
}

// the bar from the screenshot: a dotted track with a dithered block. Running, the block slides back and forth;
// done, the track is solid; needs you, a short block stays at the start. Returns [lead, block, trail] so the block
// alone takes the state's colour.
export const bar = (state: RowState, width: number, frame: number): [string, string, string] => {
  const w = Math.max(6, width)
  if (state === 'done') return ['', '█'.repeat(w), '']
  if (state === 'needs' || state === 'failed') {
    const b = Math.max(2, Math.round(w * 0.2))
    return ['', `${'▓'.repeat(b - 1)}░`, '·'.repeat(w - b)]
  }
  const b = Math.max(3, Math.round(w * 0.45))
  const span = w - b
  const step = span === 0 ? 0 : frame % (span * 2)
  const at = step > span ? span * 2 - step : step
  const block = `░▒${'▓'.repeat(Math.max(1, b - 4))}▒░`.slice(0, b)
  return ['·'.repeat(at), block, '·'.repeat(span - at)]
}

export const meter = (pct: number, width: number): [string, string] => {
  const full = Math.round((Math.min(100, Math.max(0, pct)) / 100) * width)
  return ['▓'.repeat(full), '·'.repeat(width - full)]
}

const describe = (e: Record<string, unknown>): string => {
  for (const key of ['command', 'file_path', 'pattern', 'url', 'query', 'description', 'prompt', 'path']) {
    const v = e[key]
    if (typeof v === 'string' && v.length > 0) return v.replace(/^\/Users\/[^/]+/, '~')
  }
  return ''
}

const LIMIT_NAME: Record<string, string> = { five_hour: '5-hour limit', seven_day: 'weekly limit', spend_limit: 'spend limit' }

export const resetIn = (iso: string | null, now: number) => {
  if (!iso) return ''
  const ms = Date.parse(iso) - now
  if (Number.isNaN(ms)) return ''
  if (ms <= 0) return 'resets now'
  const m = Math.round(ms / 60_000)
  if (m < 60) return 'resets in ' + m + 'm'
  const hours = Math.floor(m / 60)
  return hours < 48 ? 'resets in ' + hours + 'h ' + (m % 60) + 'm' : 'resets in ' + Math.round(hours / 24) + 'd'
}

export const toUsage = (u: { context: { tokens?: number; window: number; percent?: number }; rateLimits: { kind: string; percentUsed: number; resetsAt?: string }[]; cost?: { usd: number } }): Usage => ({
  limits: u.rateLimits.map((l): Limit => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt ?? null })),
  contextPct: u.context.percent ?? null,
  contextTokens: u.context.tokens ?? null,
  window: u.context.window,
  costUsd: u.cost?.usd ?? null,
})

export const planPct = (p: Plan) => {
  const steps = p.stages.flatMap(s => s.steps)
  if (steps.length === 0) return p.state === 'done' ? 100 : 0
  return Math.round((steps.filter(s => s.status === 'done' || s.status === 'skipped').length / steps.length) * 100)
}

const kTokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

const short = (model: string | null) => (model ? model.replace(/^claude-/, '').replace(/-\d{8}$/, '') : null)


// the one switch /mod-on and /mod-off flip: a file every side mod watches, so no mod has to run another's command
const MODS_FILE = '.claude/side-mods/mods-on.json'
let lastMods: boolean | null = null

async function modsWanted($: EngineInterface) {
  const home = await $.env.get('HOME')
  try {
    return (JSON.parse(await $.fs.read(`${home}/${MODS_FILE}`)) as { on?: unknown }).on === true
  } catch {
    return false
  }
}

let animation: { cancel: () => void } | null = null
let modsTimer: { cancel: () => void } | null = null
let diskTimer: { cancel: () => void } | null = null
const names = new Map<string, string>()

function setRow($: EngineInterface, id: string, change: (row: Row) => Row) {
  return update($, rows, list => list.map(r => (r.id === id ? change(r) : r)))
}

function addTrail($: EngineInterface, agentId: string, line: TrailLine) {
  return update($, trails, all => ({ ...all, [agentId]: [...(all[agentId] ?? []), line].slice(-120) }))
}

// a message typed in the bottom panel goes to the agent the way SendMessage does; a finished one is resumed with it
async function message($: EngineInterface, agentId: string, text: string) {
  const body = text.trim()
  if (!body) return
  const now = await $.clock.now()
  await addTrail($, agentId, { at: now, kind: 'you', text: body })
  let reason: string | null = null
  try {
    const sent = await $.session.send({ to: { agentId }, text: body })
    if (!sent.isDelivered) reason = String(sent.reason)
  } catch (err) {
    reason = String(err)
  }
  if (reason !== null) await addTrail($, agentId, { at: await $.clock.now(), kind: 'error', text: 'not delivered: ' + reason })
  else await setRow($, agentId, r => (r.state === 'running' ? r : { ...r, state: 'running', endedAt: null, tool: 'reading your message' }))
  await animate($)
}

function log($: EngineInterface, item: FeedItem) {
  return update($, feed, list => [...list, item].slice(-200))
}

// one plain-words line of the Activity feed: who did it, what they did, and its tone
type Tell = { group?: string | null; item?: string | null; isError?: boolean; tone?: FeedItem['tone']; tool?: string }

function tell($: EngineInterface, at: number, name: string, actor: Actor, text: string, more: Tell = {}) {
  return log($, {
    at,
    who: name,
    tool: more.tool ?? '',
    detail: '',
    isError: more.isError ?? false,
    text,
    group: more.group ?? null,
    item: more.item ?? null,
    actor,
    tone: more.tone ?? null,
  })
}

// the name an actor goes by in the feed: Claude for the main loop, else the agent's type
function nameOf(agentId: string | undefined): [string, Actor] {
  return agentId ? [names.get(agentId) ?? 'agent', 'agent'] : ['Claude', 'claude']
}

async function readDisk($: EngineInterface) {
  for (const target of ['/System/Volumes/Data', '/']) {
    try {
      const { exitCode, stdout } = await $.process.run(['df', '-k', target])
      if (exitCode !== 0) continue
      const cols = stdout.trim().split('\n').pop()?.split(/\s+/) ?? []
      const total = Number(cols[1])
      const free = Number(cols[3])
      if (!total || Number.isNaN(free)) continue
      const host = await $.process.run(['hostname', '-s']).catch(() => null)
      const label = `${host?.stdout.trim() || 'disk'} disk`
      await update($, disk, () => ({ label, freeGb: Math.round(free / 1024 / 1024), usedPct: Math.round(((total - free) / total) * 100), totalGb: Math.round(total / 1024 / 1024) }))
      return
    } catch {
      // df missing or refused: try the next mount, else leave the row out
    }
  }
}

// redraw a few times a second only while something runs and the pane is on
async function animate($: EngineInterface) {
  const isRunning = (await read($, rows)).some(r => r.state === 'running')
  const isWanted = isRunning && (await read($, isOn))
  if (isWanted && !animation) animation = $.clock.every(250, () => void update($, tick, n => n + 1))
  if (!isWanted && animation) {
    animation.cancel()
    animation = null
  }
}

// agents end without an event this mod can count on, so their status comes from the engine's own list
async function syncAgents($: EngineInterface) {
  const list = await $.agent.list().catch(() => null)
  if (!list) return
  const now = await $.clock.now()
  for (const a of list) {
    // a reload forgets which type each agent is; the engine's list still knows
    if (!names.has(a.id) && a.type) names.set(a.id, a.type)
    const state: RowState | null =
      a.status === 'completed' || a.status === 'idle' ? 'done' : a.status === 'failed' || a.status === 'killed' ? 'failed' : null
    if (state) {
      await setRow($, a.id, r => (r.state === 'running' || r.state === 'needs' ? { ...r, state, endedAt: now, tool: state === 'done' ? '' : a.status } : r))
    }
  }
}

async function setMods($: EngineInterface, isOnNow: boolean) {
  const home = await $.env.get('HOME')
  await $.fs.write(`${home}/${MODS_FILE}`, JSON.stringify({ on: isOnNow }) + '\n')
  await applyMods($, isOnNow)
}

async function applyMods($: EngineInterface, isOnNow: boolean) {
  lastMods = isOnNow
  await update($, isOn, () => isOnNow)
  if (isOnNow) {
    startTracking($)
    // the Sessions tab first, so that Mission Control is the newest tab and the one shown
    await $.ui.open({ id: SESSIONS, title: 'Sessions' })
    void refreshQuietly($)
    await $.ui.open({ id: PANE, title: 'Mission Control' })
    // the side mods open their tabs within a second of the switch; come back to the front after them
    // (an open of an open pane only retitles it, so close it first: the newest tab is the one shown)
    $.clock.after(1500, async () => {
      await $.ui.close({ id: PANE })
      await $.ui.open({ id: PANE, title: 'Mission Control' })
    })
  } else {
    stopTracking()
    await $.ui.close({ id: SESSIONS })
    await $.ui.close({ id: PANE })
  }
  await animate($)
}

// /mc-full zooms this session's tmux pane so Mission Control gets the whole window, and undoes only a zoom it made
let zoomedPane: string | null = null

async function tmuxZoomed($: EngineInterface, pane: string) {
  const r = await $.process.run(['tmux', 'display-message', '-p', '-t', pane, '#{window_zoomed_flag}'], { timeoutMs: 2000 }).catch(() => null)
  return r && r.exitCode === 0 ? r.stdout.trim() === '1' : null
}

async function zoomIn($: EngineInterface) {
  const pane = await $.env.get('TMUX_PANE')
  if (!pane) return 'not inside tmux, so no zoom'
  const isZoomed = await tmuxZoomed($, pane)
  if (isZoomed === null) return 'tmux did not answer, so no zoom'
  if (isZoomed) return 'pane already zoomed'
  const r = await $.process.run(['tmux', 'resize-pane', '-Z', '-t', pane], { timeoutMs: 2000 }).catch(() => null)
  if (!r || r.exitCode !== 0) return 'tmux zoom refused'
  zoomedPane = pane
  return 'pane zoomed'
}

async function zoomOut($: EngineInterface) {
  const pane = zoomedPane
  zoomedPane = null
  if (pane && (await tmuxZoomed($, pane))) await $.process.run(['tmux', 'resize-pane', '-Z', '-t', pane], { timeoutMs: 2000 }).catch(() => null)
}

async function followMods($: EngineInterface) {
  const isWanted = await modsWanted($)
  if (isWanted !== lastMods) await applyMods($, isWanted)
}

// ── the Sessions tab ──────────────────────────────────────────────────────────────────────────────────────────
// Each session that runs this mod counts the tokens in its own transcript and writes what it knows to one small
// file; the tab reads those files, Claude Code's own list of running sessions, and a status line's context file
// where one is kept.
const BEACONS = 'side-mods/sessions'
const CHUNK = 4 * 1024 * 1024 // the most one read copies in
const PASS = 8 * 1024 * 1024 // the most one counting pass reads, so catching up on a long session stays in the background

let isTracking = false
let trackTimer: { cancel: () => void } | null = null
let paneTimer: { cancel: () => void } | null = null
let isCounting = false
let lastPublish = 0
let selfStatus = 'idle'
let selfName: string | null = null
let nameAt = 0
let isInteractive = true
let alive: Set<number> | null = null
let aliveAt = 0
let alivePids = ''
let lastBeacon: Beacon | null = null

// Claude Code's configuration folder, which holds its session list and the side mods' files
async function configDir($: EngineInterface) {
  const set = await $.env.get('CLAUDE_CONFIG_DIR')
  if (set) return set.replace(/\/+$/, '')
  return `${await $.env.get('HOME')}/.claude`
}

async function countFile($: EngineInterface, path: string, start: FileCursor, budget: { left: number }): Promise<FileCursor> {
  let size = 0
  try {
    const stat = await $.fs.stat(path)
    if (stat.kind !== 'file') return start
    size = stat.size
  } catch {
    return start
  }
  let cur: FileCursor = size < start.offset ? FRESH : start
  while (cur.offset < size && budget.left > 0) {
    const length = Math.min(CHUNK, size - cur.offset)
    budget.left -= length
    if (cur.skip) {
      const got = await $.fs.read(path, { as: 'bytes', offset: cur.offset, length })
      const n = b64Bytes(got.base64)
      if (n === 0) break
      const at = newlineAt(got.base64)
      cur = at < 0 ? { ...cur, offset: cur.offset + n } : { ...cur, offset: cur.offset + at + 1, skip: false }
      continue
    }
    const text = await $.fs.read(path, { as: 'text', offset: cur.offset, length })
    const counted = countLines(text, cur)
    if (counted.used > 0) {
      cur = { ...counted.cur, offset: cur.offset + counted.used }
      continue
    }
    if (length < CHUNK) break // the last line is still being written
    cur = { ...cur, skip: true } // one line longer than a read (a large tool result): step over it
  }
  return { ...cur, size }
}

// one counting pass over a count's files, from where the last pass stopped; the agents' folder is listed again
// every 30 s for transcripts that are new since
async function countFiles($: EngineInterface, c: Count, now: number): Promise<Count> {
  const files: Record<string, FileCursor> = { ...c.files }
  if (!files[c.main]) files[c.main] = FRESH
  let listedAt = c.listedAt
  if (now - listedAt > 30_000) {
    const dir = `${c.main.replace(/\.jsonl$/, '')}/subagents`
    let entries: { name: string; kind: string }[] = []
    try {
      entries = await $.fs.list(dir)
    } catch {
      // no agent has run yet
    }
    for (const f of entries) {
      const path = `${dir}/${f.name}`
      if (f.kind === 'file' && f.name.endsWith('.jsonl') && !files[path]) files[path] = FRESH
    }
    listedAt = now
  }
  const budget = { left: PASS }
  let isWhole = true
  for (const path of Object.keys(files)) {
    try {
      files[path] = await countFile($, path, files[path] ?? FRESH, budget)
    } catch {
      isWhole = false // a read refused or a file gone mid-pass: the next pass goes on from its stored cursor
    }
  }
  return { ...c, files, listedAt, isCaughtUp: isWhole && budget.left > 0 }
}

// counts this session's own transcript and its agents' transcripts; a new session id (after /clear) starts over
async function countOwn($: EngineInterface) {
  if (isCounting) return
  isCounting = true
  try {
    const id = await $.session.id()
    const main = (await $.session.info()).transcriptPath
    if (!main) return
    const had = await read($, ownCount)
    const start: Count = had && had.sessionId === id && had.main === main ? had : { sessionId: id, main, files: {}, listedAt: 0, isCaughtUp: false }
    const counted = await countFiles($, start, await $.clock.now())
    await update($, ownCount, () => counted)
  } catch {
    // the session's id or transcript could not be read: tried again on the next tick
  } finally {
    isCounting = false
  }
}

// the main transcript's cursor, the agents' tokens together, and the time of the session's newest response
function ownTotals(c: Count | null, id: string) {
  const own = c && c.sessionId === id ? c : null
  const main = own ? own.files[own.main] : undefined
  let agentTokens = ZERO
  let lastAt = main?.lastAt ?? null
  if (own) {
    for (const [path, f] of Object.entries(own.files)) {
      if (path === own.main) continue
      agentTokens = plus(agentTokens, f.tokens)
      if (f.lastAt !== null && (lastAt === null || f.lastAt > lastAt)) lastAt = f.lastAt
    }
  }
  return { own, main, agentTokens, lastAt }
}

async function readRegistry($: EngineInterface, dir: string) {
  const found: RegistryEntry[] = []
  let entries: { name: string; kind: string }[] = []
  try {
    entries = await $.fs.list(`${dir}/sessions`)
  } catch {
    return found
  }
  for (const f of entries) {
    // the JSON files only: the .key files beside them are never opened
    if (f.kind !== 'file' || !REGISTRY_NAME.test(f.name)) continue
    try {
      const r = parseRegistry(await $.fs.read(`${dir}/sessions/${f.name}`))
      if (r) found.push(r)
    } catch {
      // gone between the list and the read: that session just ended
    }
  }
  return found
}

// the last word on a session that ends: its final count, marked ended, so the other tabs move it to Ended. Built on
// the last file this session wrote, because after a /clear the session's own figures are already the new one's.
async function endSession($: EngineInterface, endedId: string) {
  const now = await $.clock.now()
  let c = await read($, ownCount)
  if (c && c.sessionId === endedId) {
    try {
      const last = await countFiles($, c, now)
      c = last
      await update($, ownCount, () => last)
    } catch {
      // ends with the count of the last pass
    }
  }
  const { own, main, agentTokens } = ownTotals(c, endedId)
  const base = lastBeacon && lastBeacon.id === endedId ? lastBeacon : null
  lastBeacon = null
  if (!base && !own) return // this session never wrote a file: none to close
  const beacon: Beacon = {
    ...(base ?? {
      v: 1,
      id: endedId,
      name: selfName,
      title: null,
      cwd: '',
      model: null,
      isInteractive,
      status: 'ended',
      startedAt: null,
      updatedAt: now,
      endedAt: now,
      context: null,
      costUsd: null,
      limits: [],
      limitsAt: null,
      tokens: ZERO,
      agentTokens: ZERO,
      isCounted: false,
      lastAt: null,
    }),
    status: 'ended',
    updatedAt: now,
    endedAt: now,
    ...(own && main ? { tokens: main.tokens, agentTokens, isCounted: own.isCaughtUp, lastAt: main.lastAt, title: main.title ?? base?.title ?? null } : {}),
  }
  await $.fs.write(`${await configDir($)}/${BEACONS}/${endedId}.json`, `${JSON.stringify(beacon)}\n`)
}

// writes this session's status file: who it is, its context, its token count and the limits its last response saw
async function publish($: EngineInterface) {
  const now = await $.clock.now()
  lastPublish = now
  const dir = await configDir($)
  const id = await $.session.id()
  if (selfName === null || now - nameAt > 60_000) {
    selfName = (await readRegistry($, dir)).find(r => r.sessionId === id)?.name ?? selfName
    nameAt = now
  }
  const { own, main, agentTokens, lastAt } = ownTotals(await read($, ownCount), id)
  const use = await read($, usage)
  let startedAt: number | null = null
  let model = main?.model ?? null
  try {
    startedAt = (await $.session.usage()).startedAt
    if (!model) model = await $.session.model()
  } catch {
    // left out: the tab shows what it has
  }
  const beacon: Beacon = {
    v: 1,
    id,
    name: selfName,
    title: main?.title ?? null,
    cwd: await $.session.cwd(),
    model,
    isInteractive,
    status: selfStatus,
    startedAt,
    updatedAt: now,
    endedAt: null,
    context: use && use.contextPct !== null ? { tokens: use.contextTokens, window: use.window || null, pct: use.contextPct } : null,
    costUsd: use?.costUsd ?? null,
    limits: use?.limits ?? [],
    limitsAt: lastAt,
    tokens: main?.tokens ?? ZERO,
    agentTokens,
    isCounted: own?.isCaughtUp ?? false,
    lastAt: main?.lastAt ?? null,
  }
  await $.fs.write(`${dir}/${BEACONS}/${id}.json`, `${JSON.stringify(beacon)}\n`)
  lastBeacon = beacon
}

// count and publish: at once on start and when the session turns busy, waiting or idle, at most every 5 s while
// responses come in, every 3 s while a long transcript is still being caught up on, else every 30 s. The state is
// read on each tick rather than hooked, because builds before 2.1.333 refuse a module that hooks session.state.
async function trackTick($: EngineInterface, reason: 'start' | 'timer' | 'measure') {
  if (!isTracking) return
  let status = selfStatus
  try {
    status = (await $.session.info()).state?.status ?? selfStatus
  } catch {
    // keeps the last state it read
  }
  const isNewState = status !== selfStatus
  selfStatus = status
  const now = await $.clock.now()
  const c = await read($, ownCount)
  const isBehind = !c || !c.isCaughtUp
  const isDue = reason === 'start' || isNewState || (reason === 'measure' ? now - lastPublish >= 5_000 : isBehind || now - lastPublish >= 30_000)
  if (!isDue) return
  lastPublish = now
  try {
    await countOwn($)
    await publish($)
  } catch {
    // not written this time; the next tick writes it
  }
}

function startTracking($: EngineInterface) {
  if (isTracking || !isInteractive) return
  isTracking = true
  void trackTick($, 'start')
  trackTimer?.cancel()
  trackTimer = $.clock.every(3_000, () => void trackTick($, 'timer'))
}

function stopTracking() {
  isTracking = false
  trackTimer?.cancel()
  trackTimer = null
}

// which of the listed sessions still run: one `ps` call for them all, every 15 s at most
async function aliveSet($: EngineInterface, pids: number[], now: number) {
  const key = [...pids].sort((a, b) => a - b).join(',')
  if (key === alivePids && now - aliveAt < 15_000) return alive
  alivePids = key
  aliveAt = now
  if (pids.length === 0) {
    alive = new Set()
    return alive
  }
  try {
    const r = await $.process.run(['ps', '-o', 'pid=,comm=', '-p', key], { timeoutMs: 3000 })
    alive = r.stdout.trim() === '' && r.exitCode !== 0 ? null : parsePs(r.stdout)
  } catch {
    alive = null // no ps here, as on Windows: trust the list, which Claude Code clears as each session exits
  }
  return alive
}

async function refreshSessions($: EngineInterface) {
  const dir = await configDir($)
  const now = await $.clock.now()
  const beacons: Beacon[] = []
  let entries: { name: string; kind: string; mtimeMs: number }[] = []
  try {
    entries = await $.fs.list(`${dir}/${BEACONS}`)
  } catch {
    // no session has written one yet
  }
  for (const f of entries) {
    if (f.kind !== 'file' || !BEACON_NAME.test(f.name)) continue
    const path = `${dir}/${BEACONS}/${f.name}`
    try {
      if (now - f.mtimeMs > 8 * DAY) await $.fs.remove(path)
      else {
        const b = parseBeacon(await $.fs.read(path))
        if (b) beacons.push(b)
      }
    } catch {
      // gone or half written: read again on the next refresh
    }
  }
  const registry = await readRegistry($, dir)
  const isAlive = await aliveSet($, registry.map(r => r.pid), now)
  const ctx: Record<string, CtxReading> = {}
  for (const r of registry) {
    if (beacons.some(b => b.id === r.sessionId && now - b.updatedAt < 120_000)) continue
    try {
      const reading = parseCtx(await $.fs.read(`${dir}/.ctx/${r.sessionId}.json`))
      if (reading) ctx[r.sessionId] = reading
    } catch {
      // no status line writes these here
    }
  }
  const id = await $.session.id()
  const use = await read($, usage)
  const { own, main, agentTokens, lastAt } = ownTotals(await read($, ownCount), id)
  const view = buildView({
    registry,
    alive: isAlive,
    beacons,
    ctx,
    now,
    self: {
      id,
      name: selfName,
      cwd: await $.session.cwd(),
      status: selfStatus,
      context: use && use.contextPct !== null ? { tokens: use.contextTokens, window: use.window || null, pct: use.contextPct } : null,
      limits: use?.limits ?? [],
      limitsAt: lastAt,
      costUsd: use?.costUsd ?? null,
      count: own && main ? { tokens: main.tokens, agentTokens, isCounted: own.isCaughtUp, model: main.model, title: main.title, lastAt: main.lastAt } : null,
    },
  })
  await update($, sessionsView, () => view)
}

async function refreshQuietly($: EngineInterface) {
  try {
    await refreshSessions($)
  } catch {
    // tried again on the next tick
  }
}

// ── RAM per app ──────────────────────────────────────────────────────────────────────────────────────────────
// `top` takes about half a second, so a reading is taken at most every 15 s while a Sessions tab is shown, and
// shared through one file so that several open tabs take one between them
const MACHINE = 'side-mods/machine.json'
const RAM_EVERY = 15_000
let isSampling = false

async function sysctl($: EngineInterface, name: string) {
  try {
    const r = await $.process.run(['sysctl', '-n', name], { timeoutMs: 2000 })
    return r.exitCode === 0 ? r.stdout.trim() : null
  } catch {
    return null
  }
}

// macOS first, then Linux; on any other system the reading has no total and no apps, and the tab says so
async function sampleRam($: EngineInterface, now: number): Promise<RamReading> {
  const memsize = Number(await sysctl($, 'hw.memsize'))
  let total: number | null = memsize > 0 ? memsize : null
  let used: number | null = null
  let swap: number | null = null
  const level = Number(await sysctl($, 'kern.memorystatus_vm_pressure_level'))
  const pressure = level > 0 ? level : null
  if (total !== null) {
    try {
      const r = await $.process.run(['vm_stat'], { timeoutMs: 2000 })
      if (r.exitCode === 0) used = parseVmStat(r.stdout)
    } catch {
      // the total is drawn without what is in use
    }
    const usage = await sysctl($, 'vm.swapusage')
    swap = usage === null ? null : parseSwap(usage)
  } else {
    try {
      const m = parseMeminfo(await $.fs.read('/proc/meminfo'))
      if (m) {
        total = m.total
        used = m.used
        swap = m.swap
      }
    } catch {
      // neither: the apps are drawn without a total
    }
  }
  let procs: Map<number, Proc> | null = null
  try {
    const r = await $.process.run(['ps', '-A', '-o', 'pid=,ppid=,rss=,comm='], { timeoutMs: 3000 })
    if (r.exitCode === 0) procs = parsePsTree(r.stdout)
  } catch {
    // no ps, as on Windows
  }
  let mem: Map<number, number> | null = null
  if (procs && procs.size > 0) {
    try {
      // every process's footprint, the figure Activity Monitor shows; about half a second
      const r = await $.process.run(['top', '-l', '1', '-stats', 'pid,mem'], { timeoutMs: 5000 })
      const got = r.exitCode === 0 ? parseTopMem(r.stdout) : null
      if (got && got.size > 0) mem = got
    } catch {
      // no top of this kind: the resident size stands in
    }
  }
  const apps = procs && procs.size > 0 ? groupApps(procs, mem).slice(0, 8) : []
  return { total, used, pressure, swap, apps, at: now, metric: mem ? 'footprint' : 'resident' }
}

// a reading at most 15 s old: the one drawn already, else the one another session shared, else a new one
async function refreshRam($: EngineInterface) {
  if (isSampling) return
  isSampling = true
  try {
    const now = await $.clock.now()
    const had = await read($, ramView)
    if (had && now - had.at < RAM_EVERY) return
    const path = `${await configDir($)}/${MACHINE}`
    let shared: RamReading | null = null
    try {
      shared = parseRam(await $.fs.read(path))
    } catch {
      // no session has shared one yet
    }
    if (shared && now - shared.at < RAM_EVERY) {
      const got = shared
      await update($, ramView, () => got)
      return
    }
    const fresh = await sampleRam($, now)
    await update($, ramView, () => fresh)
    await $.fs.write(path, `${JSON.stringify(fresh)}\n`)
  } catch {
    // tried again on the next tick
  } finally {
    isSampling = false
  }
}

// the tab refreshes every 5 s while it is shown, and costs nothing while it is not
async function paneTick($: EngineInterface) {
  try {
    if ((await $.ui.panes()).some(p => p.id === SESSIONS && p.isShown)) {
      await refreshSessions($)
      void refreshRam($)
    }
  } catch {
    // tried again on the next tick
  }
}

const STATUS: Record<string, [string, string]> = {
  busy: ['✱ busy', COLOR.running],
  waiting: ['! waiting', COLOR.needs],
  shell: ['$ shell', COLOR.warn],
  idle: ['◦ idle', COLOR.dim],
  ended: ['■ ended', COLOR.dim],
}

// the session's second line: tokens first, then model, context and how long it has run or idled
export const sessionDetail = (r: SessionRow, now: number) => {
  const parts: string[] = []
  if (r.tokens) {
    const agents = r.agentTokens ? total(r.agentTokens) : 0
    parts.push(`${r.isCounted ? '' : 'counting… '}${tok(total(r.tokens))} tokens${agents > 0 ? ` (agents ${tok(agents)})` : ''}`)
  } else parts.push('tokens: no count yet')
  const model = short(r.model)
  if (model) parts.push(model)
  if (r.context?.tokens != null && r.context.window) parts.push(`ctx ${tok(r.context.tokens)} of ${tok(r.context.window)}`)
  if (r.status === 'idle' && r.lastActive) parts.push(`idle ${ago(now - r.lastActive)}`)
  else if (r.startedAt) parts.push(`up ${ago(now - r.startedAt)}`)
  return parts.join(' · ')
}


export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'mod-on', description: 'Turn on the side mods: Mission Control (agents, plan, usage), the Sessions tab and omnigraph' })
    await $.command.register({ name: 'mod-off', description: 'Turn the side mods off again' })
    await $.command.register({ name: 'mc', description: 'Show or hide the Mission Control pane' })
    await $.command.register({ name: 'mc-full', description: 'Mission Control at full size: zooms this tmux pane and focuses the pane; run again to restore' })
    await $.command.register({ name: 'sessions', description: 'Show or hide the Sessions tab: every Claude session here, its context and tokens, and the plan limits' })
    diskTimer?.cancel()
    void readDisk($)
    diskTimer = $.clock.every(60_000, () => void readDisk($))
    void $.session.usage().then(u => update($, usage, () => toUsage(u))).catch(() => undefined)
    // the Sessions tab: only an interactive session writes a status file, so headless runs stay off the list
    isInteractive = e.isInteractive
    try {
      selfStatus = (await $.session.info()).state?.status ?? 'idle'
    } catch {
      selfStatus = 'idle'
    }
    paneTimer?.cancel()
    paneTimer = $.clock.every(5000, () => void paneTick($))
    // the switch file decides, at the start and every second after
    lastMods = null
    await followMods($)
    modsTimer?.cancel()
    modsTimer = $.clock.every(1000, () => void followMods($))

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // unload takes this mod out of a session that goes on, so that session has not ended
    if (e.reason !== 'unload') {
      try {
        await endSession($, e.sessionId)
      } catch {
        // that session's file then reads as ended once it goes stale
      }
    }
    // after /clear or a resume the process goes on under another id, and no session.start follows a /clear: keep
    // every timer running, and the next pass counts the new transcript from its start
    if (e.reason === 'clear' || e.reason === 'resume') {
      selfName = null
      lastPublish = 0
      return next(e)
    }
    stopTracking()
    paneTimer?.cancel()
    paneTimer = null
    animation?.cancel()
    animation = null
    diskTimer?.cancel()
    diskTimer = null
    modsTimer?.cancel()
    modsTimer = null

    return next(e)
  })

  // the same figures /usage and the status line read, pushed here whenever one of them moves
  on('session.measure', async ($, e, next) => {
    await update($, usage, () => toUsage(e))
    void trackTick($, 'measure')

    return next(e)
  })

  on('command.run', { command: 'sessions' }, async $ => {
    const pane = (await $.ui.panes()).find(p => p.id === SESSIONS)
    if (pane?.isShown) {
      await $.ui.close({ id: SESSIONS })
      return { text: 'Sessions tab hidden.' }
    }
    startTracking($)
    await refreshQuietly($)
    void refreshRam($)
    // an open of an open tab only retitles it, so a tab behind another is closed first to come to the front
    if (pane) await $.ui.close({ id: SESSIONS })
    await $.ui.open({ id: SESSIONS, title: 'Sessions' })

    return { text: 'Sessions tab shown: every Claude session on this machine with its context and tokens, and the plan limits.' }
  })

  on('command.run', { command: 'mod-on' }, async $ => {
    await setMods($, true)

    return { text: 'Mods on: Mission Control (agents, plan, usage), the Sessions tab and omnigraph. You should know stays on regardless.' }
  })

  on('command.run', { command: 'mod-off' }, async $ => {
    await setMods($, false)

    return { text: 'Mods off: Mission Control, the Sessions tab and omnigraph. You should know stays on.' }
  })

  on('command.run', { command: 'mc' }, async $ => {
    const isShown = (await $.ui.panes()).some(p => p.id === PANE && p.isShown)
    if (isShown) {
      await $.ui.close({ id: PANE })
      return { text: 'Mission Control hidden.' }
    }
    await update($, isOn, () => true)
    await $.ui.open({ id: PANE, title: 'Mission Control' })
    await animate($)

    return { text: 'Mission Control shown.' }
  })

  on('command.run', { command: 'mc-full' }, async $ => {
    const isShown = (await $.ui.panes()).some(p => p.id === PANE && p.isShown)
    if (isShown && zoomedPane) {
      await $.ui.close({ id: PANE })
      await zoomOut($)
      return { text: 'Mission Control closed, tmux layout restored.' }
    }
    const zoom = await zoomIn($)
    await update($, isOn, () => true)
    await $.ui.open({ id: PANE, title: 'Mission Control', focus: true })
    await animate($)

    return { text: `Mission Control full size (${zoom}). Run /mc-full again to restore.` }
  })

  // closing the pane any other way (Escape, /mc, /mod-off) also gives the tmux layout back
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && zoomedPane) await zoomOut($)
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      const now = await $.clock.now()
      const main: Row = {
        id: MAIN,
        kind: 'main',
        title: e.text && !e.text.trimStart().startsWith('<') ? `Claude: ${e.text}` : 'Claude',
        state: 'running',
        startedAt: now,
        endedAt: null,
        tool: 'thinking',
        model: null,
        parentId: null,
      }
      await update($, rows, list => [main, ...list.filter(r => r.id !== MAIN)])
      const said = asked(e.text)
      if (said) await tell($, now, 'you', 'you', said, { tone: 'story' })
      await animate($)
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const agentId = (e as { agentId?: string }).agentId
    const now = await $.clock.now()
    const state: RowState = e.reason === 'error' || e.reason === 'refusal' ? 'failed' : 'done'
    const before = (await read($, rows)).find(r => r.id === (agentId ?? MAIN))
    const span = before && before.state !== 'done' && before.state !== 'failed' ? now - before.startedAt : null
    const [name, actor] = nameOf(agentId)
    const ended = agentId ? agentDone(e.reason, before?.title ?? '', span) : mainDone(e.reason, span)
    await tell($, now, name, actor, ended, { tone: 'story', isError: state === 'failed' })
    await setRow($, agentId ?? MAIN, r => ({ ...r, state, endedAt: now, tool: e.reason === 'aborted' ? 'stopped' : '' }))
    if (agentId) await addTrail($, agentId, { at: now, kind: 'end', text: e.reason === 'answer' ? 'finished' : e.reason })
    await syncAgents($)
    await animate($)

    return next(e)
  })

  // what an agent says between its tool calls, for its panel
  on('turn.step', async function* ($, e, next) {
    const step = yield* next(e)
    if (e.agentId && step?.answer.trim()) await addTrail($, e.agentId, { at: await $.clock.now(), kind: 'say', text: step.answer.trim() })

    return step
  })

  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    if (!('agentId' in started) || !started.agentId) return started
    const now = await $.clock.now()
    const title = e.description || e.subagentType || 'agent'
    names.set(started.agentId, e.subagentType || 'agent')
    const row: Row = {
      id: started.agentId,
      kind: 'agent',
      title,
      state: 'running',
      startedAt: now,
      endedAt: null,
      tool: 'starting',
      model: started.model ?? null,
      parentId: e.parentAgentId ?? null,
    }
    // finished agents give way first, so the board keeps the live ones
    await update($, rows, list => {
      const kept = [...list.filter(r => r.id !== row.id), row]
      while (kept.length > 14) {
        const old = kept.findIndex(r => r.kind === 'agent' && r.state !== 'running')
        kept.splice(old >= 0 ? old : 1, 1)
      }
      return kept
    })
    const [parent, parentActor] = nameOf(e.parentAgentId)
    await tell($, now, parent, parentActor, agentStarted(e.subagentType || 'agent', e.description), { tone: 'story', tool: 'spawned' })
    // a resume by the engine for a finished background task is not something you typed
    const isTaskNote = e.prompt.trimStart().startsWith('<task-notification>')
    await addTrail($, started.agentId, isTaskNote ? { at: now, kind: 'end', text: 'background task finished' } : { at: now, kind: 'you', text: e.prompt })
    await animate($)

    return started
  }).catch(($, e, next) => next(e))

  on('classic.PermissionRequest', async ($, e, next) => {
    const id = e.agent_id ?? MAIN
    await setRow($, id, r => ({ ...r, state: 'needs', tool: 'asks: ' + e.tool_name }))
    const [name, actor] = nameOf(e.agent_id ?? undefined)
    await tell($, await $.clock.now(), name, actor, waitingFor(e.tool_name), { tone: 'needs', tool: e.tool_name })
    // the decision stays with you: the row goes back to running when the tool call goes ahead (tool.call above)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const id = e.agentId ?? MAIN
    const detail = describe(e as unknown as Record<string, unknown>)
    const isQuestion = e.tool === 'AskUserQuestion' || e.tool === 'ExitPlanMode'
    await setRow($, id, r => ({ ...r, state: isQuestion ? 'needs' : 'running', tool: detail ? `${e.tool} ${detail}` : e.tool }))
    const ran = await next(e)
    const now = await $.clock.now()
    const isError = ran.deny !== undefined || ran.isError === true
    await setRow($, id, r => (r.state === 'needs' || r.state === 'running' ? { ...r, state: r.endedAt ? r.state : 'running' } : r))
    const plain = sayWhat(e.tool, e as unknown as Record<string, unknown>, isError)
    if (plain) {
      const [name, actor] = nameOf(e.agentId)
      await tell($, now, name, actor, plain.text, { group: plain.group, item: plain.item, isError, tone: plain.isNeeds ? 'needs' : null, tool: e.tool })
    }
    if (e.agentId) await addTrail($, e.agentId, { at: now, kind: isError ? 'error' : 'tool', text: detail ? `${e.tool} ${detail}` : e.tool })
    if (!e.agentId) await syncAgents($)

    return ran
  }).catch(($, e, next) => next(e))

  // the picked agent's panel, at the bottom above the prompt: what it is doing, and a field to message it
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const id = await read($, selected)
    if (!id || e.props.hasSurvey) return next(e)
    const row = (await read($, rows)).find(r => r.id === id)
    if (!row) return next(e)
    const els = $.ui.resolve(e)
    const { Box, Button, Text } = els
    // mobile draws no field yet, so there the panel only shows
    const Input = 'Input' in els ? els.Input : null
    await read($, tick)
    const lines = (await read($, trails))[id] ?? []
    const now = await $.clock.now()
    const name = names.get(id) ?? 'agent'
    const shown = lines.slice(-8)
    const KIND: Record<TrailLine['kind'], [string, string | undefined]> = {
      tool: ['▸', COLOR.warn],
      say: ['“', undefined],
      you: ['you →', COLOR.running],
      error: ['!', COLOR.needs],
      end: ['■', COLOR.done],
    }

    return (
      <Box flexDirection="column" borderStyle="round" borderColor={COLOR[row.state]} paddingX={1}>
        <Box>
          <Text color={COLOR[row.state]} bold>
            {LABEL[row.state]}
          </Text>
          <Text bold> @{name}</Text>
          <Text color={COLOR.dim}> · {row.title}{short(row.model) ? ` · ${short(row.model)}` : ''} · {clock((row.endedAt ?? now) - row.startedAt)}</Text>
        </Box>
        {shown.length === 0 && <Text color={COLOR.dim}>Nothing yet. Its tool calls and replies show here as they happen.</Text>}
        {shown.map((l, i) => (
          <Text key={`t-${i}-${l.at}`} wrap="truncate-end">
            <Text color={COLOR.dim}>{clock(now - l.at).padStart(6)} </Text>
            <Text color={KIND[l.kind][1]} bold={l.kind === 'you'}>{KIND[l.kind][0]} </Text>
            {l.text.replace(/\s+/g, ' ')}
          </Text>
        ))}
        {row.state === 'running' && row.tool ? <Text color={COLOR.dim}>now: {row.tool}</Text> : null}
        {Input && <Input
          key={`msg-${id}`}
          label={`@${name} `}
          placeholder={row.state === 'running' ? 'message this agent, Enter sends' : 'message to resume it, Enter sends'}
          submitLabel="send"
          onSubmit={(text: string) => void message($, id, text)}
        />}
        <Box gap={2}>
          <Button key="view" plain label="open full transcript" onPress={() => $.ui.view({ agentId: id })} />
          <Button key="close" plain label="close ✕" onPress={() => update($, selected, () => null)} />
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const frame = await read($, tick)
    const picked = await read($, selected)
    const list = await read($, rows)
    const items = await read($, feed)
    const space = await read($, disk)
    const use = await read($, usage)
    const planList = await readPlans($)
    const now = await $.clock.now()
    const cols = Math.max(40, e.props.bodyColumns || 60)
    const labelW = 12
    const timeW = 8
    const barW = Math.max(8, Math.min(24, Math.round(cols * 0.28)))
    const titleW = Math.max(8, cols - labelW - barW - timeW - 3)

    const running = list.filter(r => r.state === 'running').length
    const done = list.filter(r => r.state === 'done').length
    const needs = list.filter(r => r.state === 'needs' || r.state === 'failed').length

    const board = list.map(r => {
      const [lead, block, trail] = bar(r.state, barW, frame + r.startedAt / 250)
      const time = r.state === 'failed' ? 'failed' : clock((r.endedAt ?? now) - r.startedAt)
      const indent = r.parentId ? '└ ' : ''
      const isPicked = r.id === picked
      const cells = (
        <Text wrap="truncate-end">
          <Text color={COLOR[r.state]} bold={r.state === 'needs'}>
            {LABEL[r.state].padEnd(labelW)}
          </Text>
          <Text bold={isPicked} underline={isPicked}>{fit(indent + r.title, titleW)}</Text>
          <Text> </Text>
          <Text color={COLOR.dim}>{lead}</Text>
          <Text color={COLOR[r.state]}>{block}</Text>
          <Text color={COLOR.dim}>{trail}</Text>
          <Text color={r.state === 'failed' ? COLOR.failed : undefined}>{time.padStart(timeW)}</Text>
        </Text>
      )
      // an agent's row opens its panel at the bottom; pressed again, the panel closes
      return r.kind === 'agent' ? (
        <Button key={r.id} plain onPress={() => update($, selected, cur => (cur === r.id ? null : r.id))}>
          {cells}
        </Button>
      ) : (
        <Box key={r.id}>{cells}</Box>
      )
    })

    const diskRow = space ? (
      <Box key="disk">
        <Text>{' '.repeat(labelW)}</Text>
        <Text>{fit(`${space.label} · ${space.freeGb} GB free`, titleW)} </Text>
        <Text color={space.usedPct > 90 ? COLOR.needs : COLOR.running}>{meter(space.usedPct, barW)[0]}</Text>
        <Text color={COLOR.dim}>{meter(space.usedPct, barW)[1]}</Text>
        <Text>{`${space.usedPct} %`.padStart(timeW)}</Text>
      </Box>
    ) : null

    const meterRow = (key: string, label: string, pct: number, right: string, hot: boolean) => {
      const [fill, rest] = meter(pct, barW)
      return (
        <Box key={key}>
          <Text>{' '.repeat(labelW)}</Text>
          <Text>{fit(label, titleW)} </Text>
          <Text color={hot ? COLOR.needs : COLOR.running}>{fill}</Text>
          <Text color={COLOR.dim}>{rest}</Text>
          <Text>{right.padStart(timeW)}</Text>
        </Box>
      )
    }

    const PLAN_LABEL: Record<string, [string, string]> = {
      running: ['✱ plan', COLOR.running],
      done: ['✓ plan', COLOR.done],
      needs_input: ['! plan', COLOR.needs],
      error: ['! plan', COLOR.failed],
    }
    const planRows = planList.flatMap(p => {
      const pct = planPct(p)
      const [label, color] = PLAN_LABEL[p.state] ?? ['✱ plan', COLOR.running]
      const [fill, rest] = meter(pct, barW)
      const steps = p.stages.flatMap(s => s.steps)
      const active = steps.find(s => s.status === 'active')
      const doneN = steps.filter(s => s.status === 'done' || s.status === 'skipped').length
      const sub = p.note && p.state !== 'running' ? p.note : active ? `→ ${active.title}` : p.state === 'done' ? 'all steps done' : ''
      return [
        <Box key={`plan-${p.id}`}>
          <Text color={color} bold={p.state === 'needs_input'}>{label.padEnd(labelW)}</Text>
          <Text>{fit(p.title, titleW)} </Text>
          <Text color={color}>{fill}</Text>
          <Text color={COLOR.dim}>{rest}</Text>
          <Text>{`${pct} %`.padStart(timeW)}</Text>
        </Box>,
        <Box key={`plan-sub-${p.id}`}>
          <Text>{' '.repeat(labelW)}</Text>
          <Text color={COLOR.dim}>{fit(`${sub}${sub ? ' · ' : ''}${doneN}/${steps.length} steps`, titleW + barW + timeW + 1)}</Text>
        </Box>,
      ]
    })

    const usageRows = use
      ? [
          ...use.limits.map(l =>
            meterRow(`lim-${l.kind}`, `${LIMIT_NAME[l.kind] ?? l.kind}${l.resetsAt ? ` · ${resetIn(l.resetsAt, now)}` : ''}`, l.percentUsed, `${l.percentUsed} %`, l.percentUsed >= 80),
          ),
          use.contextPct !== null
            ? meterRow('ctx', `context · ${kTokens(use.contextTokens ?? 0)} of ${kTokens(use.window)}`, use.contextPct, `${use.contextPct} %`, use.contextPct >= 85)
            : null,
          use.costUsd !== null ? (
            <Box key="cost">
              <Text>{' '.repeat(labelW)}</Text>
              <Text color={COLOR.dim}>{fit(`session cost · $${use.costUsd.toFixed(2)}`, titleW)}</Text>
            </Box>
          ) : null,
        ]
      : []

    const live = list.filter(r => r.state !== 'done' && r.tool)
    const room = Math.max(4, (e.props.scroll?.bodyRows ?? 30) - list.length - live.length - planRows.length - usageRows.length - 12)
    // a long line wraps under its own column, so the feed counts rows, not lines, to keep the newest in view
    const all: StoryLine[] = story(items)
    const whoW = whoWidth(all.slice(-room))
    const textW = Math.max(12, cols - 8 - whoW - 1)
    const lines: StoryLine[] = []
    let rowsLeft = room
    for (let i = all.length - 1; i >= 0 && rowsLeft > 0; i--) {
      const l = all[i]
      if (!l) continue
      const len = l.old ? l.old.tool.length + 1 + l.old.detail.length : l.text.length
      rowsLeft -= Math.max(1, Math.ceil(len / textW))
      if (rowsLeft < 0 && lines.length > 0) break
      lines.unshift(l)
    }
    const ACTOR_COLOR: Record<Actor, string> = { you: COLOR.you, claude: COLOR.running, agent: COLOR.warn }

    return (
      <Box flexDirection="column">
        {planRows.length > 0 && (
          <Box flexDirection="column" marginBottom={1}>
            <Text bold>Plan</Text>
            {planRows}
          </Box>
        )}
        <Box>
          <Text bold>Agents</Text>
          {list.some(r => r.kind === 'agent') && <Text color={COLOR.dim}>  click an agent to open its panel</Text>}
        </Box>
        {list.length === 0 && <Text color={COLOR.dim}>Nothing running yet. Rows appear as Claude and its agents work.</Text>}
        {board}
        {diskRow}
        <Box>
          <Text color={COLOR.running}>✱ {running} running</Text>
          <Text color={COLOR.dim}> · </Text>
          <Text color={COLOR.done}>✓ {done} done</Text>
          <Text color={COLOR.dim}> · </Text>
          <Text color={COLOR.warn} bold={needs > 0}>
            ! {needs} needs you
          </Text>
          <Text color={COLOR.dim}>   /mod-off</Text>
        </Box>
        <Box flexDirection="column" marginTop={1}>
          <Text bold>Usage</Text>
          {use === null || (use.limits.length === 0 && use.contextPct === null) ? (
            <Text color={COLOR.dim}>No reading yet. Limits appear after the next response.</Text>
          ) : (
            usageRows
          )}
        </Box>
        {live.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Now</Text>
            {live.map(r => (
              <Text key={`now-${r.id}`} wrap="truncate-end">
                <Text color={COLOR[r.state]}>{r.kind === 'main' ? 'claude' : (names.get(r.id) ?? 'agent')}</Text>
                {short(r.model) ? <Text color={COLOR.dim}> · {short(r.model)}</Text> : null}
                <Text color={COLOR.dim}> · </Text>
                {r.tool}
              </Text>
            ))}
          </Box>
        )}
        <Box flexDirection="column" marginTop={1}>
          <Text bold>Activity</Text>
          {lines.length === 0 && <Text color={COLOR.dim}>Nothing yet. What you ask, and what Claude and its agents do, shows here in plain words.</Text>}
          {lines.map((l, i) => (
            <Box key={`feed-${i}-${l.at}`} flexDirection="row">
              <Box width={8} flexShrink={0}>
                <Text color={COLOR.dim}>{when(now - l.at).padStart(7)} </Text>
              </Box>
              <Box width={whoW + 1} flexShrink={0}>
                <Text color={ACTOR_COLOR[l.actor]} bold={l.actor === 'you'}>{l.who.padEnd(whoW).slice(0, whoW)} </Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                {l.old ? (
                  <Text wrap="wrap">
                    <Text color={l.isError ? COLOR.needs : undefined} bold>{l.old.tool}</Text>
                    <Text color={COLOR.dim}> {l.old.detail}</Text>
                  </Text>
                ) : (
                  <Text wrap="wrap" color={l.isError ? COLOR.needs : l.isNeeds ? COLOR.warn : undefined} bold={l.isNeeds || l.isStory}>
                    {l.text}
                  </Text>
                )}
              </Box>
            </Box>
          ))}
        </Box>
      </Box>
    )
  })

  // the Sessions tab: the plan's limits, then every live session with its context fill and tokens, then the ended ones
  on('ui.render', { component: 'Pane', requestId: SESSIONS }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const view = await read($, sessionsView)
    const cols = Math.max(40, e.props.bodyColumns || 60)
    const labelW = 11
    const pctW = 7
    const barW = Math.max(6, Math.min(20, Math.round(cols * 0.22)))
    const nameW = Math.max(8, cols - labelW - barW - pctW - 1)

    if (!view) {
      return (
        <Box flexDirection="column">
          <Text bold>Sessions</Text>
          <Text color={COLOR.dim}>Reading the sessions on this machine…</Text>
        </Box>
      )
    }

    const now = view.readAt
    const busy = view.live.filter(r => r.status === 'busy').length
    const waiting = view.live.filter(r => r.status === 'waiting').length
    const sum = (list: SessionRow[]) => list.reduce((n, r) => n + (r.tokens ? total(r.tokens) : 0), 0)

    const limitRows = limitOrder(view.limits).map(l => {
      const [fill, rest] = meter(l.percentUsed, barW)
      const label = `${LIMIT_NAME[l.kind] ?? l.kind}${l.resetsAt ? ` · ${resetIn(l.resetsAt, now)}` : ''}`
      return (
        <Text key={`lim-${l.kind}`} wrap="truncate-end">
          <Text>{fit(label, labelW + nameW)} </Text>
          <Text color={l.percentUsed >= 80 ? COLOR.needs : COLOR.running}>{fill}</Text>
          <Text color={COLOR.dim}>{rest}</Text>
          <Text>{`${Math.round(l.percentUsed)} %`.padStart(pctW)}</Text>
        </Text>
      )
    })

    // RAM per app and the disk: one row each, aligned with the plan limits above them
    const ram = await read($, ramView)
    const space = await read($, disk)
    const gauge = (key: string, label: string, pct: number, right: string, color: string, indent = 0) => {
      const [fill, rest] = meter(pct, barW)
      return (
        <Text key={key} wrap="truncate-end">
          <Text>{`${' '.repeat(indent)}${fit(label, labelW + nameW - indent)} `}</Text>
          <Text color={color}>{fill}</Text>
          <Text color={COLOR.dim}>{rest}</Text>
          <Text>{right.padStart(pctW)}</Text>
        </Text>
      )
    }
    const level = ram?.pressure ?? null
    const pressure = pressureName(level)
    const ramColor = level === null ? COLOR.running : level >= 4 ? COLOR.needs : level >= 2 ? COLOR.warn : COLOR.done
    const machineRows: ReturnType<typeof gauge>[] = []
    if (!ram) {
      machineRows.push(<Text key="ram-wait" color={COLOR.dim}>RAM: reading…</Text>)
    } else if (ram.total === null && ram.apps.length === 0) {
      machineRows.push(<Text key="ram-none" color={COLOR.dim}>RAM: read on macOS and Linux only</Text>)
    } else {
      const GiB = 1024 ** 3
      if (ram.total !== null && ram.used !== null) {
        const pct = (ram.used / ram.total) * 100
        const label = `RAM · ${(ram.used / GiB).toFixed(1)} of ${Math.round(ram.total / GiB)} GB${ram.swap ? ` · swap ${size(ram.swap)}` : ''}`
        machineRows.push(gauge('ram', label, pct, `${Math.round(pct)} %`, ramColor))
      }
      const top = ram.apps[0]?.bytes ?? 0
      for (const a of ram.apps.slice(0, 6)) {
        const pct = ram.total ? (a.bytes / ram.total) * 100 : top ? (a.bytes / top) * 100 : 0
        const sessions = a.sessions > 0 ? ` · ${a.sessions} session${a.sessions === 1 ? '' : 's'}` : ''
        machineRows.push(gauge(`app-${a.name}`, `${shownName(a.name)}${sessions}`, pct, size(a.bytes), ramColor, 2))
      }
    }
    if (space) {
      const color = space.usedPct >= 90 ? COLOR.needs : space.usedPct >= 80 ? COLOR.warn : COLOR.done
      machineRows.push(gauge('disk', `Disk · ${space.freeGb} GB free${space.totalGb ? ` of ${space.totalGb} GB` : ''}`, space.usedPct, `${space.usedPct} %`, color))
    }

    // green while there is room, amber once the session is due for a rollover, red near a full window
    const ctxColor = (r: SessionRow) => {
      const pct = r.context?.pct
      if (pct === null || pct === undefined) return COLOR.dim
      if (pct >= 85) return COLOR.needs
      return pct >= warnAt(r.context?.window ?? null) ? COLOR.warn : COLOR.done
    }

    const liveRows = view.live.flatMap(r => {
      const [label, color] = STATUS[r.status] ?? [r.status, COLOR.dim]
      const pct = r.context?.pct ?? null
      const [fill, rest] = pct === null ? ['', '·'.repeat(barW)] : meter(pct, barW)
      const name = `${r.name}${r.isSelf ? ' (this)' : ''}`
      const head = fit(`${name}${r.title ? ` · ${r.title}` : ''}`, nameW)
      return [
        <Text key={`s-${r.id}`} wrap="truncate-end">
          <Text color={color} bold={r.status === 'waiting'}>
            {label.padEnd(labelW)}
          </Text>
          <Text bold={r.isSelf}>{head.slice(0, name.length)}</Text>
          <Text color={COLOR.dim}>{head.slice(name.length)}</Text>
          <Text> </Text>
          <Text color={ctxColor(r)}>{fill}</Text>
          <Text color={COLOR.dim}>{rest}</Text>
          <Text color={pct === null ? COLOR.dim : undefined}>{(pct === null ? '–' : `${Math.round(pct)} %`).padStart(pctW)}</Text>
        </Text>,
        <Text key={`d-${r.id}`} wrap="truncate-end" color={COLOR.dim}>
          {' '.repeat(labelW)}
          {sessionDetail(r, now)}
        </Text>,
      ]
    })

    const endedRows = view.ended.slice(0, 8).map(r => (
      <Text key={`e-${r.id}`} wrap="truncate-end">
        <Text color={COLOR.dim}>{'■ ended'.padEnd(labelW)}</Text>
        <Text>{fit(r.name, nameW)} </Text>
        <Text color={COLOR.dim}>
          {r.tokens ? `${tok(total(r.tokens))} tokens` : 'no count'}
          {r.endedAt ? ` · ${ago(now - r.endedAt)} ago` : ''}
        </Text>
      </Text>
    ))

    const liveSum = sum(view.live)
    const endedSum = sum(view.ended)

    return (
      <Box flexDirection="column">
        <Box>
          <Text bold>Sessions</Text>
          <Text color={COLOR.dim}>{`  ${view.live.length} live · `}</Text>
          <Text color={COLOR.running}>{`${busy} busy`}</Text>
          {waiting > 0 ? <Text color={COLOR.dim}> · </Text> : null}
          {waiting > 0 ? (
            <Text color={COLOR.needs} bold>
              {`${waiting} waiting on you`}
            </Text>
          ) : null}
        </Box>
        <Box flexDirection="column" marginTop={1}>
          <Text bold>Plan limits</Text>
          {limitRows.length > 0 ? limitRows : <Text color={COLOR.dim}>No reading yet. The limits come with the next response in any session.</Text>}
        </Box>
        <Box flexDirection="column" marginTop={1}>
          <Box>
            <Text bold>RAM and disk</Text>
            {pressure ? <Text color={ramColor}>{`  memory pressure ${pressure}`}</Text> : null}
          </Box>
          {machineRows}
        </Box>
        <Box flexDirection="column" marginTop={1}>
          <Text color={COLOR.dim} wrap="truncate-end">
            {'state'.padEnd(labelW)}
            {fit('session', nameW)} context
          </Text>
          {liveRows}
          <Text color={COLOR.dim} wrap="truncate-end">
            {`${tok(liveSum)} tokens in live sessions${view.ended.length > 0 ? ` · ${tok(endedSum)} in ${view.ended.length} ended (7 days)` : ''}`}
          </Text>
        </Box>
        {endedRows.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Ended</Text>
            {endedRows}
          </Box>
        )}
        <Box flexDirection="column" marginTop={1}>
          <Text color={COLOR.dim} wrap="truncate-end">
            tokens = input + output + cache reads and writes, agents included · /sessions hides this tab
          </Text>
          {ram && ram.apps.length > 0 ? (
            <Text color={COLOR.dim} wrap="truncate-end">
              {ram.metric === 'footprint'
                ? "app RAM = Activity Monitor's Memory column, with each app's helpers and child processes"
                : "app RAM = resident memory, with each app's child processes"}
            </Text>
          ) : null}
        </Box>
      </Box>
    )
  })
}
