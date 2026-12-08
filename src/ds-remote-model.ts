/**
 * `ds-harness-remote` 侧栏远程主机分区与内置远端会话视图的纯前端模型。
 *
 * 零 React / DOM / 宿主依赖，可直接被 `node --test` 单测验证。
 */

import type { DsRemoteHostSummary } from './ds-remote-bridge.js'
import type { IconName } from './icons.js'
import type { Translate } from './locales.js'
import { indexRunningSubagentDescendants } from './tree-model.js'
import type { ProjectNode, RecentRemoteSessionInput, SessionRow, WorktreeNode } from './types.js'

export type RemoteMenuTarget = { hostId: string } & (
  | { kind: 'host'; canSwitch: boolean; includeNonHarness: boolean }
  | { kind: 'project'; projectKey: string; workspaceId?: string; path?: string; title: string }
  | { kind: 'worktree'; backend: 'harness'; workspaceId?: string; path: string; title: string; isMain: boolean }
  | { kind: 'workspace'; backend: string; workspaceId?: string; path?: string; title: string; projectKey?: string }
  | { kind: 'session'; backend: string; sessionId: string; title: string; pinned?: boolean }
)

type RemoteActionFlags = NonNullable<DsRemoteHostSummary['actions']>
export type RemoteMenuCapabilities = Pick<DsRemoteHostSummary, 'connected' | 'tier' | 'actions'> & { connecting?: boolean; legacyRoutes?: boolean }
export type RemoteMenuAction = Exclude<keyof RemoteActionFlags, 'acpSessionCreate' | 'worktreeBranches' | 'workspaceUnarchive' | 'sessionUnarchive'>
  | 'connect' | 'disconnect' | 'refresh' | 'toggleBackends' | 'switchFull' | 'unpinHost'
  | 'copyPath' | 'copySessionId' | 'sessionUnpin' | 'restartRequired'

export interface RemoteMenuItem {
  id: RemoteMenuAction
  label: string
  icon: IconName
  danger?: boolean
}

export function buildRemoteMenuItems(target: RemoteMenuTarget, capabilities: RemoteMenuCapabilities, t: Translate): RemoteMenuItem[] {
  const items: RemoteMenuItem[] = []
  const add = (id: RemoteMenuAction, key: string, icon: IconName, danger = false) =>
    items.push({ id, label: t(key), icon, ...(danger ? { danger } : {}) })
  const allows = (action: keyof RemoteActionFlags) => capabilities.connected && capabilities.actions?.[action] === true
  const tier1 = capabilities.tier === 1
  switch (target.kind) {
    case 'host':
      if (capabilities.connected) {
        add('disconnect', 'dsRemote.disconnect', 'edit')
        add('refresh', 'dsRemote.refresh', 'refresh')
      } else if (capabilities.connecting) {
        add('disconnect', 'dsRemote.cancelConnection', 'edit')
      } else {
        add('connect', 'dsRemote.connect', 'plus')
      }
      add('toggleBackends', target.includeNonHarness ? 'dsRemote.hideBackends' : 'dsRemote.showBackends', 'folderOpen')
      if (target.canSwitch) add('switchFull', 'dsRemote.switchFull', 'panelLeft')
      add('unpinHost', 'dsRemote.unpinHost', 'trash', true)
      break
    case 'project':
      if (target.path?.trim()) add('copyPath', 'menu.copyPath', 'copy')
      if (tier1 && target.path && allows('worktreeBranches') && allows('worktreeCreate')) add('worktreeCreate', 'worktree.create', 'branch')
      if (target.workspaceId && allows('workspaceRename')) add('workspaceRename', 'dialog.renameWorkspace', 'edit')
      if (tier1 && allows('workspaceArchive')) add('workspaceArchive', 'menu.archiveWorkspace', 'archive')
      break
    case 'workspace':
    case 'worktree':
      if ((target.backend === 'harness' && (target.workspaceId || target.path) && allows('sessionCreate')) ||
        (target.backend === 'acp' && target.workspaceId && capabilities.actions?.acpSessionCreate === true)) {
        add('sessionCreate', 'menu.newSession', 'plus')
      }
      if (target.path?.trim()) add('copyPath', 'menu.copyPath', 'copy')
      if (target.backend === 'harness' && target.workspaceId && allows('workspaceRename')) add('workspaceRename', 'dialog.renameWorkspace', 'edit')
      if (tier1 && target.backend === 'harness') {
        if (target.kind === 'workspace' && target.projectKey && allows('workspaceArchive')) add('workspaceArchive', 'menu.archiveWorkspace', 'archive')
        if (target.kind === 'worktree' && !target.isMain && target.workspaceId && target.path && allows('worktreeRemove')) add('worktreeRemove', 'worktree.remove', 'trash', true)
      }
      break
    case 'session':
      if (!target.sessionId) break
      if (target.backend === 'harness') {
        if (allows('sessionPin')) add(target.pinned ? 'sessionUnpin' : 'sessionPin', target.pinned ? 'dsRemote.unpinSession' : 'dsRemote.pinSession', 'edit')
        if (allows('sessionRename')) add('sessionRename', 'menu.rename', 'edit')
        if (allows('sessionFork')) add('sessionFork', 'menu.fork', 'branch')
      }
      add('copySessionId', 'dsRemote.copySessionId', 'copy')
      if (target.backend === 'harness' && allows('sessionArchive')) add('sessionArchive', 'menu.archive', 'archive')
  }
  if (capabilities.legacyRoutes && (target.kind === 'project' || ('backend' in target && target.backend === 'harness'))) {
    add('restartRequired', 'dsRemote.restartActions', 'refresh')
  }
  return items
}

export const PINNED_REMOTE_HOSTS_KEY = 'dsh-worktree-groups:ds-remote-hosts:v1'
export const REMOTE_SESSION_BASE_LIMIT = 5
export const REMOTE_PANEL_KEY = 'ds-remote-session'
export const PENDING_REMOTE_WORKSPACE_KEY = 'dsh-remote:pending-workspace-selection'
export const DEFAULT_NEW_REMOTE_SESSION_TITLE = '新远端会话'

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export const REMOTE_UI_KEY = 'dsh-worktree-groups:ds-remote-ui:v1'
export type RemoteUiBackend = 'harness' | 'acp' | 'codex'
export interface RemoteUiNode {
  collapsed?: boolean
  expandLevel?: number
}
export interface RemoteUiHost {
  connectionIntent?: 'connect' | 'disconnect'
  collapsed?: boolean
  backends?: Partial<Record<RemoteUiBackend, { nodes: Record<string, RemoteUiNode> }>>
}
export interface RemoteUiState {
  version: 1
  hosts: Record<string, RemoteUiHost>
}

function uiRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function parseRemoteUiState(value: unknown): RemoteUiState {
  const data = uiRecord(value)
  const hosts = data?.['version'] === 1 ? uiRecord(data['hosts']) : undefined
  const entries: [string, RemoteUiHost][] = []
  for (const [hostId, rawHost] of Object.entries(hosts ?? {})) {
    const host = uiRecord(rawHost)
    if (!host || !hostId.trim()) continue
    const entry: RemoteUiHost = {}
    const intent = host['connectionIntent']
    if (intent === 'connect' || intent === 'disconnect') entry.connectionIntent = intent
    if (typeof host['collapsed'] === 'boolean') entry.collapsed = host['collapsed']
    const backends = uiRecord(host['backends'])
    for (const backend of ['harness', 'acp', 'codex'] as const) {
      const nodes = uiRecord(uiRecord(backends?.[backend])?.['nodes'])
      if (!nodes) continue
      const nodeEntries: [string, RemoteUiNode][] = []
      for (const [key, rawNode] of Object.entries(nodes)) {
        const node = uiRecord(rawNode)
        if (!node || !key.trim()) continue
        const { collapsed, expandLevel } = node
        nodeEntries.push([key, {
          ...(typeof collapsed === 'boolean' ? { collapsed } : {}),
          ...(typeof expandLevel === 'number' && Number.isSafeInteger(expandLevel) && expandLevel >= 0 ? { expandLevel } : {}),
        }])
      }
      entry.backends ??= {}
      entry.backends[backend] = { nodes: Object.fromEntries(nodeEntries) }
    }
    entries.push([hostId, entry])
  }
  return { version: 1, hosts: Object.fromEntries(entries) }
}

export function createRemoteUiStorage(storage?: StorageLike | null) {
  let state: RemoteUiState = { version: 1, hosts: {} }
  let storedRaw: string | null | undefined
  const read = () => {
    try {
      const raw = storage?.getItem(REMOTE_UI_KEY)
      if (raw !== storedRaw) {
        storedRaw = raw
        state = { version: 1, hosts: {} }
        if (raw) state = parseRemoteUiState(JSON.parse(raw))
      }
    } catch {
      // Keep the in-memory state when storage is denied.
    }
    return state
  }
  return {
    read,
    updateHost(hostId: string, update: (host: RemoteUiHost) => RemoteUiHost): RemoteUiState {
      const { hosts } = read()
      state = { version: 1, hosts: { ...hosts, [hostId]: update(Object.hasOwn(hosts, hostId) ? hosts[hostId]! : {}) } }
      try {
        if (storage) {
          const raw = JSON.stringify(state)
          storage.setItem(REMOTE_UI_KEY, raw)
          storedRaw = raw
        }
      } catch {
        // The current sidebar can still use its in-memory state.
      }
      return state
    },
  }
}

export interface PinnedRemoteHost {
  readonly hostId: string
  readonly name: string
  readonly platform?: string
  readonly collapsed: boolean
  readonly includeNonHarness: boolean
}

export interface RemoteWorkspaceItem {
  readonly backend: string
  readonly workspaceId: string
  readonly path: string
  readonly title: string
}

export interface RemoteSessionItem {
  readonly sessionId: string
  readonly title?: string
  readonly updatedAt?: number
  readonly lastActivityAt?: number
  readonly createdAt?: number
  readonly running?: boolean
  readonly status?: string
  readonly blank?: boolean
  readonly pinned?: boolean
  readonly pendingInteraction?: string
  readonly completed?: boolean
  readonly runningSubagents?: number
  readonly origin?: string
  readonly parentSessionId?: string
}

export interface RemoteSessionTarget {
  readonly hostId: string
  readonly hostName: string
  readonly backend: string
  readonly workspaceId: string
  readonly workspaceTitle: string
  readonly workspacePath: string
  readonly sessionId: string
  readonly sessionTitle: string
  readonly updatedAt?: number
  readonly running?: boolean
  readonly blank?: boolean
}

export interface RemoteChatMessage {
  readonly id: string
  readonly seq: number
  readonly role: 'user' | 'assistant' | 'tool' | 'system'
  readonly text: string
  readonly toolName?: string
  readonly truncated?: boolean
}

export function remoteWorkspaceKey(backend: string, workspaceId: string): string {
  return `${backend}:${workspaceId}`
}

function parsePinnedRemoteHosts(raw: string | null): PinnedRemoteHost[] {
  if (typeof raw !== 'string' || raw.trim() === '') return []
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) return []
  const out: PinnedRemoteHost[] = []
  const seen = new Set<string>()
  for (const item of parsed) {
    if (item === null || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const hostId = typeof rec['hostId'] === 'string' ? rec['hostId'].trim() : ''
    if (hostId === '' || seen.has(hostId)) continue
    seen.add(hostId)
    const name = typeof rec['name'] === 'string' && rec['name'].trim() !== '' ? rec['name'].trim() : hostId
    const platform = typeof rec['platform'] === 'string' ? rec['platform'] : undefined
    out.push({
      hostId,
      name,
      ...(platform !== undefined ? { platform } : {}),
      collapsed: rec['collapsed'] !== false,
      includeNonHarness: rec['includeNonHarness'] === true,
    })
  }
  return out
}

export function loadPinnedRemoteHosts(storage?: StorageLike | null): PinnedRemoteHost[] {
  try {
    return parsePinnedRemoteHosts(storage?.getItem(PINNED_REMOTE_HOSTS_KEY) ?? null)
  } catch {
    return []
  }
}

export function createPinnedRemoteHostsStorage(storage?: StorageLike | null) {
  let hosts: PinnedRemoteHost[] = []
  let storedRaw: string | null | undefined
  const read = () => {
    try {
      const raw = storage?.getItem(PINNED_REMOTE_HOSTS_KEY)
      if (raw !== undefined && raw !== storedRaw) {
        storedRaw = raw
        hosts = []
        hosts = parsePinnedRemoteHosts(raw)
      }
    } catch {
      // Keep in-memory edits if the browser denies storage access.
    }
    return hosts
  }
  return {
    read,
    update(updater: (hosts: PinnedRemoteHost[]) => PinnedRemoteHost[]): PinnedRemoteHost[] {
      hosts = updater(read())
      try {
        if (storage) {
          const raw = JSON.stringify(hosts)
          storage.setItem(PINNED_REMOTE_HOSTS_KEY, raw)
          storedRaw = raw
        }
      } catch {
        // The current sidebar can still use its in-memory state.
      }
      return hosts
    },
  }
}

export function savePinnedRemoteHosts(storage: StorageLike | null | undefined, hosts: readonly PinnedRemoteHost[]): void {
  if (storage === undefined || storage === null) return
  try {
    storage.setItem(PINNED_REMOTE_HOSTS_KEY, JSON.stringify(hosts))
  } catch {
    // 存储配额满或隐私模式静默退化
  }
}

export function pinRemoteHost(
  hosts: readonly PinnedRemoteHost[],
  input: { hostId: string; name: string; platform?: string },
): PinnedRemoteHost[] {
  const hostId = input.hostId.trim()
  if (hostId === '') return [...hosts]
  const name = input.name.trim() || hostId
  const idx = hosts.findIndex((h) => h.hostId === hostId)
  if (idx >= 0) {
    const existing = hosts[idx]!
    const next = [...hosts]
    next[idx] = {
      ...existing,
      name,
      ...(input.platform !== undefined ? { platform: input.platform } : {}),
    }
    return next
  }
  return [
    ...hosts,
    {
      hostId,
      name,
      ...(input.platform !== undefined ? { platform: input.platform } : {}),
      collapsed: true,
      includeNonHarness: false,
    },
  ]
}

export function unpinRemoteHost(hosts: readonly PinnedRemoteHost[], hostId: string): PinnedRemoteHost[] {
  return hosts.filter((h) => h.hostId !== hostId)
}

export function togglePinnedHostCollapsed(
  hosts: readonly PinnedRemoteHost[],
  hostId: string,
  forceCollapsed?: boolean,
): PinnedRemoteHost[] {
  return hosts.map((h) =>
    h.hostId === hostId ? { ...h, collapsed: forceCollapsed !== undefined ? forceCollapsed : !h.collapsed } : h,
  )
}

export function togglePinnedHostNonHarness(hosts: readonly PinnedRemoteHost[], hostId: string): PinnedRemoteHost[] {
  return hosts.map((h) => (h.hostId === hostId ? { ...h, includeNonHarness: !h.includeNonHarness } : h))
}

function bareRemoteSessionId(id: string): string {
  return id.startsWith('session-') ? id.slice('session-'.length) : id
}

function sameRemoteSessionId(a: string, b?: string): boolean {
  if (typeof b !== 'string' || b === '') return false
  return a === b || bareRemoteSessionId(a) === bareRemoteSessionId(b)
}

export function resolveRemoteSessionDisplayTitle(session: {
  readonly sessionId: string
  readonly title?: string
  readonly blank?: boolean
}, blankTitle = DEFAULT_NEW_REMOTE_SESSION_TITLE): string {
  const title = session.title?.trim()
  if (title && (title !== DEFAULT_NEW_REMOTE_SESSION_TITLE || session.blank !== true)) return title
  if (session.blank === true) return blankTitle
  return session.sessionId
}

export interface LiveRemoteSessionStatusEntry {
  readonly running?: boolean
  readonly pendingInteraction?: unknown
  readonly completionUnread?: boolean
}

export type LiveRemoteSessionStatusMap = ReadonlyMap<string, LiveRemoteSessionStatusEntry>

export type LiveRemoteProjectionsBySession = Readonly<
  Record<string, { readonly values?: Readonly<Record<string, unknown>> } | undefined>
>

function isRetainedLiveEntry(entry: Record<string, unknown>): boolean {
  const retainedBy = entry['retainedBy']
  if (retainedBy === null || typeof retainedBy !== 'object' || Array.isArray(retainedBy)) return false
  for (const v of Object.values(retainedBy as Record<string, unknown>)) {
    if (typeof v === 'number' && v > 0) return true
  }
  return false
}

/**
 * 宿主 ClientSessions.projectList() 为 subagentCatalog 中尚未打开（未进入 scopes）的子代理
 * 生成默认行时，会写入 `running: false` 且不带 `runningAuthoritative`。
 * 此类未打开子代理的 `running: false` 不能作为权威空闲态覆盖远端树快照中的 `running: true`。
 */
function isAuthoritativeLiveByIdRunning(entry: Record<string, unknown>): boolean {
  if (entry['runningAuthoritative'] === false) return false
  if (entry['origin'] === 'subagent' && entry['runningAuthoritative'] !== true) {
    if (entry['running'] === true) return true
    return isRetainedLiveEntry(entry)
  }
  return true
}

function lookupLiveRemoteEntry(
  liveById: Readonly<Record<string, Record<string, unknown>>> | undefined,
  sessionId: string,
): Record<string, unknown> | undefined {
  if (liveById === undefined) return undefined
  const direct = liveById[sessionId]
  if (direct !== undefined) return direct
  const bare = bareRemoteSessionId(sessionId)
  return liveById[bare] ?? liveById[`session-${bare}`]
}

function lookupLiveRemoteStatus(
  liveStatus: LiveRemoteSessionStatusMap | undefined,
  sessionId: string,
): LiveRemoteSessionStatusEntry | undefined {
  if (liveStatus === undefined || typeof liveStatus.get !== 'function') return undefined
  const direct = liveStatus.get(sessionId)
  if (direct !== undefined) return direct
  const bare = bareRemoteSessionId(sessionId)
  return liveStatus.get(bare) ?? liveStatus.get(`session-${bare}`)
}

function lookupLiveProjections(
  liveProjections: LiveRemoteProjectionsBySession | undefined,
  sessionId: string,
): Readonly<Record<string, unknown>> | undefined {
  if (liveProjections === undefined) return undefined
  const direct = liveProjections[sessionId]?.values
  if (direct !== undefined) return direct
  const bare = bareRemoteSessionId(sessionId)
  return liveProjections[bare]?.values ?? liveProjections[`session-${bare}`]?.values
}

function normalizeLivePendingKind(raw: unknown): string | undefined {
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
  if (raw !== null && typeof raw === 'object') {
    const kind = (raw as Record<string, unknown>)['kind']
    if (kind === 'approval' || kind === 'plan-review' || kind === 'question') return kind
  }
  return undefined
}

function buildLiveSubagentIndex(
  liveById: Readonly<Record<string, Record<string, unknown>>> | undefined,
): Map<string, string[]> | undefined {
  if (liveById === undefined) return undefined
  let index: Map<string, string[]> | undefined
  for (const [cid, row] of Object.entries(liveById)) {
    if (row === null || typeof row !== 'object' || row['origin'] !== 'subagent') continue
    const pid =
      typeof row['parentId'] === 'string'
        ? row['parentId']
        : typeof row['parentSessionId'] === 'string'
          ? row['parentSessionId']
          : ''
    const pBare = bareRemoteSessionId(pid)
    if (pBare === '') continue
    index ??= new Map()
    let list = index.get(pBare)
    if (list === undefined) {
      list = []
      index.set(pBare, list)
    }
    list.push(cid)
  }
  return index
}

function countLiveRunningSubagents(
  parentSessionId: string,
  rootBare: string,
  liveById: Readonly<Record<string, Record<string, unknown>>> | undefined,
  liveStatus: LiveRemoteSessionStatusMap | undefined,
  liveProjections: LiveRemoteProjectionsBySession | undefined,
  subagentIndex: ReadonlyMap<string, readonly string[]> | undefined,
): number | undefined {
  const rootVals = lookupLiveProjections(liveProjections, parentSessionId)
  const rootCatalog = rootVals?.['subagentCatalog']
  const rootIndexed = subagentIndex?.get(rootBare)
  // 快速跳过：绝大多数会话既没有 subagentCatalog 也没有实时子代理条目，避免分配 Set/Array
  if (!Array.isArray(rootCatalog) && rootIndexed === undefined) return undefined

  const visited = new Set<string>([rootBare])
  const queue: string[] = [parentSessionId]
  let hasCatalog = false
  const descendants: string[] = []

  while (queue.length > 0) {
    const curId = queue.shift()!
    const curBare = curId === parentSessionId ? rootBare : bareRemoteSessionId(curId)
    const vals = curId === parentSessionId ? rootVals : lookupLiveProjections(liveProjections, curId)
    const catalog = vals?.['subagentCatalog']
    if (Array.isArray(catalog)) {
      hasCatalog = true
      for (const item of catalog) {
        if (item === null || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        if (rec['mode'] === 'external') continue
        const cid = typeof rec['id'] === 'string' ? rec['id'].trim() : ''
        const cbare = bareRemoteSessionId(cid)
        if (cbare === '' || visited.has(cbare)) continue
        visited.add(cbare)
        descendants.push(cid)
        queue.push(cid)
      }
    }
    const kids = subagentIndex?.get(curBare)
    if (kids !== undefined) {
      hasCatalog = true
      for (const cid of kids) {
        const cbare = bareRemoteSessionId(cid)
        if (cbare === '' || visited.has(cbare)) continue
        visited.add(cbare)
        descendants.push(cid)
        queue.push(cid)
      }
    }
  }

  if (!hasCatalog) return undefined
  if (descendants.length === 0) return 0

  let runningCount = 0
  let hasExplicitLiveStatus = false
  for (const cid of descendants) {
    const st = lookupLiveRemoteStatus(liveStatus, cid)
    if (typeof st?.running === 'boolean') {
      hasExplicitLiveStatus = true
      if (st.running) runningCount += 1
      continue
    }
    const entry = lookupLiveRemoteEntry(liveById, cid)
    if (entry !== undefined && isAuthoritativeLiveByIdRunning(entry) && typeof entry['running'] === 'boolean') {
      if (entry['running']) runningCount += 1
    }
  }
  if (runningCount > 0) return runningCount
  return hasExplicitLiveStatus ? 0 : undefined
}

function patchRemoteSessionRowWithLive(
  row: SessionRow,
  entry: Record<string, unknown> | undefined,
  statusEntry: LiveRemoteSessionStatusEntry | undefined,
  liveSubagentCount: number | undefined,
): SessionRow {
  const rawTitle = entry !== undefined && typeof entry['title'] === 'string' ? entry['title'].trim() : ''
  const isPlaceholder = rawTitle === DEFAULT_NEW_REMOTE_SESSION_TITLE
  const hasExistingRealTitle =
    typeof row.title === 'string' && row.title.trim() !== '' && row.title.trim() !== DEFAULT_NEW_REMOTE_SESSION_TITLE
  const nextTitle =
    rawTitle !== '' && (!isPlaceholder || !hasExistingRealTitle)
      ? rawTitle
      : row.title

  // 非 blank 会话不倒退回 blank: true
  const nextBlank =
    row.blank === false
      ? false
      : entry !== undefined && typeof entry['blank'] === 'boolean'
        ? entry['blank']
        : row.blank

  const nextRunningSubagents =
    liveSubagentCount !== undefined
      ? liveSubagentCount > 0
        ? liveSubagentCount
        : undefined
      : row.runningSubagents

  const statusRunning = typeof statusEntry?.running === 'boolean' ? statusEntry.running : undefined
  const byIdRunning =
    entry !== undefined && isAuthoritativeLiveByIdRunning(entry) && typeof entry['running'] === 'boolean'
      ? entry['running']
      : undefined
  const ownRunning = statusRunning ?? byIdRunning ?? row.running
  const nextRunning = ownRunning === true || (typeof nextRunningSubagents === 'number' && nextRunningSubagents > 0)

  const nextPendingInteraction =
    statusEntry !== undefined ? normalizeLivePendingKind(statusEntry.pendingInteraction) : row.pendingInteraction
  const nextCompleted =
    nextRunning
      ? false
      : typeof statusEntry?.completionUnread === 'boolean'
        ? statusEntry.completionUnread
        : row.completed

  const liveUpdated =
    entry !== undefined && typeof entry['updatedAt'] === 'number' && Number.isFinite(entry['updatedAt'])
      ? entry['updatedAt']
      : undefined
  const nextUpdatedAt = liveUpdated === undefined ? row.updatedAt : (pickTrustedUpdatedAt(row.updatedAt, liveUpdated) ?? row.updatedAt)
  const nextLastActivityAt = liveUpdated === undefined ? row.lastActivityAt : (pickTrustedUpdatedAt(row.lastActivityAt, nextUpdatedAt) ?? row.lastActivityAt)

  if (
    nextTitle === row.title &&
    nextBlank === row.blank &&
    nextRunning === row.running &&
    nextRunningSubagents === row.runningSubagents &&
    nextPendingInteraction === row.pendingInteraction &&
    nextCompleted === row.completed &&
    Object.is(nextUpdatedAt, row.updatedAt) &&
    Object.is(nextLastActivityAt, row.lastActivityAt)
  ) {
    return row
  }

  const next: SessionRow = {
    ...row,
    ...(nextTitle !== undefined ? { title: nextTitle } : {}),
    ...(nextBlank !== undefined ? { blank: nextBlank } : {}),
    running: nextRunning,
    updatedAt: nextUpdatedAt,
    ...(nextLastActivityAt !== undefined ? { lastActivityAt: nextLastActivityAt } : {}),
  }
  if (nextRunningSubagents !== undefined) next.runningSubagents = nextRunningSubagents
  else delete next.runningSubagents
  if (nextPendingInteraction !== undefined) next.pendingInteraction = nextPendingInteraction
  else delete next.pendingInteraction
  if (nextCompleted !== undefined) next.completed = nextCompleted
  else delete next.completed
  return next
}

function patchRemoteSessionList(
  list: readonly SessionRow[],
  liveById: Readonly<Record<string, Record<string, unknown>>> | undefined,
  liveStatus: LiveRemoteSessionStatusMap | undefined,
  liveProjections: LiveRemoteProjectionsBySession | undefined,
  subagentIndex: ReadonlyMap<string, readonly string[]> | undefined,
): SessionRow[] {
  let out: SessionRow[] | undefined
  for (let i = 0; i < list.length; i += 1) {
    const row = list[i]!
    const bare = bareRemoteSessionId(row.sessionId)
    const entry = liveById === undefined ? undefined : (liveById[row.sessionId] ?? liveById[bare] ?? liveById[`session-${bare}`])
    const statusEntry = liveStatus === undefined ? undefined : (liveStatus.get(row.sessionId) ?? liveStatus.get(bare) ?? liveStatus.get(`session-${bare}`))
    const liveSubCount =
      liveProjections === undefined && subagentIndex === undefined
        ? undefined
        : countLiveRunningSubagents(row.sessionId, bare, liveById, liveStatus, liveProjections, subagentIndex)
    if (entry === undefined && statusEntry === undefined && liveSubCount === undefined) continue
    const patched = patchRemoteSessionRowWithLive(row, entry, statusEntry, liveSubCount)
    if (patched === row) continue
    out ??= list.slice()
    out[i] = patched
  }
  return out ?? (list as SessionRow[])
}

/**
 * 将宿主 `sessionsSnapshot.byId`、`useSessionStatus` 与 `projectionsBySession` 中的实时状态
 * （`title` / `blank` / `running` / `runningSubagents` / `pendingInteraction` / `completed` / `updatedAt`）
 * 叠加到远端主机树上。无任何字段变化时返回原引用，避免多余重渲染。
 */
export function applyRemoteLiveSessions(
  projects: readonly ProjectNode[],
  ungrouped: readonly SessionRow[],
  liveById?: Readonly<Record<string, Record<string, unknown>>>,
  liveStatus?: LiveRemoteSessionStatusMap,
  liveProjections?: LiveRemoteProjectionsBySession,
): { projects: ProjectNode[]; ungrouped: SessionRow[] } {
  const hasById = liveById !== undefined && liveById !== null && Object.keys(liveById).length > 0
  const hasStatus = liveStatus !== undefined && liveStatus !== null && liveStatus.size > 0
  const hasProjections = liveProjections !== undefined && liveProjections !== null && Object.keys(liveProjections).length > 0
  if (!hasById && !hasStatus && !hasProjections) {
    return { projects: projects as ProjectNode[], ungrouped: ungrouped as SessionRow[] }
  }

  const byIdInput = hasById ? liveById : undefined
  const statusInput = hasStatus ? liveStatus : undefined
  const projectionsInput = hasProjections ? liveProjections : undefined
  const subagentIndex = buildLiveSubagentIndex(byIdInput)

  let nextProjects: ProjectNode[] | undefined
  for (let pIdx = 0; pIdx < projects.length; pIdx += 1) {
    const proj = projects[pIdx]!
    const nextHistory = patchRemoteSessionList(proj.history ?? [], byIdInput, statusInput, projectionsInput, subagentIndex)
    const nextFlat = patchRemoteSessionList(proj.flatSessions ?? [], byIdInput, statusInput, projectionsInput, subagentIndex)
    let nextWorktrees: WorktreeNode[] | undefined
    const wts = proj.worktrees ?? []
    for (let wIdx = 0; wIdx < wts.length; wIdx += 1) {
      const wt = wts[wIdx]!
      const nextSessions = patchRemoteSessionList(wt.sessions ?? [], byIdInput, statusInput, projectionsInput, subagentIndex)
      if (nextSessions !== (wt.sessions ?? [])) {
        nextWorktrees ??= wts.slice()
        nextWorktrees[wIdx] = { ...wt, sessions: nextSessions }
      }
    }
    if (nextHistory !== (proj.history ?? []) || nextFlat !== (proj.flatSessions ?? []) || nextWorktrees !== undefined) {
      nextProjects ??= projects.slice()
      nextProjects[pIdx] = {
        ...proj,
        worktrees: nextWorktrees ?? wts,
        history: nextHistory,
        flatSessions: nextFlat,
      }
    }
  }

  const nextUngrouped = patchRemoteSessionList(ungrouped, byIdInput, statusInput, projectionsInput, subagentIndex)
  return {
    projects: nextProjects ?? (projects as ProjectNode[]),
    ungrouped: nextUngrouped,
  }
}

function findSessionInHostState(
  hostState: {
    readonly projects?: readonly ProjectNode[]
    readonly ungrouped?: readonly SessionRow[]
  } | undefined,
  sessionId?: string,
): SessionRow | undefined {
  if (hostState === undefined || typeof sessionId !== 'string' || sessionId === '') return undefined
  for (const proj of hostState.projects ?? []) {
    for (const wt of proj.worktrees ?? []) {
      for (const s of wt.sessions ?? []) {
        if (sameRemoteSessionId(s.sessionId, sessionId)) return s
      }
    }
    for (const s of proj.history ?? []) {
      if (sameRemoteSessionId(s.sessionId, sessionId)) return s
    }
    for (const s of proj.flatSessions ?? []) {
      if (sameRemoteSessionId(s.sessionId, sessionId)) return s
    }
  }
  for (const s of hostState.ungrouped ?? []) {
    if (sameRemoteSessionId(s.sessionId, sessionId)) return s
  }
  return undefined
}

export function findRemoteHostForSession(
  runtimeByHost: Readonly<
    Record<
      string,
      {
        readonly phase?: string
        readonly projects?: readonly ProjectNode[]
        readonly ungrouped?: readonly SessionRow[]
      }
    >
  >,
  sessionId?: string,
): string | undefined {
  if (typeof sessionId !== 'string' || sessionId === '') return undefined
  let match: string | undefined
  for (const [hostId, rt] of Object.entries(runtimeByHost)) {
    if (rt.phase !== 'connected' || findSessionInHostState(rt, sessionId) === undefined) continue
    if (match !== undefined) return undefined
    match = hostId
  }
  return match
}

export function remoteSessionNeedsSync(
  hostState:
    | {
        readonly phase?: string
        readonly projects?: readonly ProjectNode[]
        readonly ungrouped?: readonly SessionRow[]
      }
    | undefined,
  sessionId?: string,
): boolean {
  if (hostState === undefined || hostState.phase !== 'connected') return false
  const row = findSessionInHostState(hostState, sessionId)
  if (row === undefined) return false
  if (row.blank === true) return true
  if (remoteSessionRunning(row)) return true
  const title = typeof row.title === 'string' ? row.title.trim() : ''
  if (title === '' || title === DEFAULT_NEW_REMOTE_SESSION_TITLE) return true
  return false
}

function remoteSessionOwnRunning(session: RemoteSessionItem): boolean {
  return session.running === true || (session.running === undefined && session.status === 'running')
}

export function remoteSessionRunning(session: RemoteSessionItem): boolean {
  return (
    remoteSessionOwnRunning(session) ||
    (typeof session.runningSubagents === 'number' && session.runningSubagents > 0)
  )
}

export function sortRemoteSessions<T extends RemoteSessionItem>(sessions: readonly T[]): T[] {
  const time = (s: T) => typeof s.updatedAt === 'number' && Number.isFinite(s.updatedAt) ? s.updatedAt : -Infinity
  return [...sessions].sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true)
    || Number(remoteSessionOwnRunning(b)) - Number(remoteSessionOwnRunning(a))
    || Number(remoteSessionRunning(b)) - Number(remoteSessionRunning(a))
    || time(b) - time(a))
}

interface RemoteSessionProjection {
  pinnedIds: ReadonlySet<string>
  runningChildrenById: ReadonlyMap<string, number>
}

export function remoteSessionProjection(
  projects: readonly ProjectNode[],
  ungrouped: readonly RemoteSessionItem[] = [],
  pinnedSessionIds: readonly string[] = [],
): RemoteSessionProjection {
  const rows = new Map<string, RemoteSessionItem>()
  const collect = (list: readonly RemoteSessionItem[]) => {
    for (const row of list) rows.set(bareRemoteSessionId(row.sessionId), row)
  }
  collect(ungrouped)
  for (const project of projects) {
    collect(project.history ?? [])
    collect(project.flatSessions ?? [])
    for (const worktree of project.worktrees ?? []) collect(worktree.sessions ?? [])
  }
  const runningChildrenById = indexRunningSubagentDescendants([...rows.values()])
  return { pinnedIds: new Set(pinnedSessionIds.map(bareRemoteSessionId)), runningChildrenById }
}

export interface CollectRemoteRecentHostInput {
  readonly hostId: string
  readonly hostName: string
  readonly includeNonHarness: boolean
  readonly phase: string
  readonly treeMode?: string
  readonly projects?: readonly ProjectNode[]
  readonly ungrouped?: readonly SessionRow[]
  readonly workspaces: readonly RemoteWorkspaceItem[]
  readonly workspaceByPath?: Readonly<Record<string, string>>
  readonly archivedSessionIds?: readonly string[]
  readonly pinnedSessionIds?: readonly string[]
}

export interface CollectRemoteRecentInput {
  readonly hosts: readonly CollectRemoteRecentHostInput[]
  readonly wsSessions: Readonly<Record<string, readonly RemoteSessionItem[] | undefined>>
  readonly activeRemoteHostId?: string
  readonly activeSessionId?: string
  readonly activeInlineSession?: RemoteSessionTarget | null
  readonly fullRemoteMode?: boolean
  readonly fallbackNewSessionTitle: string
}

export interface DsRemoteRecentSnapshot {
  readonly sessions: readonly RecentRemoteSessionInput[]
  readonly activeRemoteHostId?: string
  readonly hasInlineActiveSession: boolean
}

function remoteRecentActivityTime(item: { readonly updatedAt?: number; readonly lastActivityAt?: number }): number {
  const u = typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : -Infinity
  const a = typeof item.lastActivityAt === 'number' && Number.isFinite(item.lastActivityAt) ? item.lastActivityAt : -Infinity
  return Math.max(u, a)
}

function fallbackProjectWorkspaceId(
  project: ProjectNode,
  workspaceByPath?: Readonly<Record<string, string>>,
): string {
  for (const wt of project.worktrees ?? []) {
    if (wt.workspaceId) return wt.workspaceId
  }
  if (project.mainPath && workspaceByPath?.[project.mainPath]) {
    return workspaceByPath[project.mainPath]!
  }
  if (project.key.startsWith('ws:')) return project.key.slice(3)
  return ''
}

export function collectRemoteRecentSessions(input: CollectRemoteRecentInput): RecentRemoteSessionInput[] {
  if (input.fullRemoteMode === true) return []

  const byKey = new Map<string, RecentRemoteSessionInput>()

  const upsert = (entry: RecentRemoteSessionInput) => {
    const bare = bareRemoteSessionId(entry.sessionId)
    if (bare === '') return
    const key = `${entry.hostId}|${entry.backend}|${bare}`
    const prev = byKey.get(key)
    if (prev === undefined || remoteRecentActivityTime(entry) > remoteRecentActivityTime(prev)) {
      byKey.set(key, entry)
    }
  }

  for (const host of input.hosts) {
    if (host.phase !== 'connected') continue
    const archivedSet = new Set(host.archivedSessionIds ?? [])
    const projection = remoteSessionProjection(
      host.projects ?? [],
      host.ungrouped ?? [],
      host.pinnedSessionIds ?? [],
    )
    const hasWorktreeTree =
      (host.treeMode === 'tier1' || host.treeMode === 'tier2') && Array.isArray(host.projects)

    const isCurrentFor = (backend: string, sessionId: string): boolean => {
      if (
        input.activeRemoteHostId === host.hostId &&
        backend === 'harness' &&
        sameRemoteSessionId(sessionId, input.activeSessionId)
      ) {
        return true
      }
      if (
        input.activeInlineSession != null &&
        input.activeInlineSession.hostId === host.hostId &&
        input.activeInlineSession.backend === backend &&
        sameRemoteSessionId(sessionId, input.activeInlineSession.sessionId)
      ) {
        return true
      }
      return false
    }

    const collectList = (
      list: readonly RemoteSessionItem[],
      ctx: { backend: string; workspaceId: string; workspaceTitle: string; workspacePath: string },
    ) => {
      for (const s of list) {
        if (s.origin === 'subagent') continue
        const bare = bareRemoteSessionId(s.sessionId)
        if (bare === '') continue
        if (archivedSet.has(s.sessionId) || archivedSet.has(bare) || archivedSet.has(`session-${bare}`)) continue
        const isCurrent = isCurrentFor(ctx.backend, s.sessionId)
        if (s.blank === true && !isCurrent) continue
        const subagentCount = s.runningSubagents ?? projection.runningChildrenById.get(bare) ?? 0
        const pinned = s.pinned === true || projection.pinnedIds.has(bare)
        const running = remoteSessionRunning({ ...s, runningSubagents: subagentCount })
        const title = resolveRemoteSessionDisplayTitle(s, input.fallbackNewSessionTitle)
        const updatedAt = typeof s.updatedAt === 'number' && Number.isFinite(s.updatedAt) ? s.updatedAt : undefined
        const lastActivityAt = typeof s.lastActivityAt === 'number' && Number.isFinite(s.lastActivityAt) ? s.lastActivityAt : undefined
        upsert({
          hostId: host.hostId,
          hostName: host.hostName,
          backend: ctx.backend,
          workspaceId: ctx.workspaceId,
          workspaceTitle: ctx.workspaceTitle,
          workspacePath: ctx.workspacePath,
          sessionId: s.sessionId,
          title,
          ...(updatedAt !== undefined ? { updatedAt } : {}),
          ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
          running,
          completed: s.completed === true,
          blank: s.blank === true,
          ...(s.pendingInteraction !== undefined ? { pendingInteraction: s.pendingInteraction } : {}),
          subagentCount,
          isCurrent,
          ...(pinned ? { pinned: true } : {}),
        })
      }
    }

    if (hasWorktreeTree) {
      for (const project of host.projects ?? []) {
        const fallbackWsId = fallbackProjectWorkspaceId(project, host.workspaceByPath)
        for (const wt of project.worktrees ?? []) {
          collectList(wt.sessions ?? [], {
            backend: 'harness',
            workspaceId: wt.workspaceId ?? fallbackWsId,
            workspaceTitle: project.title,
            workspacePath: wt.path,
          })
        }
        collectList(project.flatSessions ?? [], {
          backend: 'harness',
          workspaceId: fallbackWsId,
          workspaceTitle: project.title,
          workspacePath: project.mainPath ?? '',
        })
        collectList(project.history ?? [], {
          backend: 'harness',
          workspaceId: fallbackWsId,
          workspaceTitle: project.title,
          workspacePath: project.mainPath ?? '',
        })
      }
      collectList(host.ungrouped ?? [], {
        backend: 'harness',
        workspaceId: '',
        workspaceTitle: '',
        workspacePath: '',
      })
    }

    const flatSourceWorkspaces = hasWorktreeTree
      ? host.workspaces.filter((ws) => ws.backend !== 'harness')
      : host.workspaces
    for (const ws of flatSourceWorkspaces) {
      if (!host.includeNonHarness && ws.backend !== 'harness') continue
      const loaded = input.wsSessions[`${host.hostId}|${remoteWorkspaceKey(ws.backend, ws.workspaceId)}`]
      if (loaded === undefined || loaded.length === 0) continue
      collectList(loaded, {
        backend: ws.backend,
        workspaceId: ws.workspaceId,
        workspaceTitle: ws.title,
        workspacePath: ws.path,
      })
    }
  }

  return [...byKey.values()]
}

function remoteRecentItemEqual(a: RecentRemoteSessionInput, b: RecentRemoteSessionInput): boolean {
  return (
    a.hostId === b.hostId &&
    a.hostName === b.hostName &&
    a.backend === b.backend &&
    a.workspaceId === b.workspaceId &&
    a.workspaceTitle === b.workspaceTitle &&
    a.workspacePath === b.workspacePath &&
    a.sessionId === b.sessionId &&
    a.title === b.title &&
    Object.is(a.updatedAt, b.updatedAt) &&
    Object.is(a.lastActivityAt, b.lastActivityAt) &&
    a.running === b.running &&
    a.completed === b.completed &&
    a.blank === b.blank &&
    a.pendingInteraction === b.pendingInteraction &&
    a.subagentCount === b.subagentCount &&
    a.isCurrent === b.isCurrent &&
    a.pinned === b.pinned
  )
}

export function remoteRecentSnapshotsEqual(a: DsRemoteRecentSnapshot, b: DsRemoteRecentSnapshot): boolean {
  if (a === b) return true
  if (a.activeRemoteHostId !== b.activeRemoteHostId) return false
  if (a.hasInlineActiveSession !== b.hasInlineActiveSession) return false
  if (a.sessions.length !== b.sessions.length) return false
  for (let i = 0; i < a.sessions.length; i += 1) {
    if (!remoteRecentItemEqual(a.sessions[i]!, b.sessions[i]!)) return false
  }
  return true
}

export function filterVisibleRemoteTreeSessions<T extends RemoteSessionItem>(
  sessions: readonly T[],
  archivedSet: ReadonlySet<string>,
  activeSessionId?: string,
  projection?: RemoteSessionProjection,
  retainedBlankSessions?: ReadonlySet<string>,
): T[] {
  const visible = sessions
    .filter((s) => {
      if (s.origin === 'subagent') return false
      const bare = bareRemoteSessionId(s.sessionId)
      if (s.blank === true && !sameRemoteSessionId(s.sessionId, activeSessionId) && !retainedBlankSessions?.has(bare)) return false
      if (archivedSet.has(s.sessionId) || archivedSet.has(bare) || archivedSet.has(`session-${bare}`)) return false
      return true
    })
    .map(row => {
      const id = bareRemoteSessionId(row.sessionId)
      const pinned = row.pinned === true || projection?.pinnedIds.has(id) === true
      const runningSubagents = row.runningSubagents ?? (projection?.runningChildrenById.get(id) || undefined)
      return {
        ...row,
        ...(pinned ? { pinned } : {}),
        ...(runningSubagents !== undefined ? { runningSubagents } : {}),
      }
    })
  return sortRemoteSessions(visible)
}

export function insertOptimisticRemoteSession(
  projects: readonly ProjectNode[],
  input: {
    readonly workspaceId?: string
    readonly path?: string
    readonly sessionId: string
    readonly title?: string
    readonly now?: number
  },
): ProjectNode[] {
  const sid = input.sessionId.trim()
  if (sid === '') return [...projects]
  const ts = typeof input.now === 'number' && Number.isFinite(input.now) ? input.now : undefined
  const row: SessionRow = {
    sessionId: sid,
    // 旧快照和复用会话可能没有时间；类型定义仍要求 number。
    updatedAt: ts as number,
    lastActivityAt: ts as number,
    running: false,
    blank: true,
    ...(typeof input.path === 'string' && input.path !== '' ? { cwd: input.path } : {}),
    ...(typeof input.title === 'string' && input.title !== '' ? { title: input.title } : {}),
  }
  const hasSession = (list: readonly SessionRow[]): boolean =>
    list.some((s) => sameRemoteSessionId(s.sessionId, sid))

  let inserted = false
  const next = projects.map((proj) => {
    if (inserted) return proj
    if (proj.isGit) {
      let wtMatched = false
      const nextWorktrees = (proj.worktrees ?? []).map((wt) => {
        if (wtMatched) return wt
        const matchByWs =
          typeof input.workspaceId === 'string' && input.workspaceId !== '' && wt.workspaceId === input.workspaceId
        const matchByPath = typeof input.path === 'string' && input.path !== '' && wt.path === input.path
        if (!matchByWs && !matchByPath) return wt
        wtMatched = true
        if (hasSession(wt.sessions ?? [])) return wt
        return { ...wt, sessions: [row, ...(wt.sessions ?? [])] }
      })
      if (wtMatched) {
        inserted = true
        return { ...proj, worktrees: nextWorktrees }
      }
      return proj
    }

    const matchFlatWs =
      typeof input.workspaceId === 'string' &&
      input.workspaceId !== '' &&
      proj.key === `ws:${input.workspaceId}`
    const matchFlatPath = typeof input.path === 'string' && input.path !== '' && proj.mainPath === input.path
    if (matchFlatWs || matchFlatPath) {
      inserted = true
      if (hasSession(proj.flatSessions ?? [])) return proj
      return { ...proj, flatSessions: [row, ...(proj.flatSessions ?? [])] }
    }
    return proj
  })
  return next
}

function sessionMatchesQuery(s: SessionRow, query: string): boolean {
  return (s.title ?? '').toLowerCase().includes(query) || s.sessionId.toLowerCase().includes(query)
}

export function filterRemoteProjects(
  projects: readonly ProjectNode[],
  searchQuery: string,
  archivedSessionIds: readonly string[] = [],
  activeSessionId?: string,
  state: { pinnedSessionIds?: readonly string[]; ungrouped?: readonly SessionRow[]; retainedBlankSessions?: ReadonlySet<string> } = {},
): ProjectNode[] {
  const projection = remoteSessionProjection(projects, state.ungrouped, state.pinnedSessionIds)
  const archivedSet = new Set<string>()
  for (const id of archivedSessionIds) {
    if (typeof id === 'string' && id !== '') archivedSet.add(id)
  }
  const query = searchQuery.trim().toLowerCase()
  const out: ProjectNode[] = []

  for (const proj of projects) {
    const cleanHistory = filterVisibleRemoteTreeSessions(proj.history ?? [], archivedSet, activeSessionId, projection, state.retainedBlankSessions)
    const cleanFlat = filterVisibleRemoteTreeSessions(proj.flatSessions ?? [], archivedSet, activeSessionId, projection, state.retainedBlankSessions)
    const cleanWorktrees: WorktreeNode[] = (proj.worktrees ?? []).map((wt) => ({
      ...wt,
      sessions: filterVisibleRemoteTreeSessions(wt.sessions ?? [], archivedSet, activeSessionId, projection, state.retainedBlankSessions),
    }))

    if (query === '') {
      out.push({
        ...proj,
        worktrees: cleanWorktrees,
        history: cleanHistory,
        flatSessions: cleanFlat,
      })
      continue
    }

    const projMatch =
      proj.title.toLowerCase().includes(query) || (proj.mainPath ?? '').toLowerCase().includes(query)
    if (projMatch) {
      out.push({
        ...proj,
        worktrees: cleanWorktrees,
        history: cleanHistory,
        flatSessions: cleanFlat,
      })
      continue
    }

    const matchedWorktrees: WorktreeNode[] = []
    for (const wt of cleanWorktrees) {
      const wtMatch =
        wt.title.toLowerCase().includes(query) ||
        (wt.branch ?? '').toLowerCase().includes(query) ||
        wt.path.toLowerCase().includes(query)
      if (wtMatch) {
        matchedWorktrees.push(wt)
      } else {
        const matchedSessions = wt.sessions.filter((s) => sessionMatchesQuery(s, query))
        if (matchedSessions.length > 0) {
          matchedWorktrees.push({ ...wt, sessions: matchedSessions })
        }
      }
    }
    const matchedHistory = cleanHistory.filter((s) => sessionMatchesQuery(s, query))
    const matchedFlat = cleanFlat.filter((s) => sessionMatchesQuery(s, query))

    if (matchedWorktrees.length > 0 || matchedHistory.length > 0 || matchedFlat.length > 0) {
      out.push({
        ...proj,
        worktrees: matchedWorktrees,
        history: matchedHistory,
        flatSessions: matchedFlat,
      })
    }
  }

  return out
}

export function filterRemoteWorkspaces(
  workspaces: readonly RemoteWorkspaceItem[],
  includeNonHarness: boolean,
  searchQuery: string,
  sessionsByWorkspaceKey: Readonly<Record<string, readonly RemoteSessionItem[]>> = {},
): RemoteWorkspaceItem[] {
  const query = searchQuery.trim().toLowerCase()
  const byBackend = includeNonHarness ? workspaces : workspaces.filter((ws) => ws.backend === 'harness')
  if (query === '') return [...byBackend]

  return byBackend.filter((ws) => {
    if (ws.title.toLowerCase().includes(query) || ws.path.toLowerCase().includes(query)) {
      return true
    }
    const sessions = sessionsByWorkspaceKey[remoteWorkspaceKey(ws.backend, ws.workspaceId)]
    if (sessions !== undefined) {
      for (const s of sessions) {
        if ((s.title ?? '').toLowerCase().includes(query) || s.sessionId.toLowerCase().includes(query)) {
          return true
        }
      }
    }
    return false
  })
}

/** 渐进式展开：默认 5 条，第 k 次展开追加 5*k 条。 */
export function visibleRemoteSessions(
  sessions: readonly RemoteSessionItem[],
  expandSteps: number,
): {
  visible: RemoteSessionItem[]
  hiddenCount: number
  nextBatchCount: number
  expandedAll: boolean
} {
  const safeSteps = Number.isFinite(expandSteps) && expandSteps > 0 ? Math.floor(expandSteps) : 0
  const limit = REMOTE_SESSION_BASE_LIMIT * (1 + safeSteps * (safeSteps + 1) / 2)
  const total = sessions.length
  if (total <= limit) {
    return {
      visible: [...sessions],
      hiddenCount: 0,
      nextBatchCount: 0,
      expandedAll: total > REMOTE_SESSION_BASE_LIMIT,
    }
  }
  const hiddenCount = total - limit
  const nextStepSize = REMOTE_SESSION_BASE_LIMIT * (safeSteps + 1)
  return {
    visible: sessions.slice(0, limit),
    hiddenCount,
    nextBatchCount: Math.min(hiddenCount, nextStepSize),
    expandedAll: false,
  }
}

function extractTextFromValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const chunks: string[] = []
    for (const part of value) {
      if (typeof part === 'string') {
        chunks.push(part)
      } else if (part !== null && typeof part === 'object') {
        const rec = part as Record<string, unknown>
        if (typeof rec['text'] === 'string') chunks.push(rec['text'])
        else if (typeof rec['content'] === 'string') chunks.push(rec['content'])
        else if (typeof rec['thinking'] === 'string') chunks.push(rec['thinking'])
      }
    }
    return chunks.join('\n').trim()
  }
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, unknown>
    if (typeof rec['text'] === 'string') return rec['text']
    if (typeof rec['content'] === 'string') return rec['content']
    if (typeof rec['message'] === 'string') return rec['message']
    if (Array.isArray(rec['parts'])) return extractTextFromValue(rec['parts'])
    if (Array.isArray(rec['content'])) return extractTextFromValue(rec['content'])
  }
  return ''
}

function compactJsonPreview(value: unknown, maxLen = 240): string {
  try {
    const str = typeof value === 'string' ? value : JSON.stringify(value)
    if (str === undefined) return ''
    return str.length > maxLen ? `${str.slice(0, maxLen)}…` : str
  } catch {
    return ''
  }
}

export function parseRemoteSessionRecords(records: unknown): RemoteChatMessage[] {
  if (!Array.isArray(records)) return []
  const out: RemoteChatMessage[] = []
  let fallbackSeq = 0

  for (const raw of records) {
    fallbackSeq += 1
    if (raw === null || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const truncated = row['truncated'] === true
    const ev =
      row['type'] === 'event' && row['event'] !== null && typeof row['event'] === 'object'
        ? (row['event'] as Record<string, unknown>)
        : row

    const seq = typeof ev['seq'] === 'number' && Number.isFinite(ev['seq']) ? ev['seq'] : fallbackSeq
    const evType = typeof ev['type'] === 'string' ? ev['type'].toLowerCase() : ''
    const roleHint = typeof ev['role'] === 'string' ? ev['role'].toLowerCase() : ''

    if (
      evType.includes('user') ||
      roleHint === 'user' ||
      evType === 'prompt' ||
      evType === 'message_user'
    ) {
      const text =
        extractTextFromValue(ev['content']) ||
        extractTextFromValue(ev['parts']) ||
        extractTextFromValue(ev['text']) ||
        extractTextFromValue(ev['message'])
      if (text !== '') {
        out.push({ id: `u-${seq}-${out.length}`, seq, role: 'user', text, ...(truncated ? { truncated } : {}) })
      }
      continue
    }

    if (
      evType.includes('assistant') ||
      roleHint === 'assistant' ||
      evType === 'response' ||
      evType === 'agent_message' ||
      row['type'] === 'chunks'
    ) {
      const text =
        extractTextFromValue(ev['content']) ||
        extractTextFromValue(ev['parts']) ||
        extractTextFromValue(ev['text']) ||
        extractTextFromValue(ev['message']) ||
        extractTextFromValue(row['chunks'])
      if (text !== '') {
        out.push({ id: `a-${seq}-${out.length}`, seq, role: 'assistant', text, ...(truncated ? { truncated } : {}) })
      }
      continue
    }

    if (evType.includes('tool') || evType.includes('call') || typeof ev['toolName'] === 'string') {
      const toolName =
        typeof ev['toolName'] === 'string'
          ? ev['toolName']
          : typeof ev['name'] === 'string'
            ? ev['name']
            : 'tool'
      const text =
        extractTextFromValue(ev['output']) ||
        extractTextFromValue(ev['result']) ||
        extractTextFromValue(ev['content']) ||
        compactJsonPreview(ev['input'] ?? ev['arguments'] ?? ev['args'])
      out.push({
        id: `t-${seq}-${out.length}`,
        seq,
        role: 'tool',
        toolName,
        text: text || `[${toolName}]`,
        ...(truncated ? { truncated } : {}),
      })
      continue
    }

    if (evType.includes('approval') || evType.includes('question') || evType.includes('error')) {
      const text =
        extractTextFromValue(ev['message']) ||
        extractTextFromValue(ev['content']) ||
        extractTextFromValue(ev['text']) ||
        compactJsonPreview(ev)
      if (text !== '') {
        out.push({ id: `s-${seq}-${out.length}`, seq, role: 'system', text, ...(truncated ? { truncated } : {}) })
      }
    }
  }

  return out
}

export function isRemoteSessionRunning(status: unknown): boolean {
  if (typeof status === 'string') {
    const lower = status.toLowerCase()
    return lower === 'running' || lower === 'busy' || lower === 'streaming' || lower === 'in_progress'
  }
  if (status !== null && typeof status === 'object') {
    const rec = status as Record<string, unknown>
    if (rec['running'] === true) return true
    if (typeof rec['state'] === 'string') return isRemoteSessionRunning(rec['state'])
    if (typeof rec['phase'] === 'string') return isRemoteSessionRunning(rec['phase'])
  }
  return false
}

export function doesRemoteSessionNeedInput(status: unknown, records: unknown): boolean {
  const statusStr =
    typeof status === 'string'
      ? status.toLowerCase()
      : status !== null && typeof status === 'object' && typeof (status as Record<string, unknown>)['state'] === 'string'
        ? ((status as Record<string, unknown>)['state'] as string).toLowerCase()
        : ''

  if (
    statusStr === 'needs_user_input' ||
    statusStr === 'waiting_approval' ||
    statusStr === 'awaiting_approval' ||
    statusStr === 'pending_approval'
  ) {
    return true
  }
  if (status !== null && typeof status === 'object') {
    const rec = status as Record<string, unknown>
    if (rec['needsUserInput'] === true || rec['pendingApproval'] === true) return true
  }

  // 若会话处于运行态且最后一条记录是审批/提问请求，则提示用户
  if (isRemoteSessionRunning(status) && Array.isArray(records) && records.length > 0) {
    const last = records[records.length - 1]
    if (last !== null && typeof last === 'object') {
      const row = last as Record<string, unknown>
      const ev =
        row['type'] === 'event' && row['event'] !== null && typeof row['event'] === 'object'
          ? (row['event'] as Record<string, unknown>)
          : row
      const evType = typeof ev['type'] === 'string' ? ev['type'].toLowerCase() : ''
      if (evType.includes('approval_request') || evType.includes('user_question') || evType.includes('ask_user')) {
        return true
      }
    }
  }
  return false
}

export interface RemoteViewStore {
  getActive(): RemoteSessionTarget | null
  setActive(target: RemoteSessionTarget | null): void
  subscribe(listener: () => void): () => void
}

export function createRemoteViewStore(): RemoteViewStore {
  let active: RemoteSessionTarget | null = null
  const listeners = new Set<() => void>()
  return {
    getActive: () => active,
    setActive(target) {
      active = target
      for (const fn of listeners) {
        try {
          fn()
        } catch {
          // 单个订阅者异常不影响其余订阅者
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/** 跨侧栏与 `main` 面板共享的当前打开远端会话状态。 */
export const sharedRemoteViewStore: RemoteViewStore = createRemoteViewStore()

export interface NativeRemoteSessionMeta {
  readonly sessionId: string
  readonly hostId?: string
  readonly title?: string
  readonly cwd?: string
  readonly updatedAt?: number
}

export interface RemoteModelCatalogState {
  value: Record<string, unknown> | null
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
}

export interface ModelCatalogDirectoryLike {
  store: {
    getSnapshot(): RemoteModelCatalogState
    subscribe(listener: () => void): () => void
  }
  reasoning: Map<string, unknown>
  reasoningFor(selection: { provider: string; model: string }): unknown
  load(): Promise<Record<string, unknown>>
  invalidate(clear?: boolean): void
  refresh(): void
  resetGeneration(): void
}

export interface ModelDirectoriesServiceLike {
  catalog?: unknown
  directoryFor?: (sessionId: string) => unknown
}

export type FetchRemoteModelCatalog = (hostId: string) => Promise<Record<string, unknown>>

export interface ClientSessionsServiceLike {
  list?: {
    getSnapshot?: () => {
      ids?: readonly string[]
      byId?: Record<string, Record<string, unknown>>
      phase?: unknown
      projectionsBySession?: unknown
      [key: string]: unknown
    }
    set?: (next: Record<string, unknown>) => void
  }
  manager?: {
    get?: (sessionId: string) => {
      handleBlank?: (blank: boolean) => void
      handleRunning?: (running: boolean) => void
      getSnapshot?: () => { running?: boolean; blank?: boolean }
    }
    projectionValues?: (sessionId: string) => Record<string, unknown> | undefined
  }
  scopes?: Map<
    string,
    {
      retention?: { retainedBy?: Record<string, number> }
      session?: {
        getSnapshot?: () => { running?: boolean; blank?: boolean }
        projections?: {
          get?: (key: string) => unknown
          seqOf?: (key: string) => number | undefined
          apply?: (key: string, value: unknown, seq: number) => void
        }
      }
    }
  >
  binding?: (sessionId: string) =>
    | {
        session?: {
          projections?: {
            get?: (key: string) => unknown
            seqOf?: (key: string) => number | undefined
            apply?: (key: string, value: unknown, seq: number) => void
          }
        }
      }
    | undefined
  retentionSnapshot?: (sessionId: string) => { retainedBy?: Record<string, number> }
  projectList?: () => void
}

export interface RemoteAgentPresetsServiceLike {
  agentPresets?: {
    list?: (...args: unknown[]) => Promise<unknown>
  }
}

export interface ClientConnectionServiceLike {
  rpc?: {
    call?: (path: string, endpoint: string, payload?: unknown, signal?: AbortSignal) => Promise<unknown>
  }
}

export interface ClientWorkspaceModelLike {
  buildSnapshot?: () => {
    items?: readonly Record<string, unknown>[]
    [key: string]: unknown
  }
  invalidate?: () => void
}

export interface ClientWorkspacesServiceLike {
  model?: ClientWorkspaceModelLike
  list?: ClientWorkspaceModelLike
}

export type FetchRemoteAgentPresets = (hostId: string) => Promise<{ presets: unknown[] }>

export interface RemoteSessionProjector {
  prepareForNativeOpen(
    sessionSvc: ClientSessionsServiceLike | undefined,
    sessionId: string,
    options?: {
      hostId?: string
      workspaceId?: string
      workspaceTitle?: string
      blank?: boolean
      title?: string
      cwd?: string
      updatedAt?: number
      running?: boolean
    },
  ): void
  attachModelDirectories(
    modelDirectoriesSvc: ModelDirectoriesServiceLike | undefined,
    fetcher: FetchRemoteModelCatalog,
  ): void
  attachWorkspaces(workspacesSvc: ClientWorkspacesServiceLike | undefined): void
  attachAgentPresets(
    remoteSvc: RemoteAgentPresetsServiceLike | undefined,
    sessionSvc: ClientSessionsServiceLike | undefined,
    fetcher: FetchRemoteAgentPresets,
  ): void
  attachConnectionPresets(
    connectionSvc: ClientConnectionServiceLike | undefined,
    sessionSvc: ClientSessionsServiceLike | undefined,
    fetcher: FetchRemoteAgentPresets,
  ): void
  dispose(): void
}

function createRemoteModelCatalogDirectory(
  hostId: string,
  fetcher: FetchRemoteModelCatalog,
): ModelCatalogDirectoryLike {
  let snapshot: RemoteModelCatalogState = { value: null, status: 'idle', error: null }
  const listeners = new Set<() => void>()
  const reasoning = new Map<string, unknown>()
  let generation = 0
  let inflight: Promise<Record<string, unknown>> | undefined

  const notify = (): void => {
    for (const fn of listeners) {
      try {
        fn()
      } catch {
        // 忽略单个订阅者异常
      }
    }
  }

  const setSnapshot = (next: RemoteModelCatalogState): void => {
    snapshot = next
    notify()
  }

  const load = (): Promise<Record<string, unknown>> => {
    if (snapshot.status === 'ready' && snapshot.value !== null) {
      return Promise.resolve(snapshot.value)
    }
    if (inflight !== undefined) return inflight
    const gen = generation
    setSnapshot({ ...snapshot, status: 'loading', error: null })
    const op = fetcher(hostId)
      .then((value) => {
        if (gen === generation) {
          reasoning.clear()
          const groups = Array.isArray(value['groups']) ? value['groups'] : []
          for (const g of groups) {
            if (g === null || typeof g !== 'object') continue
            const group = g as Record<string, unknown>
            const groupId = group['id']
            const models = Array.isArray(group['models']) ? group['models'] : []
            for (const m of models) {
              if (m === null || typeof m !== 'object') continue
              const model = m as Record<string, unknown>
              reasoning.set(JSON.stringify([groupId, model['id']]), model['reasoning'])
            }
          }
          setSnapshot({ value, status: 'ready', error: null })
        }
        return value
      })
      .catch((err) => {
        if (gen === generation) {
          setSnapshot({
            ...snapshot,
            status: 'error',
            error: err instanceof Error ? err.message : String(err),
          })
        }
        throw err
      })
      .finally(() => {
        if (gen === generation && inflight === op) {
          inflight = undefined
        }
      })
    inflight = op
    return op
  }

  const invalidate = (clear = false): void => {
    generation += 1
    inflight = undefined
    setSnapshot({ value: clear ? null : snapshot.value, status: 'idle', error: null })
  }

  return {
    store: {
      getSnapshot: () => snapshot,
      subscribe(listener) {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    },
    reasoning,
    reasoningFor(selection) {
      return reasoning.get(JSON.stringify([selection.provider, selection.model]))
    },
    load,
    invalidate,
    refresh() {
      invalidate(false)
      load().catch(() => {})
    },
    resetGeneration() {
      reasoning.clear()
      invalidate(true)
      load().catch(() => {})
    },
  }
}

/**
 * 为原生 DSH 主对话窗口投影远端会话条目到 `sessions.list.byId`（不写入 `sessions.list.ids`），
 * 并按 `hostId` 为远端会话替换 `modelDirectories.directoryFor(sessionId)` 的模型目录。
 *
 * 根因：
 * 1. DSH `dsh-client-ui-session` 的 `publishMain()` 通过遍历 `Object.values(sessions.list.byId)`
 *    查找 `retainedBy.mainView > 0` 的条目来决定当前主视图会话；
 * 2. DSH `dsh-client-ui-model-selection` 的 `ModelDirectoryResolver` 全局共享一个本地 `catalog`
 *    （调用无参 `session/modelCatalog`），导致远端会话下拉模型列表显示本地模型。
 */
function pickTrustedUpdatedAt(...candidates: unknown[]): number | undefined {
  const valid = candidates.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  return valid.length ? Math.max(...valid) : undefined
}

export function createRemoteSessionProjector(): RemoteSessionProjector {
  const metas = new Map<
    string,
    {
      sessionId: string
      hostId?: string
      workspaceId?: string
      workspaceTitle?: string
      blank?: boolean
      title?: string
      placeholderTitle?: string
      cwd?: string
      updatedAt: number | undefined
      running?: boolean
    }
  >()
  const restorers = new Map<object, () => void>()
  const hostCatalogs = new Map<string, ModelCatalogDirectoryLike>()
  let catalogFetcher: FetchRemoteModelCatalog | undefined
  let presetsFetcher: FetchRemoteAgentPresets | undefined
  let activeSessionSvc: ClientSessionsServiceLike | undefined
  let activeWorkspaceModel: ClientWorkspaceModelLike | undefined
  let pendingOpenSessionId: string | undefined
  let lastProjectedWsSignature = ''

  const getOrCreateHostCatalog = (hostId: string): ModelCatalogDirectoryLike | undefined => {
    if (catalogFetcher === undefined) return undefined
    let cat = hostCatalogs.get(hostId)
    if (cat === undefined) {
      cat = createRemoteModelCatalogDirectory(hostId, catalogFetcher)
      hostCatalogs.set(hostId, cat)
    }
    return cat
  }

  const buildRow = (
    sessionSvc: ClientSessionsServiceLike,
    meta: {
      sessionId: string
      hostId?: string
      blank?: boolean
      title?: string
      placeholderTitle?: string
      cwd?: string
      updatedAt: number | undefined
      running?: boolean
    },
    retainedBy: Record<string, number>,
    existing?: Record<string, unknown>,
  ): Record<string, unknown> => {
    const updatedAt = pickTrustedUpdatedAt(existing?.['updatedAt'], meta.updatedAt)
    meta.updatedAt = updatedAt
    const record = sessionSvc.scopes instanceof Map ? sessionSvc.scopes.get(meta.sessionId) : undefined
    const snap = typeof record?.session?.getSnapshot === 'function' ? record.session.getSnapshot() : undefined
    const snapRec = snap !== undefined && snap !== null && typeof snap === 'object' ? (snap as Record<string, unknown>) : undefined
    const projectionValues =
      typeof sessionSvc.manager?.projectionValues === 'function'
        ? sessionSvc.manager.projectionValues(meta.sessionId)
        : undefined
    const projectedTitleRaw =
      projectionValues !== undefined && typeof projectionValues['title'] === 'string' && projectionValues['title'].trim() !== ''
        ? projectionValues['title'].trim()
        : typeof snapRec?.['title'] === 'string' && (snapRec['title'] as string).trim() !== ''
          ? (snapRec['title'] as string).trim()
          : undefined
    if (projectedTitleRaw !== undefined) {
      meta.title = projectedTitleRaw
    }
    const title = projectedTitleRaw ?? (meta.title !== undefined && meta.title !== '' ? meta.title : undefined)
    if (snap?.blank === false) {
      meta.blank = false
    }
    const blank = typeof snap?.blank === 'boolean' ? (meta.blank === false ? false : snap.blank) : meta.blank === true
    return {
      id: meta.sessionId,
      ...(meta.hostId !== undefined ? { hostId: meta.hostId } : {}),
      displayTitle: title ?? meta.placeholderTitle ?? meta.sessionId,
      running: snap !== undefined ? snap?.running : typeof meta.running === 'boolean' ? meta.running : typeof existing?.['running'] === 'boolean' ? existing['running'] : false,
      runningAuthoritative: snap !== undefined,
      retainedBy,
      blank,
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      ...(projectionValues !== undefined ? { projectionValues } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(meta.cwd !== undefined && meta.cwd !== '' ? { cwd: meta.cwd } : {}),
    }
  }

  const injectRetained = (sessionSvc: ClientSessionsServiceLike): void => {
    const state = sessionSvc.list?.getSnapshot?.()
    if (state === undefined || state === null || typeof state.byId !== 'object' || state.byId === null) return
    if (!(sessionSvc.scopes instanceof Map)) return
    let nextById: Record<string, Record<string, unknown>> | undefined
    for (const [id, meta] of metas) {
      if (!sessionSvc.scopes.has(id)) continue
      const retainedBy =
        typeof sessionSvc.retentionSnapshot === 'function'
          ? (sessionSvc.retentionSnapshot(id)?.retainedBy ?? {})
          : (sessionSvc.scopes.get(id)?.retention?.retainedBy ?? {})
      const prevRow = state.byId[id]
      const nextRow = buildRow(sessionSvc, meta, retainedBy, prevRow)
      if (
        prevRow !== undefined &&
        prevRow['title'] === nextRow['title'] &&
        prevRow['displayTitle'] === nextRow['displayTitle'] &&
        prevRow['blank'] === nextRow['blank'] &&
        prevRow['running'] === nextRow['running'] &&
        prevRow['runningAuthoritative'] === nextRow['runningAuthoritative'] &&
        prevRow['updatedAt'] === nextRow['updatedAt']
      ) {
        continue
      }
      nextById ??= { ...state.byId }
      nextById[id] = nextRow
    }
    if (nextById !== undefined) {
      sessionSvc.list?.set?.({ ...state, byId: nextById })
    }
  }

  const ensureWrapped = (sessionSvc: ClientSessionsServiceLike): void => {
    if (restorers.has(sessionSvc)) return
    const orig = sessionSvc.projectList
    if (typeof orig !== 'function') return
    const wrapped = function (this: ClientSessionsServiceLike): void {
      const previous = this.list?.getSnapshot?.()?.byId
      for (const [id, meta] of metas) {
        meta.updatedAt = pickTrustedUpdatedAt(previous?.[id]?.['updatedAt'], meta.updatedAt)
      }
      orig.call(this)
      injectRetained(this)
      if (pendingOpenSessionId !== undefined && this.scopes instanceof Map && this.scopes.has(pendingOpenSessionId)) {
        pendingOpenSessionId = undefined
      }
      if (activeWorkspaceModel !== undefined) {
        const retainedIds: string[] = []
        if (this.scopes instanceof Map) {
          for (const id of metas.keys()) {
            if (this.scopes.has(id)) retainedIds.push(id)
          }
        }
        const sig = retainedIds.join(',')
        if (sig !== lastProjectedWsSignature) {
          lastProjectedWsSignature = sig
          try {
            activeWorkspaceModel.invalidate?.()
          } catch {
            // 忽略刷新异常
          }
        }
      }
    }
    sessionSvc.projectList = wrapped
    restorers.set(sessionSvc, () => {
      if (sessionSvc.projectList === wrapped) {
        sessionSvc.projectList = orig
      }
    })
  }

  return {
    prepareForNativeOpen(sessionSvc, sessionId, options) {
      if (sessionSvc === undefined) return
      activeSessionSvc = sessionSvc
      pendingOpenSessionId = sessionId
      const hostId = typeof options?.hostId === 'string' && options.hostId.trim() !== '' ? options.hostId.trim() : undefined
      const workspaceId =
        typeof options?.workspaceId === 'string' && options.workspaceId.trim() !== ''
          ? options.workspaceId.trim()
          : undefined
      const workspaceTitle =
        typeof options?.workspaceTitle === 'string' && options.workspaceTitle.trim() !== ''
          ? options.workspaceTitle.trim()
          : undefined
      const targetBlank = options?.blank === true
      const rawTitle = typeof options?.title === 'string' ? options.title.trim() : ''
      const isPlaceholderTitle = targetBlank && (rawTitle === '' || rawTitle === DEFAULT_NEW_REMOTE_SESSION_TITLE)
      const prevMeta = metas.get(sessionId)
      const existingRow = sessionSvc.list?.getSnapshot?.()?.byId?.[sessionId]
      const realTitle = !isPlaceholderTitle && rawTitle !== '' ? rawTitle : prevMeta?.title
      const resolvedBlank = prevMeta?.blank === false ? false : targetBlank
      const meta = {
        sessionId,
        ...(hostId !== undefined ? { hostId } : {}),
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        ...(workspaceTitle !== undefined ? { workspaceTitle } : {}),
        blank: resolvedBlank,
        ...(realTitle !== undefined && realTitle !== '' ? { title: realTitle } : {}),
        ...(isPlaceholderTitle ? { placeholderTitle: rawTitle || DEFAULT_NEW_REMOTE_SESSION_TITLE } : {}),
        ...(options?.cwd !== undefined && options.cwd !== '' ? { cwd: options.cwd } : {}),
        updatedAt: pickTrustedUpdatedAt(existingRow?.['updatedAt'], prevMeta?.updatedAt, options?.updatedAt),
        running: typeof options?.running === 'boolean' ? options.running : prevMeta?.running ?? (typeof existingRow?.['running'] === 'boolean' ? existingRow['running'] : undefined),
      }
      metas.set(sessionId, meta)
      ensureWrapped(sessionSvc)
      if (activeWorkspaceModel !== undefined) {
        try {
          activeWorkspaceModel.invalidate?.()
        } catch {
          // 忽略工作区刷新异常
        }
      }

      // 预热该远端主机的模型目录，使打开会话时下拉列表与思考深度立即就绪
      if (hostId !== undefined) {
        const remoteCatalog = getOrCreateHostCatalog(hostId)
        remoteCatalog?.load().catch(() => {})
      }

      const mgr = sessionSvc.manager
      const hasLiveScope = sessionSvc.scopes instanceof Map && sessionSvc.scopes.has(sessionId)
      if (typeof mgr?.get === 'function') {
        try {
          const inst = mgr.get(sessionId)
          if (typeof inst?.handleBlank === 'function') {
            inst.handleBlank(targetBlank)
          }
          if (!hasLiveScope && typeof options?.running === 'boolean' && typeof inst?.handleRunning === 'function') {
            inst.handleRunning(options.running)
          }
        } catch {
          // 降级继续
        }
      }

      const state = sessionSvc.list?.getSnapshot?.()
      if (state !== undefined && state !== null && typeof state.byId === 'object' && state.byId !== null) {
        const existing = state.byId[sessionId]
        const retainedBy =
          typeof sessionSvc.retentionSnapshot === 'function'
            ? (sessionSvc.retentionSnapshot(sessionId)?.retainedBy ?? {})
            : (existing?.['retainedBy'] as Record<string, number> | undefined) ?? {}
        const nextRow = buildRow(sessionSvc, meta, retainedBy, existing)
        if (existing === undefined || existing['blank'] !== nextRow['blank'] || existing['running'] !== nextRow['running'] || existing['runningAuthoritative'] !== nextRow['runningAuthoritative'] || !Object.is(existing['updatedAt'], nextRow['updatedAt'])) {
          sessionSvc.list?.set?.({
            ...state,
            byId: {
              ...state.byId,
              [sessionId]: nextRow,
            },
          })
        }
      }
    },

    attachModelDirectories(modelDirectoriesSvc, fetcher) {
      catalogFetcher = fetcher
      if (modelDirectoriesSvc === undefined || restorers.has(modelDirectoriesSvc)) return
      const origDirFor = modelDirectoriesSvc.directoryFor
      if (typeof origDirFor !== 'function') return
      const wrappedDirectories = new WeakSet<object>()
      const wrapRemoteDirectorySelect = (dir: unknown, sessionId: string): unknown => {
        if (dir === null || typeof dir !== 'object') return dir
        const rec = dir as {
          select?: (selection: {
            provider: string
            model: string
            reasoningEffort?: string
          }) => Promise<{ ok?: boolean; value?: unknown; error?: unknown } | undefined>
          syncInputs?: () => void
        }
        if (wrappedDirectories.has(rec) || typeof rec.select !== 'function') return dir
        const origSelect = rec.select
        rec.select = async function (selection) {
          const res = await origSelect.call(this, selection)
          if (res !== undefined && res !== null && res.ok === true && selection !== undefined && selection !== null) {
            const projections =
              activeSessionSvc?.scopes?.get(sessionId)?.session?.projections ??
              activeSessionSvc?.binding?.(sessionId)?.session?.projections
            if (typeof projections?.apply === 'function') {
              const prev = projections.get?.('modelSelection') as
                | { lastUsed?: unknown; next?: unknown }
                | undefined
              const prevSeq = typeof projections.seqOf === 'function' ? (projections.seqOf('modelSelection') ?? 0) : 0
              const nextSel = {
                provider: selection.provider,
                model: selection.model,
                ...(selection.reasoningEffort !== undefined ? { reasoningEffort: selection.reasoningEffort } : {}),
              }
              projections.apply(
                'modelSelection',
                { lastUsed: prev?.lastUsed ?? null, next: nextSel },
                prevSeq + 1,
              )
              if (typeof rec.syncInputs === 'function') {
                rec.syncInputs()
              }
            }
          }
          return res
        }
        wrappedDirectories.add(rec)
        return dir
      }
      const wrappedDirFor = function (this: ModelDirectoriesServiceLike, sessionId: string): unknown {
        const meta = metas.get(sessionId)
        const hostId = meta?.hostId
        if (hostId !== undefined) {
          const remoteCatalog = getOrCreateHostCatalog(hostId)
          if (remoteCatalog !== undefined) {
            remoteCatalog.load().catch(() => {})
            const prevCatalog = this.catalog
            this.catalog = remoteCatalog
            try {
              return wrapRemoteDirectorySelect(origDirFor.call(this, sessionId), sessionId)
            } finally {
              this.catalog = prevCatalog
            }
          }
        }
        return origDirFor.call(this, sessionId)
      }
      modelDirectoriesSvc.directoryFor = wrappedDirFor
      restorers.set(modelDirectoriesSvc, () => {
        if (modelDirectoriesSvc.directoryFor === wrappedDirFor) {
          modelDirectoriesSvc.directoryFor = origDirFor
        }
      })
    },

    attachWorkspaces(workspacesSvc) {
      const model = workspacesSvc?.model ?? workspacesSvc?.list
      if (model === undefined || model === null) return
      activeWorkspaceModel = model
      if (restorers.has(model)) return
      const origBuild = model.buildSnapshot
      if (typeof origBuild !== 'function') return

      const wrappedBuild = function (this: ClientWorkspaceModelLike) {
        const base = origBuild.call(this)
        if (base === undefined || base === null || !Array.isArray(base.items)) return base
        const scopes = activeSessionSvc?.scopes
        const extras: Record<string, unknown>[] = []
        const seenWsIds = new Set<string>()
        for (const item of base.items) {
          if (item !== null && typeof item === 'object' && typeof item['workspaceId'] === 'string') {
            seenWsIds.add(item['workspaceId'] as string)
          }
        }
        if (pendingOpenSessionId !== undefined && scopes instanceof Map && scopes.has(pendingOpenSessionId)) {
          pendingOpenSessionId = undefined
        }
        for (const [sid, meta] of metas) {
          const isRetained = (scopes instanceof Map && scopes.has(sid)) || pendingOpenSessionId === sid
          if (!isRetained) continue
          const wsId = meta.workspaceId ?? `remote-ws:${meta.hostId ?? 'host'}:${sid}`
          if (seenWsIds.has(wsId)) continue
          seenWsIds.add(wsId)
          const fallbackTitle =
            meta.workspaceTitle ??
            (typeof meta.cwd === 'string' && meta.cwd !== ''
              ? meta.cwd.split(/[\/]/).filter(Boolean).pop() ?? meta.cwd
              : 'Remote Workspace')
          extras.push({
            workspaceId: wsId,
            path: meta.cwd ?? '',
            title: fallbackTitle,
            sessionIds: [sid],
          })
        }
        if (extras.length === 0) return base
        return { ...base, items: [...base.items, ...extras] }
      }

      model.buildSnapshot = wrappedBuild
      restorers.set(model, () => {
        if (model.buildSnapshot === wrappedBuild) {
          model.buildSnapshot = origBuild
        }
        if (activeWorkspaceModel === model) {
          activeWorkspaceModel = undefined
        }
      })
    },

    attachAgentPresets(remoteSvc, sessionSvc, fetcher) {
      presetsFetcher = fetcher
      if (sessionSvc !== undefined) activeSessionSvc = sessionSvc
      const ap = remoteSvc?.agentPresets
      if (ap === undefined || ap === null || restorers.has(ap)) return

      const resolveActiveRemoteHost = (): string | undefined => {
        const svc = activeSessionSvc
        const byId = svc?.list?.getSnapshot?.()?.byId
        if (byId === undefined || byId === null || typeof byId !== 'object') return undefined
        for (const [id, row] of Object.entries(byId)) {
          if (row === null || typeof row !== 'object') continue
          const retainedBy = (row as Record<string, unknown>)['retainedBy']
          const mainView =
            retainedBy !== null && typeof retainedBy === 'object'
              ? Number((retainedBy as Record<string, unknown>)['mainView'] ?? 0)
              : 0
          if (mainView > 0) {
            const hostId = metas.get(id)?.hostId
            if (hostId !== undefined) return hostId
          }
        }
        return undefined
      }

      const callRemoteOrFallback = async (
        origFn: (...a: unknown[]) => Promise<unknown>,
        thisArg: unknown,
        args: unknown[],
      ): Promise<unknown> => {
        const hostId = resolveActiveRemoteHost()
        if (hostId !== undefined && presetsFetcher !== undefined) {
          try {
            const value = await presetsFetcher(hostId)
            return { ok: true, value }
          } catch (err) {
            return {
              ok: false,
              error: {
                code: 'gateway/internal',
                message: err instanceof Error ? err.message : String(err),
              },
            }
          }
        }
        return origFn.apply(thisArg, args)
      }

      // DSH RemoteNamespace 通过 Object.defineProperty(this, 'list', { configurable: true, get() { ... } })
      // 定义 getter-only 访问器，直接 ap.list = ... 会抛 TypeError；需通过 defineProperty 包装并保留原描述符。
      const origDesc = Object.getOwnPropertyDescriptor(ap, 'list')
      if (origDesc === undefined || origDesc.configurable === false) return

      try {
        if (typeof origDesc.get === 'function') {
          const origGet = origDesc.get
          Object.defineProperty(ap, 'list', {
            configurable: true,
            enumerable: origDesc.enumerable ?? true,
            get(this: unknown) {
              const origFn = origGet.call(this)
              if (typeof origFn !== 'function') return origFn
              return (...args: unknown[]) =>
                callRemoteOrFallback(origFn as (...a: unknown[]) => Promise<unknown>, this, args)
            },
          })
          restorers.set(ap, () => {
            try {
              Object.defineProperty(ap, 'list', origDesc)
            } catch {
              // 忽略恢复异常
            }
          })
        } else if (typeof origDesc.value === 'function') {
          const origList = origDesc.value as (...args: unknown[]) => Promise<unknown>
          const wrappedList = function (this: unknown, ...args: unknown[]): Promise<unknown> {
            return callRemoteOrFallback(origList, this, args)
          }
          Object.defineProperty(ap, 'list', {
            configurable: true,
            enumerable: origDesc.enumerable ?? true,
            writable: origDesc.writable ?? true,
            value: wrappedList,
          })
          restorers.set(ap, () => {
            try {
              Object.defineProperty(ap, 'list', origDesc)
            } catch {
              // 忽略恢复异常
            }
          })
        }
      } catch {
        // 降级跳过，绝不阻断会话打开
      }
    },

    attachConnectionPresets(connectionSvc, sessionSvc, fetcher) {
      presetsFetcher = fetcher
      if (sessionSvc !== undefined) activeSessionSvc = sessionSvc
      const rpc = connectionSvc?.rpc
      if (rpc === undefined || rpc === null || restorers.has(rpc)) return
      const origCall = rpc.call
      if (typeof origCall !== 'function') return

      const resolveActiveRemoteHost = (): string | undefined => {
        const svc = activeSessionSvc
        const byId = svc?.list?.getSnapshot?.()?.byId
        let hasMainViewEntry = false
        if (byId !== undefined && byId !== null && typeof byId === 'object') {
          for (const [id, row] of Object.entries(byId)) {
            if (row === null || typeof row !== 'object') continue
            const retainedBy = (row as Record<string, unknown>)['retainedBy']
            const mainView =
              retainedBy !== null && typeof retainedBy === 'object'
                ? Number((retainedBy as Record<string, unknown>)['mainView'] ?? 0)
                : 0
            if (mainView > 0) {
              hasMainViewEntry = true
              const hostId = metas.get(id)?.hostId
              if (hostId !== undefined) return hostId
            }
          }
        }
        const scopes = svc?.scopes
        if (scopes instanceof Map) {
          if (pendingOpenSessionId !== undefined && scopes.has(pendingOpenSessionId)) {
            pendingOpenSessionId = undefined
          }
          for (const [id, rec] of scopes) {
            const mainView = Number(rec?.retention?.retainedBy?.['mainView'] ?? 0)
            if (mainView > 0) {
              hasMainViewEntry = true
              const hostId = metas.get(id)?.hostId
              if (hostId !== undefined) return hostId
            }
          }
        }
        if (!hasMainViewEntry && pendingOpenSessionId !== undefined) {
          const hostId = metas.get(pendingOpenSessionId)?.hostId
          if (hostId !== undefined) return hostId
        }
        return undefined
      }

      const wrappedCall = async function (
        this: unknown,
        path: string,
        endpoint: string,
        payload?: unknown,
        signal?: AbortSignal,
      ): Promise<unknown> {
        if (endpoint === 'agentPresets/list') {
          const hostId = resolveActiveRemoteHost()
          if (hostId !== undefined && presetsFetcher !== undefined) {
            try {
              const value = await presetsFetcher(hostId)
              return { ok: true, value }
            } catch (err) {
              return {
                ok: false,
                error: {
                  code: 'gateway/internal',
                  message: err instanceof Error ? err.message : String(err),
                },
              }
            }
          }
        }
        return origCall.call(this, path, endpoint, payload, signal)
      }

      rpc.call = wrappedCall
      restorers.set(rpc, () => {
        if (rpc.call === wrappedCall) {
          rpc.call = origCall
        }
      })
    },

    dispose() {
      for (const restore of restorers.values()) {
        try {
          restore()
        } catch {
          // 忽略恢复异常
        }
      }
      restorers.clear()
      hostCatalogs.clear()
      metas.clear()
    },
  }
}
