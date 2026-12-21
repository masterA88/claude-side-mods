// RAM per app for the Sessions tab: reading what `ps`, `top`, `vm_stat` and /proc/meminfo print, and adding the
// processes up by the app they belong to. Kept apart from the engine so the tests can drive it.

import type { AppMem, RamReading } from '../types'

export type Proc = { pid: number; ppid: number; rss: number; path: string }

export const CLAUDE_CODE = 'Claude Code'

const UNIT: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }

// `ps -A -o pid=,ppid=,rss=,comm=`: every process with its parent, its resident size in KiB and its program's path
export const parsePsTree = (stdout: string) => {
  const procs = new Map<number, Proc>()
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
    if (m) procs.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]) * 1024, path: m[4] ?? '' })
  }
  return procs
}

// `top -l 1 -stats pid,mem`: the MEM column, the memory figure Activity Monitor shows (compressed memory included)
export const parseTopMem = (stdout: string) => {
  const mem = new Map<number, number>()
  let isTable = false
  for (const line of stdout.split('\n')) {
    if (/^\s*PID\s+MEM\b/.test(line)) {
      isTable = true
      continue
    }
    if (!isTable) continue
    const m = /^\s*(\d+)\s+([\d.]+)([BKMGT])[+-]?\s*$/.exec(line)
    if (m) mem.set(Number(m[1]), Number(m[2]) * (UNIT[m[3] ?? 'B'] ?? 1))
  }
  return mem
}

// `vm_stat`: memory in use as Activity Monitor counts it, app memory plus wired plus compressed
export const parseVmStat = (stdout: string) => {
  const page = Number(/page size of (\d+) bytes/.exec(stdout)?.[1] ?? 0)
  const pages = (label: string) => {
    const m = new RegExp(`^${label}:\\s+(\\d+)\\.`, 'm').exec(stdout)
    return m ? Number(m[1]) : null
  }
  const anonymous = pages('Anonymous pages')
  const purgeable = pages('Pages purgeable') ?? 0
  const wired = pages('Pages wired down')
  const compressed = pages('Pages occupied by compressor') ?? 0
  if (!page || anonymous === null || wired === null) return null
  return (Math.max(0, anonymous - purgeable) + wired + compressed) * page
}

// `sysctl -n vm.swapusage`: "total = 10240.00M  used = 8814.06M  free = 1425.94M  (encrypted)"
export const parseSwap = (stdout: string) => {
  const m = /used = ([\d.]+)([BKMGT])/.exec(stdout)
  return m ? Number(m[1]) * (UNIT[m[2] ?? 'B'] ?? 1) : null
}

// /proc/meminfo on Linux: the total, what is in use (all but what the kernel can hand out) and the swap in use
export const parseMeminfo = (text: string) => {
  const kib = (label: string) => {
    const m = new RegExp(`^${label}:\\s+(\\d+) kB`, 'm').exec(text)
    return m ? Number(m[1]) * 1024 : null
  }
  const total = kib('MemTotal')
  const available = kib('MemAvailable')
  const swapTotal = kib('SwapTotal')
  const swapFree = kib('SwapFree')
  if (total === null || available === null) return null
  return { total, used: total - available, swap: swapTotal === null || swapFree === null ? null : swapTotal - swapFree }
}

// kern.memorystatus_vm_pressure_level: 1, 2 or 4, the green, yellow and red of Activity Monitor's pressure graph
export const pressureName = (level: number | null) => (level === null ? null : level >= 4 ? 'critical' : level >= 2 ? 'warning' : 'normal')

const base = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const isClaudeCli = (path: string) => base(path) === 'claude' || path.includes('/.local/share/claude/versions/')

// the app a program belongs to by its path: the outermost .app bundle, or Claude Code for the claude CLI. An .app
// inside a framework, such as Python's own launcher, is no app of its own: such a process counts for its parent.
export const appOf = (path: string): string | null => {
  const at = path.indexOf('.app/')
  const end = at >= 0 ? at : path.endsWith('.app') ? path.length - 4 : -1
  if (end >= 0) {
    const head = path.slice(0, end)
    if (!head.includes('.framework/')) return base(head) || null
  }
  return isClaudeCli(path) ? CLAUDE_CODE : null
}

// a program that is no app's: its own name, without Apple's reverse-domain prefix
const plainName = (path: string) => base(path).replace(/^com\.apple\./, '') || path

// Adds every process up under its app. A process that belongs to no app by its own path counts for the nearest
// parent that does, so the servers and scripts a Claude session starts count as Claude Code, and a shell in
// Terminal as Terminal. `mem` is the footprint by pid where `top` gave one, else the resident size is used.
export const groupApps = (procs: Map<number, Proc>, mem: Map<number, number> | null): AppMem[] => {
  const owner = new Map<number, string | null>()
  const ownerOf = (pid: number): string | null => {
    const chain: number[] = []
    let found: string | null = null
    let at: number | undefined = pid
    while (at !== undefined && chain.length < 64) {
      if (owner.has(at)) {
        found = owner.get(at) ?? null
        break
      }
      const p = procs.get(at)
      if (!p) break
      chain.push(at)
      const app = appOf(p.path)
      if (app) {
        found = app
        break
      }
      at = p.ppid > 1 && p.ppid !== at ? p.ppid : undefined
    }
    for (const c of chain) owner.set(c, found)
    return found
  }
  const apps = new Map<string, AppMem>()
  for (const p of procs.values()) {
    const name = ownerOf(p.pid) ?? plainName(p.path)
    const app = apps.get(name) ?? { name, bytes: 0, procs: 0, sessions: 0 }
    app.bytes += mem ? (mem.get(p.pid) ?? 0) : p.rss
    app.procs += 1
    if (isClaudeCli(p.path)) app.sessions += 1
    apps.set(name, app)
  }
  return [...apps.values()].sort((a, b) => b.bytes - a.bytes)
}

// 6.3 GB, 12 GB, 820 MB: six characters at most, so a size fits the column the percentages use
export const size = (bytes: number) => {
  if (bytes >= 1000 * 1024 ** 2) {
    const gb = bytes / 1024 ** 3
    return gb >= 9.95 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`
  }
  return `${Math.max(0, Math.round(bytes / 1024 ** 2))} MB`
}

// shown names for programs whose own names say little or mislead
const SHOWN: [RegExp, string][] = [
  [/Virtualization\.VirtualMachine/, 'Virtual machine'],
  [/^Claude$/, 'Claude desktop'],
]
export const shownName = (name: string) => SHOWN.find(([re]) => re.test(name))?.[1] ?? name

// the reading another session shared; anything that does not read as one is left out
export const parseRam = (text: string): RamReading | null => {
  try {
    const d = JSON.parse(text) as Record<string, unknown>
    const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
    if (!isNum(d.at) || !Array.isArray(d.apps) || (d.metric !== 'footprint' && d.metric !== 'resident')) return null
    const apps = d.apps.filter(
      (a): a is AppMem => !!a && typeof a === 'object' && typeof (a as AppMem).name === 'string' && isNum((a as AppMem).bytes) && isNum((a as AppMem).procs) && isNum((a as AppMem).sessions),
    )
    const num = (v: unknown) => (isNum(v) ? v : null)
    return { total: num(d.total), used: num(d.used), pressure: num(d.pressure), swap: num(d.swap), apps, at: d.at, metric: d.metric }
  } catch {
    return null
  }
}
