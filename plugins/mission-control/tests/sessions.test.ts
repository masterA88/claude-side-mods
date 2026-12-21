import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import { sessionDetail } from '../hooks/register'
import { DAY, FRESH, ago, b64Bytes, buildView, countLines, newlineAt, parseBeacon, parseCtx, parsePs, parseRegistry, tok, total, utf8Len, warnAt } from '../src/sessions'
import { appOf, groupApps, parseMeminfo, parsePsTree, parseRam, parseSwap, parseTopMem, parseVmStat, pressureName, shownName, size } from '../src/machine'
import type { Beacon, RegistryEntry, SessionRow, Tokens } from '../types'

const line = (o: object) => `${JSON.stringify(o)}\n`
const asst = (id: string, usage: object, model = 'claude-opus-5-5', at = '2026-12-02T09:50:00.000Z') =>
  line({ type: 'assistant', timestamp: at, message: { id, model, role: 'assistant', usage } })
const toks = (input: number, output: number, cacheRead: number, cacheWrite: number): Tokens => ({ input, output, cacheRead, cacheWrite })

test('utf8Len counts the bytes a text takes in UTF-8', () => {
  expect(utf8Len('abc\n')).toBe(4)
  expect(utf8Len('é')).toBe(2)
  expect(utf8Len('✱')).toBe(3)
  expect(utf8Len('😀')).toBe(4)
})

test('countLines counts each response once and stops at the last whole line', () => {
  const u = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 }
  const whole =
    asst('m1', u) +
    asst('m1', u) + // one response is written as one line per content block
    line({ type: 'user', message: { role: 'user', content: 'a prompt that says "usage" and "assistant"' } }) +
    line({ type: 'ai-title', aiTitle: 'Sessions tab ✱', sessionId: 's' }) +
    asst('m2', { input_tokens: 1, output_tokens: 2 }) +
    asst('m3', { input_tokens: 0, output_tokens: 0 }, '<synthetic>')
  const { cur, used } = countLines(`${whole}{"type":"assistant","message":{"id":"m4"`, FRESH)
  expect(cur.tokens).toEqual(toks(11, 7, 100, 20))
  expect(cur.title).toBe('Sessions tab ✱')
  expect(cur.model).toBe('claude-opus-5-5')
  expect(cur.lastAt).toBe(Date.parse('2026-12-02T09:50:00.000Z'))
  expect(used).toBe(utf8Len(whole))
  // the next read starts at the line still being written; a repeat of the last response there counts nothing
  const next = countLines(asst('m3', { input_tokens: 9, output_tokens: 9 }, '<synthetic>'), cur)
  expect(next.cur.tokens).toEqual(cur.tokens)
  expect(countLines('no newline yet', cur)).toEqual({ cur, used: 0 })
})

test('newlineAt finds the first newline byte of a base64 read', () => {
  expect(newlineAt('YWJjCmRlZg==')).toBe(3) // abc\ndef
  expect(newlineAt('CmFiYw==')).toBe(0) // \nabc
  expect(newlineAt('YQpiYw==')).toBe(1) // a\nbc
  expect(newlineAt('YWIKYw==')).toBe(2) // ab\nc
  expect(newlineAt('YWJjZAo=')).toBe(4) // abcd\n
  expect(newlineAt('YWJjZGVm')).toBe(-1) // abcdef
  expect(b64Bytes('YWJjZAo=')).toBe(5)
  expect(b64Bytes('eHh4eHh4eHh4eA==')).toBe(10)
})

test('the files the tab reads are parsed defensively', () => {
  expect(parseRegistry('{"pid":12,"sessionId":"abc","name":"wa-72","cwd":"/x","status":"busy","startedAt":5,"updatedAt":6,"kind":"interactive","extra":1}')).toEqual({
    pid: 12,
    sessionId: 'abc',
    name: 'wa-72',
    cwd: '/x',
    status: 'busy',
    startedAt: 5,
    updatedAt: 6,
    kind: 'interactive',
  })
  expect(parseRegistry('not json')).toBeNull()
  expect(parseRegistry('{"pid":"12","sessionId":"abc"}')).toBeNull()
  expect(parseCtx('{"pct": 24.0, "tokens": 238604, "size": 1000000, "at": 1796188042, "name": "x"}')).toEqual({ pct: 24, tokens: 238604, window: 1000000, at: 1796188042000 })
  expect(parseCtx('{"tokens": 5}')).toBeNull()
  expect(parseBeacon('{"v":2,"id":"x","updatedAt":1}')).toBeNull()
  expect(parseBeacon('{"v":1,"id":"x","updatedAt":1,"limits":[{"kind":"seven_day"}],"tokens":{"input":"many"}}')).toMatchObject({ limits: [], tokens: toks(0, 0, 0, 0) })
  expect([...parsePs('  21950 claude\n16331 claude\n 4242 zsh\n')]).toEqual([21950, 16331])
})

test('numbers read short', () => {
  expect(tok(950)).toBe('950')
  expect(tok(238_604)).toBe('239k')
  expect(tok(1_000_000)).toBe('1M')
  expect(tok(14_230_000)).toBe('14.2M')
  expect(tok(1_400_000_000)).toBe('1.4B')
  expect(ago(45_000)).toBe('45s')
  expect(ago(12 * 60_000)).toBe('12m')
  expect(ago(185 * 60_000)).toBe('3h 5m')
  expect(ago(4 * DAY)).toBe('4d')
  expect(warnAt(1_000_000)).toBe(40)
  expect(warnAt(200_000)).toBe(70)
  expect(warnAt(null)).toBe(70)
})

const NOW = 10 * DAY
const reg = (pid: number, id: string, status: string, name: string): RegistryEntry => ({
  pid,
  sessionId: id,
  name,
  cwd: `/w/${name}`,
  status,
  startedAt: NOW - 3_600_000,
  updatedAt: NOW - 60_000,
  kind: 'interactive',
})
const beacon = (id: string, over: Partial<Beacon> = {}): Beacon => ({
  v: 1,
  id,
  name: null,
  title: null,
  cwd: '',
  model: 'claude-opus-5-5',
  isInteractive: true,
  status: 'idle',
  startedAt: NOW - 7_200_000,
  updatedAt: NOW - 10_000,
  endedAt: null,
  context: { tokens: 400_000, window: 1_000_000, pct: 40 },
  costUsd: null,
  limits: [],
  limitsAt: null,
  tokens: toks(1, 2, 3, 4),
  agentTokens: toks(0, 0, 10, 0),
  isCounted: true,
  lastAt: NOW - 20_000,
  ...over,
})

test('buildView lists live sessions busy first, keeps the ended ones a week, and takes each limit from its freshest reading', () => {
  const view = buildView({
    now: NOW,
    registry: [reg(1, 'aaa', 'idle', 'eve-9a'), reg(2, 'bbb', 'busy', 'wa-72'), reg(3, 'ccc', 'busy', 'gone'), reg(4, 'me', 'busy', 'agentic-workflow-b7'), reg(5, 'ddd', 'idle', 'ai-system-c1')],
    alive: new Set([1, 2, 4, 5]),
    beacons: [
      beacon('aaa', { limits: [{ kind: 'seven_day', percentUsed: 41, resetsAt: null }], limitsAt: NOW - 5_000 }),
      beacon('ddd', { status: 'waiting', updatedAt: NOW - 2_000 }),
      beacon('old', { name: 'quoting-system-34', endedAt: NOW - 2 * DAY, updatedAt: NOW - 2 * DAY }),
      beacon('older', { endedAt: NOW - 9 * DAY, updatedAt: NOW - 9 * DAY }),
      beacon('stale', { updatedAt: NOW - 3 * DAY }), // stopped without a last word
    ],
    ctx: { bbb: { pct: 12, tokens: 120_000, window: 1_000_000, at: NOW - 1_000 } },
    self: {
      id: 'me',
      name: null,
      cwd: '/w/agentic-workflow-b7',
      status: 'busy',
      context: { tokens: 238_000, window: 1_000_000, pct: 24 },
      limits: [
        { kind: 'seven_day', percentUsed: 39, resetsAt: null },
        { kind: 'five_hour', percentUsed: 12, resetsAt: null },
      ],
      limitsAt: NOW - 60_000,
      costUsd: 1.5,
      count: { tokens: toks(5, 5, 0, 0), agentTokens: toks(0, 0, 0, 0), isCounted: true, model: 'claude-opus-5-5', title: 'Sessions tab', lastAt: NOW - 1_000 },
    },
  })
  expect(view.live.map(r => r.name)).toEqual(['agentic-workflow-b7', 'wa-72', 'ai-system-c1', 'eve-9a'])
  const [me, wa, waiting, eve] = view.live as [SessionRow, SessionRow, SessionRow, SessionRow]
  expect(me).toMatchObject({ isSelf: true, title: 'Sessions tab', context: { pct: 24 }, costUsd: 1.5 })
  expect(total(me.tokens as Tokens)).toBe(10)
  expect(wa).toMatchObject({ isSelf: false, context: { pct: 12 }, tokens: null })
  expect(waiting.status).toBe('waiting')
  expect(total(eve.tokens as Tokens)).toBe(20)
  expect(view.ended.map(r => r.name)).toEqual(['quoting-system-34', 'stale'])
  expect(view.ended[0]?.context).toBeNull()
  expect(view.limits).toEqual([
    { kind: 'seven_day', percentUsed: 41, resetsAt: null },
    { kind: 'five_hour', percentUsed: 12, resetsAt: null },
  ])
})

test('a session row reads tokens first, then model, context and age', () => {
  const row = { ...buildView({ now: NOW, registry: [reg(1, 'aaa', 'idle', 'eve-9a')], alive: null, beacons: [beacon('aaa')], ctx: {}, self: { id: 'x', name: null, cwd: '', status: 'idle', context: null, limits: [], limitsAt: null, costUsd: null, count: null } }).live[0] } as SessionRow
  expect(sessionDetail(row, NOW)).toBe('20 tokens (agents 10) · opus-5-5 · ctx 400k of 1M · idle 20s')
  expect(sessionDetail({ ...row, isCounted: false, tokens: null }, NOW)).toBe('tokens: no count yet · opus-5-5 · ctx 400k of 1M · idle 20s')
})

// ── the whole path on a pretend machine: two sessions, one ended, one known only to the status line ───────────────
const HOME = '/home/t'
const CFG = `${HOME}/.claude`
const MAIN = `${CFG}/projects/p/self-id.jsonl`
const AGENT = `${CFG}/projects/p/self-id/subagents/agent-a1.jsonl`
const T0 = Date.parse('2030-01-01T00:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const AT = iso(T0 - 600_000) // this session's last response, ten minutes ago

// what `ps -A -o pid=,ppid=,rss=,comm=` prints: Chrome with a helper, Terminal with two shells, two Claude Code
// sessions (one started by its plain name, one by its versioned path) with a node server and a Python script under
// the first, a virtual machine and a Python job started by launchd
const PY = '/opt/homebrew/Cellar/python@3.12/3.12.4/Frameworks/Python.framework/Versions/3.12/Resources/Python.app/Contents/MacOS/Python'
const PS_TREE = [
  '    1     0  11360 /sbin/launchd',
  '  500     1  40000 /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer',
  '  600     1  90000 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '  601   600  50000 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/1/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)',
  '  700     1   5000 /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
  '  701   700   1000 /usr/bin/login',
  '  702   701   2000 -zsh',
  '  101   702 300000 claude',
  '  110   101  60000 /opt/homebrew/bin/node',
  `  111   101  30000 ${PY}`,
  '  703   701   2000 -zsh',
  '  202   703 200000 /Users/x/.local/share/claude/versions/2.1.334',
  '  800     1   9000 /System/Library/Frameworks/Virtualization.framework/Versions/A/XPCServices/com.apple.Virtualization.VirtualMachine.xpc/Contents/MacOS/com.apple.Virtualization.VirtualMachine',
  `  900     1   4000 ${PY}`,
  '',
].join('\n')
// what `top -l 1 -stats pid,mem` prints after its header
const TOP = [
  'Processes: 14 total, 2 running, 12 sleeping, 900 threads',
  'PhysMem: 15G used (2400M wired, 3600M compressor), 300M unused.',
  '',
  'PID    MEM',
  '800    5706M',
  '101    2048M',
  '601    2048M',
  '202    1536M',
  '600    1024M+',
  '500    690M',
  '110    512M',
  '900    300M',
  '111    256M',
  '700    100M',
  '1      12M',
  '702    2M',
  '703    2M',
  '701    1024K',
  '',
].join('\n')
const VM_STAT = [
  'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
  'Pages free:                                     4072.',
  'Pages active:                                 304544.',
  'Pages wired down:                             167789.',
  'Pages purgeable:                                2942.',
  '"Translation faults":                    23581095124.',
  'Anonymous pages:                              488681.',
  'Pages stored in compressor:                  1437817.',
  'Pages occupied by compressor:                 227395.',
  '',
].join('\n')
const SYSCTL: Record<string, string> = {
  'hw.memsize': '17179869184',
  'kern.memorystatus_vm_pressure_level': '2',
  'vm.swapusage': 'total = 10240.00M  used = 8814.06M  free = 1425.94M  (encrypted)',
}
const MiB = 1024 ** 2

test('RAM readings are parsed from what macOS and Linux print', () => {
  const procs = parsePsTree(PS_TREE)
  expect(procs.size).toBe(14)
  expect(procs.get(601)).toEqual({ pid: 601, ppid: 600, rss: 50000 * 1024, path: expect.stringContaining('Google Chrome Helper (Renderer).app') })
  const mem = parseTopMem(TOP)
  expect(mem.get(800)).toBe(5706 * MiB)
  expect(mem.get(600)).toBe(1024 * MiB) // the trend mark after the number is left out
  expect(mem.get(701)).toBe(1024 * 1024)
  expect(mem.has(14)).toBe(false) // the header's numbers are no rows
  expect(parseVmStat(VM_STAT)).toBe((488681 - 2942 + 167789 + 227395) * 16384)
  expect(parseVmStat('nothing here')).toBeNull()
  expect(parseSwap(SYSCTL['vm.swapusage'] as string)).toBe(8814.06 * MiB)
  expect(parseSwap('')).toBeNull()
  expect(parseMeminfo('MemTotal:       16000000 kB\nMemAvailable:    4000000 kB\nSwapTotal:       2000000 kB\nSwapFree:        1500000 kB\n')).toEqual({
    total: 16000000 * 1024,
    used: 12000000 * 1024,
    swap: 500000 * 1024,
  })
  expect(parseMeminfo('MemTotal: 1 kB\n')).toBeNull()
  expect([1, 2, 4, null].map(pressureName)).toEqual(['normal', 'warning', 'critical', null])
})

test('each process counts for its app, and helpers and child processes count with it', () => {
  expect(appOf('/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper')).toBe('Google Chrome')
  expect(appOf('/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder')).toBe('Finder')
  expect(appOf(PY)).toBeNull() // Python's launcher sits in a framework: the process counts for whoever started it
  expect(appOf('claude')).toBe('Claude Code')
  expect(appOf('/Users/x/.local/share/claude/versions/2.1.334')).toBe('Claude Code')
  expect(appOf('/usr/bin/login')).toBeNull()

  const apps = groupApps(parsePsTree(PS_TREE), parseTopMem(TOP))
  expect(apps.map(a => [shownName(a.name), size(a.bytes), a.procs, a.sessions])).toEqual([
    ['Virtual machine', '5.6 GB', 1, 0],
    ['Claude Code', '4.3 GB', 4, 2], // both sessions, their node server and the Python script one of them runs
    ['Google Chrome', '3.0 GB', 2, 0],
    ['WindowServer', '690 MB', 1, 0],
    ['Python', '300 MB', 1, 0], // only the job launchd started
    ['Terminal', '105 MB', 4, 0], // its shells and their login, not the sessions inside them
    ['launchd', '12 MB', 1, 0],
  ])
  // without top, the resident sizes stand in
  expect(groupApps(parsePsTree(PS_TREE), null).find(a => a.name === 'Google Chrome')?.bytes).toBe(140000 * 1024)
})

test('sizes fit the percent column, and a shared reading is checked before use', () => {
  expect([0, 999 * MiB, 1000 * MiB, 6.3 * 1024 * MiB, 9.96 * 1024 * MiB, 460 * 1024 * MiB].map(size)).toEqual(['0 MB', '999 MB', '1.0 GB', '6.3 GB', '10 GB', '460 GB'])
  expect(shownName('Claude')).toBe('Claude desktop')
  expect(shownName('Claude Code')).toBe('Claude Code')
  const old = { total: 1, used: 1, apps: [{ name: 'X', bytes: 1, procs: 1, sessions: 0 }, { name: 'bad' }], at: 5, metric: 'footprint' }
  expect(parseRam(JSON.stringify(old))).toEqual({ total: 1, used: 1, pressure: null, swap: null, apps: [{ name: 'X', bytes: 1, procs: 1, sessions: 0 }], at: 5, metric: 'footprint' })
  expect(parseRam('{"at": 5}')).toBeNull()
  expect(parseRam('not json')).toBeNull()
})

function machine(on: Parameters<TestBody>[1], files: Record<string, string>, alive: number[]) {
  const disk = new Map(Object.entries(files))
  const reads: string[] = []
  const writes: { path: string; text: string }[] = []
  const missing = (path: string) => new Error(`ENOENT: no such file, ${path}`)
  on('fs.read', (_$, e) => {
    reads.push(e.path)
    const text = disk.get(e.path)
    if (text === undefined) throw missing(e.path)
    const start = e.offset ?? 0
    return { value: text.slice(start, e.length === undefined ? undefined : start + e.length) }
  })
  on('fs.list', (_$, e) => {
    const kids = new Map<string, { kind: 'file' | 'dir'; size: number }>()
    for (const [path, text] of disk) {
      if (!path.startsWith(`${e.path}/`)) continue
      const rest = path.slice(e.path.length + 1)
      kids.set(rest.split('/')[0] as string, rest.includes('/') ? { kind: 'dir', size: 0 } : { kind: 'file', size: text.length })
    }
    if (kids.size === 0) throw missing(e.path)
    return { value: [...kids].map(([name, k]) => ({ name, kind: k.kind, size: k.size, mtimeMs: T0, isLink: false })) }
  })
  on('fs.stat', (_$, e) => {
    const text = disk.get(e.path)
    if (text === undefined) throw missing(e.path)
    return { value: { kind: 'file', size: text.length, mtimeMs: T0 } as never }
  })
  on('fs.write', (_$, e) => {
    writes.push({ path: e.path, text: e.text })
    disk.set(e.path, e.text)
    return { value: undefined }
  })
  on('fs.remove', (_$, e) => {
    disk.delete(e.path)
    return { value: undefined }
  })
  const runs: string[] = []
  on('process.run', (_$, e) => {
    runs.push(e.argv.join(' '))
    const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '' } as never })
    if (e.argv[0] === 'ps' && e.argv[1] === '-A') return out(PS_TREE)
    if (e.argv[0] === 'ps') return out(`${alive.map(p => `${p} claude`).join('\n')}\n`)
    if (e.argv[0] === 'sysctl') {
      const value = SYSCTL[e.argv[2] ?? '']
      return value === undefined ? out('', 1) : out(`${value}\n`)
    }
    if (e.argv[0] === 'vm_stat') return out(VM_STAT)
    if (e.argv[0] === 'top') return out(TOP)
    if (e.argv[0] === 'df') return out('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1 1000000000 400000000 600000000 40% /\n')
    if (e.argv[0] === 'hostname') return out('mac\n')
    return out('', 1)
  })
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('session.id', () => ({ value: 'self-id' }))
  on('session.info', () => ({ value: { transcriptPath: MAIN, state: { status: 'busy' } } as never }))
  on('session.usage', () => ({
    value: {
      startedAt: T0 - 3_600_000,
      context: { tokens: 238_000, window: 1_000_000, percent: 24 },
      rateLimits: [
        { kind: 'seven_day', percentUsed: 39, resetsAt: iso(T0 + 3 * DAY) },
        { kind: 'five_hour', percentUsed: 12, resetsAt: iso(T0 + 2 * 3_600_000) },
      ],
      cost: { usd: 1.5 },
    } as never,
  }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.cwd', () => ({ value: '/w/agentic workflow' }))
  on('command.register', (_$, e) => ({ value: { command: e.name } as never }))
  on('ui.open', () => ({ value: { isPlaced: true } as never }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }) as never)
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  return { reads, writes, runs }
}

const FILES: Record<string, string> = {
  [`${CFG}/side-mods/mods-on.json`]: '{"on":true}\n',
  [`${CFG}/sessions/101.json`]: JSON.stringify({ pid: 101, sessionId: 'self-id', name: 'agentic-workflow-b7', cwd: '/w/agentic workflow', status: 'busy', startedAt: T0 - 3_600_000, updatedAt: T0, kind: 'interactive' }),
  [`${CFG}/sessions/101.abc123.key`]: 'not for reading',
  [`${CFG}/sessions/202.json`]: JSON.stringify({ pid: 202, sessionId: 'other-id', name: 'wa-72', cwd: '/w/wa', status: 'idle', startedAt: T0 - 9_000_000, updatedAt: T0 - 600_000, kind: 'interactive' }),
  [`${CFG}/sessions/303.json`]: JSON.stringify({ pid: 303, sessionId: 'gone-id', name: 'gone-1', cwd: '/w/gone', status: 'busy', startedAt: T0 - 9_000_000, updatedAt: T0 - 600_000 }),
  [`${CFG}/sessions/404.json`]: JSON.stringify({ pid: 404, sessionId: 'ctx-id', name: 'eve-9a', cwd: '/w/eve', status: 'idle', startedAt: T0 - 9_000_000, updatedAt: T0 - 600_000 }),
  [`${CFG}/.ctx/ctx-id.json`]: JSON.stringify({ pct: 61, tokens: 122_000, size: 200_000, at: T0 / 1000 - 10, name: 'eve-9a' }),
  [`${CFG}/side-mods/sessions/other-id.json`]: JSON.stringify(
    beacon('other-id', {
      name: 'wa-72',
      title: 'Template send fix',
      updatedAt: T0 - 5_000,
      context: { tokens: 550_000, window: 1_000_000, pct: 55 },
      tokens: toks(1_000_000, 20_000, 5_000_000, 300_000),
      agentTokens: toks(0, 0, 0, 0),
      limits: [{ kind: 'seven_day', percentUsed: 41, resetsAt: iso(T0 + 3 * DAY) }],
      limitsAt: T0 - 2_000,
    }),
  ),
  [`${CFG}/side-mods/sessions/old-id.json`]: JSON.stringify(beacon('old-id', { name: 'quoting-system-34', endedAt: T0 - 2 * DAY, updatedAt: T0 - 2 * DAY, tokens: toks(0, 0, 12_000_000, 0), agentTokens: toks(0, 0, 0, 0) })),
  [MAIN]:
    line({ type: 'user', message: { role: 'user', content: 'hi' }, timestamp: iso(T0 - 660_000) }) +
    asst('m1', { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 }, 'claude-opus-5-5', AT) +
    asst('m1', { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 }, 'claude-opus-5-5', AT) +
    line({ type: 'ai-title', aiTitle: 'Sessions tab', sessionId: 'self-id' }) +
    asst('m2', { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 }, 'claude-opus-5-5', AT),
  [AGENT]: asst('a-m1', { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 90, cache_creation_input_tokens: 0 }, 'claude-haiku-5-5', AT),
}

const lastBeacon = (writes: { path: string; text: string }[], id: string) => {
  const mine = writes.filter(w => w.path === `${CFG}/side-mods/sessions/${id}.json`)
  return mine.length > 0 ? (JSON.parse((mine[mine.length - 1] as { text: string }).text) as Beacon) : undefined
}

test('every session writes its own count, and the Sessions tab shows them all with the plan limits', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  const { reads, writes, runs } = machine(on, FILES, [101, 202, 404])

  await $.session.start({ cwd: '/w/agentic workflow', surface: 'terminal', isInteractive: true })
  await clock.settle()
  await clock.advance(31_000) // the heartbeat writes again, now with the limits the start read

  const mine = lastBeacon(writes, 'self-id')
  expect(mine).toMatchObject({ name: 'agentic-workflow-b7', title: 'Sessions tab', status: 'busy', isCounted: true, endedAt: null, context: { pct: 24, window: 1_000_000 } })
  expect(mine?.tokens).toEqual(toks(110, 55, 3000, 200))
  expect(mine?.agentTokens).toEqual(toks(7, 3, 90, 0))
  expect(mine?.limits.map(l => l.kind)).toEqual(['seven_day', 'five_hour'])
  // Claude Code's key files sit beside its session list and are never opened
  expect(reads.some(path => path.endsWith('.key'))).toBe(false)

  const shown = await $.command.run({ command: 'sessions', args: '', origin: { kind: 'human' }, presentation: { isFullscreen: false } } as never)
  expect(shown.text).toMatch(/Sessions tab shown/)
  await clock.settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const tab = await $.ui.mount({ plugin: 'mission-control', surface, component: 'Pane', requestId: 'mc-sessions', props: { bodyColumns: 100, scroll: { offset: 0, bodyRows: 40 } } } as never)
    const has = async (text: RegExp) => (await tab.find({ type: 'Text', text })) !== undefined
    expect(await has(/3 live/)).toBe(true)
    expect(await has(/weekly limit · resets in 3d/)).toBe(true) // 41 %, from wa-72's fresher reading
    expect(await has(/41 %/)).toBe(true)
    expect(await has(/5-hour limit · resets in 1h 59m/)).toBe(true)
    expect(await has(/agentic-workflow-b7 \(this\)/)).toBe(true)
    expect(await has(/3k tokens \(agents 100\) · opus-5-5 · ctx 238k of 1M/)).toBe(true)
    expect(await has(/6\.3M tokens · opus-5-5 · ctx 550k of 1M/)).toBe(true)
    expect(await has(/tokens: no count yet · ctx 122k of 200k/)).toBe(true)
    expect(await has(/gone-1/)).toBe(false) // its process is gone and it left no file
    expect(await has(/quoting-system-34/)).toBe(true)
    expect(await has(/12M tokens · 2d ago/)).toBe(true)
    // RAM per app and the disk, under the plan limits
    expect(await has(/memory pressure warning/)).toBe(true)
    expect(await has(/RAM · 13\.4 of 16 GB · swap 8\.6 GB/)).toBe(true)
    expect(await has(/84 %/)).toBe(true)
    expect(await has(/Virtual machine/)).toBe(true)
    expect(await has(/Claude Code · 2 sessions/)).toBe(true)
    expect(await has(/4\.3 GB/)).toBe(true)
    expect(await has(/300 MB/)).toBe(true)
    expect(await has(/launchd/)).toBe(false) // six apps at most
    expect(await has(/Disk · 572 GB free of 954 GB/)).toBe(true)
    expect(await has(/40 %/)).toBe(true)
    expect(await has(/app RAM = Activity Monitor's Memory column/)).toBe(true)
    await tab.unmount()
  }
  // one reading, written for the other sessions, and not taken again within 15 seconds
  expect(writes.some(w => w.path === `${CFG}/side-mods/machine.json`)).toBe(true)
  await $.command.run({ command: 'sessions', args: '', origin: { kind: 'human' }, presentation: { isFullscreen: false } } as never)
  await $.command.run({ command: 'sessions', args: '', origin: { kind: 'human' }, presentation: { isFullscreen: false } } as never)
  await clock.settle()
  expect(runs.filter(r => r.startsWith('top ')).length).toBe(1)
  await clock.advance(16_000)
  await $.command.run({ command: 'sessions', args: '', origin: { kind: 'human' }, presentation: { isFullscreen: false } } as never)
  await clock.settle()
  expect(runs.filter(r => r.startsWith('top ')).length).toBe(2)

  // a /clear ends this session's id: its file gets the last count and moves to Ended in every tab
  await $.session.end({ reason: 'clear', sessionId: 'self-id', resume: {} as never })
  expect(lastBeacon(writes, 'self-id')).toMatchObject({ status: 'ended', tokens: toks(110, 55, 3000, 200) })
  expect(lastBeacon(writes, 'self-id')?.endedAt).toBeGreaterThan(T0)
})

test('a headless run writes no status file', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  const { writes } = machine(on, FILES, [101, 202])
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: false })
  await clock.advance(31_000)
  expect(writes.some(w => w.path.includes('/side-mods/sessions/'))).toBe(false)
})
