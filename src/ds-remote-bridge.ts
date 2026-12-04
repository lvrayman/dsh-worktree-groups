/**
 * 宿主侧 `ds-harness-remote` 桥接层。
 *
 * 通过 `ctx.get('dshRemoteClient')` 惰性接入 `ds-harness-remote` 的高阶公共方法，
 * 在不切换本地 DSH 全局连接的前提下，为侧栏 `Remote Host Section` 与内置
 * `Remote Session View` 提供主机发现、连接态管理、工作区/会话读写与完整模式切换能力。
 */

import { randomBytes } from 'node:crypto'

import type { Context } from '@deepseek-ai/cordis'
import {
  createSessionScopedTypertRouter,
  type HostTypertGatewayMutable,
  type RemoteLiveGatewayLike,
  type SessionScopedTypertRouter,
} from './ds-remote-router.js'
import type { ProjectNode, SessionRow, WorkspaceRow } from './types.js'

export const DS_REMOTE_SERVICE_NAME = 'dshRemoteClient'

export const DS_REMOTE_ROUTE_PATHS = {
  hosts: '/dsh-worktree-groups/ds-remote/hosts',
  connect: '/dsh-worktree-groups/ds-remote/connect',
  disconnect: '/dsh-worktree-groups/ds-remote/disconnect',
  workspaceOpen: '/dsh-worktree-groups/ds-remote/workspace-open',
  sessionBind: '/dsh-worktree-groups/ds-remote/session/bind',
  sessions: '/dsh-worktree-groups/ds-remote/sessions',
  sessionRead: '/dsh-worktree-groups/ds-remote/session/read',
  sessionCreate: '/dsh-worktree-groups/ds-remote/session/create',
  sessionSend: '/dsh-worktree-groups/ds-remote/session/send',
  sessionInterrupt: '/dsh-worktree-groups/ds-remote/session/interrupt',
  presets: '/dsh-worktree-groups/ds-remote/presets',
  sessionPreset: '/dsh-worktree-groups/ds-remote/session/preset',
  modelCatalog: '/dsh-worktree-groups/ds-remote/model-catalog',
  switchFull: '/dsh-worktree-groups/ds-remote/switch-full',
} as const

export type DsRemoteErrorCode =
  | 'REMOTE_PLUGIN_UNAVAILABLE'
  | 'REMOTE_NOT_SIGNED_IN'
  | 'INVALID_INPUT'
  | 'REMOTE_CALL_FAILED'

export type DsRemoteHostPhase = 'disconnected' | 'connecting' | 'connected' | 'error'

export interface DsRemoteHostInfo {
  readonly hostId: string
  readonly name: string
  readonly platform?: string
  readonly online: boolean
}

export interface DsRemoteWorkspace {
  readonly backend: string
  readonly workspaceId: string
  readonly path: string
  readonly title: string
}

export interface DsRemoteUnavailableBackend {
  readonly backend: string
  readonly code: string
}

export type DsRemoteTreeMode = 'tier1' | 'tier2' | 'flat'

export interface DsRemoteTreeData {
  readonly projects: readonly ProjectNode[]
  readonly ungrouped: readonly SessionRow[]
  readonly workspaceByPath: Readonly<Record<string, string>>
  readonly archivedSessionIds: readonly string[]
}

export interface DsRemoteHostStateSnapshot {
  readonly hostId: string
  readonly phase: DsRemoteHostPhase
  readonly workspaces: readonly DsRemoteWorkspace[]
  readonly unavailable: readonly DsRemoteUnavailableBackend[]
  readonly treeMode?: DsRemoteTreeMode
  readonly projects?: readonly ProjectNode[]
  readonly ungrouped?: readonly SessionRow[]
  readonly workspaceByPath?: Readonly<Record<string, string>>
  readonly archivedSessionIds?: readonly string[]
  readonly fetchedAt?: number
  readonly error?: string
  readonly errorCode?: DsRemoteErrorCode
}

export interface DsRemoteToolRemoteHandle {
  readonly features?: {
    readonly remoteGateway?: boolean
    readonly pluginRoute?: boolean
  }
  readonly client?: {
    rpc?: (method: string, payload: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>
    close?: () => Promise<void>
    onClose?: (fn: () => void) => () => void
  }
}

export interface DsRemoteClientLike {
  identity?: unknown
  ensureIdentity?: () => Promise<unknown>
  status?: () => unknown
  devices?: (signal?: AbortSignal) => Promise<unknown>
  discoverToolWorkspaces?: (hostId: string, signal?: AbortSignal) => Promise<unknown>
  gatewaySwitch?: {
    runtime?: HostTypertGatewayMutable
  }
  connection?: {
    connect?: (
      hostId: string,
      signal: AbortSignal,
      options?: { background?: boolean },
    ) => Promise<DsRemoteToolRemoteHandle>
  }
  remoteTypertGateway?: (remote: DsRemoteToolRemoteHandle) => RemoteLiveGatewayLike
  withToolRemote?: <T>(
    hostId: string,
    signal: AbortSignal,
    fn: (remote: DsRemoteToolRemoteHandle, activeSignal: AbortSignal) => Promise<T>,
  ) => Promise<T>
  runSessionTool?: (operation: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>
  setMode?: (mode: 'local' | 'remote', targetDeviceId?: string, signal?: AbortSignal) => Promise<unknown>
}

export interface DsRemoteUnaryGateway {
  invoke(request: {
    namespace: string
    method: string
    args?: Record<string, unknown>
    signal?: AbortSignal
  }): Promise<unknown>
  stream?: (request: {
    namespace: string
    method: string
    args?: Record<string, unknown>
    signal?: AbortSignal
  }) => Promise<AsyncIterable<unknown>>
}

export interface DsRemoteHostManagerOptions {
  /** Tier 2 回退建树器：当远端主机未安装 `dsh-worktree-groups` 时，经远端网关扫描重建 worktree 树。 */
  readonly buildGatewayTree?: (
    gateway: DsRemoteUnaryGateway,
    targetKey: string,
    preloadedWorkspaces?: readonly WorkspaceRow[],
    signal?: AbortSignal,
  ) => Promise<DsRemoteTreeData>
}

interface InternalHostState {
  phase: DsRemoteHostPhase
  workspaces: DsRemoteWorkspace[]
  unavailable: DsRemoteUnavailableBackend[]
  treeMode?: DsRemoteTreeMode
  projects?: ProjectNode[]
  ungrouped?: SessionRow[]
  workspaceByPath?: Record<string, string>
  archivedSessionIds?: string[]
  fetchedAt?: number
  error?: string
  errorCode?: DsRemoteErrorCode
  controller?: AbortController
  liveRemote?: DsRemoteToolRemoteHandle
  liveGateway?: RemoteLiveGatewayLike
  unsubClose?: () => void
}

const DEFAULT_TIMEOUT_MS = 30_000

/** 生成符合 `ds-harness-remote` 约束（16–128 字符，仅字母/数字/`_`/`-`）的操作键。 */
export function generateOperationId(prefix = 'dshwg'): string {
  const ts = Date.now().toString(36)
  const rand = randomBytes(8).toString('hex')
  return `${prefix}_${ts}_${rand}`
}

/** 惰性获取 `ds-harness-remote` 提供的客户端运行时服务；缺失时返回 `undefined`。 */
export function getDsRemoteClient(ctx: Context): DsRemoteClientLike | undefined {
  let service: unknown
  try {
    const get = (ctx as unknown as { get?: (name: string) => unknown }).get
    if (typeof get === 'function') service = get.call(ctx, DS_REMOTE_SERVICE_NAME)
  } catch {
    // 忽略并走属性兜底
  }
  if (service === undefined) {
    try {
      service = (ctx as unknown as Record<string, unknown>)[DS_REMOTE_SERVICE_NAME]
    } catch {
      service = undefined
    }
  }
  if (service === null || typeof service !== 'object') return undefined
  return service as DsRemoteClientLike
}

function classifyRemoteError(error: unknown): { code: DsRemoteErrorCode; message: string } {
  const raw = error instanceof Error ? error.message : String(error ?? 'Unknown remote error')
  const lower = raw.toLowerCase()
  if (
    lower.includes('sign in') ||
    lower.includes('login') ||
    lower.includes('not signed in') ||
    lower.includes('unauthenticated') ||
    lower.includes('authorization') ||
    lower.includes('unauthorized') ||
    lower.includes('remote_unavailable') ||
    lower.includes('no identity') ||
    lower.includes('credential')
  ) {
    return { code: 'REMOTE_NOT_SIGNED_IN', message: raw }
  }
  return { code: 'REMOTE_CALL_FAILED', message: raw }
}

function readGlobalMode(client: DsRemoteClientLike | undefined): {
  globalMode: 'local' | 'remote'
  activeTargetDeviceId?: string
} {
  if (client === undefined || typeof client.status !== 'function') {
    return { globalMode: 'local' }
  }
  try {
    const st = client.status()
    if (st !== null && typeof st === 'object') {
      const rec = st as Record<string, unknown>
      const mode = rec['mode'] === 'remote' ? 'remote' : 'local'
      const target = rec['target']
      const targetId =
        target !== null && typeof target === 'object' && typeof (target as Record<string, unknown>)['deviceId'] === 'string'
          ? ((target as Record<string, unknown>)['deviceId'] as string)
          : typeof rec['connectedTargetDeviceId'] === 'string'
            ? (rec['connectedTargetDeviceId'] as string)
            : undefined
      return targetId !== undefined ? { globalMode: mode, activeTargetDeviceId: targetId } : { globalMode: mode }
    }
  } catch {
    // 降级为 local
  }
  return { globalMode: 'local' }
}

function normalizeHosts(raw: unknown): DsRemoteHostInfo[] {
  if (!Array.isArray(raw)) return []
  const out: DsRemoteHostInfo[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const hostId =
      typeof rec['deviceId'] === 'string'
        ? rec['deviceId'].trim()
        : typeof rec['hostId'] === 'string'
          ? rec['hostId'].trim()
          : ''
    if (hostId === '') continue
    const name = typeof rec['name'] === 'string' && rec['name'].trim() !== '' ? rec['name'].trim() : hostId
    const platform = typeof rec['platform'] === 'string' ? rec['platform'] : undefined
    const online = rec['online'] === true
    out.push({ hostId, name, ...(platform !== undefined ? { platform } : {}), online })
  }
  return out
}

function normalizeWorkspaces(raw: unknown): {
  workspaces: DsRemoteWorkspace[]
  unavailable: DsRemoteUnavailableBackend[]
} {
  if (raw === null || typeof raw !== 'object') {
    return { workspaces: [], unavailable: [] }
  }
  const rec = raw as Record<string, unknown>
  const workspaces: DsRemoteWorkspace[] = []
  if (Array.isArray(rec['workspaces'])) {
    for (const item of rec['workspaces']) {
      if (item === null || typeof item !== 'object') continue
      const ws = item as Record<string, unknown>
      const backend = typeof ws['backend'] === 'string' ? ws['backend'].trim() : ''
      const workspaceId = typeof ws['workspaceId'] === 'string' ? ws['workspaceId'].trim() : ''
      const path = typeof ws['path'] === 'string' ? ws['path'] : ''
      const title =
        typeof ws['title'] === 'string' && ws['title'].trim() !== ''
          ? ws['title'].trim()
          : path.split(/[\\/]/).filter(Boolean).pop() || workspaceId
      if (backend === '' || workspaceId === '') continue
      workspaces.push({ backend, workspaceId, path, title })
    }
  }
  const unavailable: DsRemoteUnavailableBackend[] = []
  if (Array.isArray(rec['unavailable'])) {
    for (const item of rec['unavailable']) {
      if (item === null || typeof item !== 'object') continue
      const u = item as Record<string, unknown>
      if (typeof u['backend'] === 'string' && typeof u['code'] === 'string') {
        unavailable.push({ backend: u['backend'], code: u['code'] })
      }
    }
  }
  return { workspaces, unavailable }
}

function createScopedSignal(parent?: AbortSignal, timeoutMs = DEFAULT_TIMEOUT_MS): {
  signal: AbortSignal
  cleanup: () => void
} {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('Remote request timeout')), timeoutMs)
  const onParentAbort = () => controller.abort(parent?.reason)
  if (parent !== undefined) {
    if (parent.aborted) controller.abort(parent.reason)
    else parent.addEventListener('abort', onParentAbort, { once: true })
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onParentAbort)
    },
  }
}

export interface DsRemoteHostManager {
  listHosts(signal?: AbortSignal): Promise<{
    ok: boolean
    available: boolean
    globalMode: 'local' | 'remote'
    activeTargetDeviceId?: string
    hosts: DsRemoteHostInfo[]
    states: Record<string, DsRemoteHostStateSnapshot>
    code?: DsRemoteErrorCode
    message?: string
  }>
  connectHost(
    hostId: string,
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean
    state?: DsRemoteHostStateSnapshot
    code?: DsRemoteErrorCode
    message?: string
  }>
  disconnectHost(hostId: string): {
    ok: boolean
    state: DsRemoteHostStateSnapshot
  }
  openWorkspace(
    input: { hostId: string; path: string },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; workspaceId?: string; code?: DsRemoteErrorCode; message?: string }>
  bindSession(input: { hostId: string; sessionId: string; workspaceId?: string }): {
    ok: boolean
    nativeRouting: boolean
    routerReady?: boolean
    hasLiveGateway?: boolean
    code?: DsRemoteErrorCode
    message?: string
  }
  readonly router: SessionScopedTypertRouter
  listSessions(
    input: { hostId: string; backend: string; workspaceId: string; offset?: number; limit?: number },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  readSession(
    input: {
      hostId: string
      backend: string
      workspaceId: string
      sessionId: string
      cursor?: { beforeSeq: number; throughSeq: number }
      maxMessages?: number
    },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  createSession(
    input: { hostId: string; backend: string; workspaceId: string; preset?: string },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  sendMessage(
    input: { hostId: string; backend: string; workspaceId: string; sessionId: string; message: string },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  interruptSession(
    input: { hostId: string; backend: string; workspaceId: string; sessionId: string },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  listPresets(
    input: { hostId: string; workspaceId?: string },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  selectPreset(
    input: { hostId: string; workspaceId: string; sessionId: string; preset: string },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  getModelCatalog(
    hostId: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  switchFullRemote(
    hostId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; code?: DsRemoteErrorCode; message?: string }>
}

function createUnaryGatewayAdapter(
  rpc: (method: string, payload: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>,
): DsRemoteUnaryGateway {
  return {
    async invoke(request) {
      const raw = await rpc(
        'harness.remote.call',
        {
          endpoint: `${request.namespace}/${request.method}`,
          payload: { args: request.args ?? {} },
        },
        request.signal,
      )
      if (raw !== null && typeof raw === 'object') {
        const rec = raw as Record<string, unknown>
        if (rec['ok'] === true) return rec['value']
        if (rec['ok'] === false) {
          const err = rec['error']
          const msg =
            typeof err === 'string'
              ? err
              : err !== null && typeof err === 'object' && typeof (err as Record<string, unknown>)['message'] === 'string'
                ? ((err as Record<string, unknown>)['message'] as string)
                : 'Remote gateway invoke failed'
          throw new Error(msg)
        }
      }
      return raw
    },
  }
}

export function createDsRemoteHostManager(
  ctx: Context,
  options: DsRemoteHostManagerOptions = {},
): DsRemoteHostManager {
  const states = new Map<string, InternalHostState>()

  const router: SessionScopedTypertRouter = createSessionScopedTypertRouter({
    isFullRemoteMode: () => readGlobalMode(getDsRemoteClient(ctx)).globalMode === 'remote',
    resolveHostGateway: (hostId) => states.get(hostId)?.liveGateway,
  })

  const resolveTypertGateway = (): HostTypertGatewayMutable | undefined => {
    const readFrom = (targetCtx: unknown): HostTypertGatewayMutable | undefined => {
      if (targetCtx === null || typeof targetCtx !== 'object') return undefined
      const rec = targetCtx as {
        get?: (name: string, strict?: boolean) => unknown
        typertGateway?: unknown
      }
      try {
        if (typeof rec.get === 'function') {
          const direct = rec.get.call(targetCtx, 'typertGateway')
          if (direct !== null && typeof direct === 'object') return direct as HostTypertGatewayMutable
          if (rec.get.length >= 2) {
            const nonStrict = rec.get.call(targetCtx, 'typertGateway', false)
            if (nonStrict !== null && typeof nonStrict === 'object') return nonStrict as HostTypertGatewayMutable
          }
        }
      } catch {
        // 忽略并走兜底
      }
      if (rec.typertGateway !== null && typeof rec.typertGateway === 'object') {
        return rec.typertGateway as HostTypertGatewayMutable
      }
      return undefined
    }

    const direct = readFrom(ctx)
    if (direct !== undefined) return direct
    const root = (ctx as unknown as { root?: unknown }).root
    if (root !== undefined && root !== ctx) {
      const fromRoot = readFrom(root)
      if (fromRoot !== undefined) return fromRoot
    }
    const fromRemoteSwitch = getDsRemoteClient(ctx)?.gatewaySwitch?.runtime
    if (fromRemoteSwitch !== null && typeof fromRemoteSwitch === 'object') {
      return fromRemoteSwitch
    }
    return undefined
  }

  let installedGateway: HostTypertGatewayMutable | undefined
  const ensureRouterInstalled = (): boolean => {
    try {
      const gw = resolveTypertGateway()
      if (gw !== undefined) {
        if (installedGateway !== gw) {
          router.install(gw)
          installedGateway = gw
        }
        return true
      }
    } catch {
      // 宿主无 typertGateway（如纯单测环境）时静默跳过
    }
    return installedGateway !== undefined
  }
  // 延迟到首次连接/绑定远端主机时再挂载路由器：
  // 1) 未使用远程分区时完全不触碰 typertGateway；
  // 2) 确保挂载发生在 ds-harness-remote 完成 TypertGatewaySwitch.install() 之后。

  // 按 hostId 串行化回退工具调用，避免同一设备 ID 并发握手触发 CONNECTION_REPLACED (4003)
  const toolQueues = new Map<string, Promise<unknown>>()
  const serializeByHost = async <T>(hostId: string, fn: () => Promise<T>): Promise<T> => {
    const key = hostId || '__default__'
    const prev = toolQueues.get(key) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(fn)
    toolQueues.set(key, next)
    try {
      return await next
    } finally {
      if (toolQueues.get(key) === next) toolQueues.delete(key)
    }
  }

  const getOrCreateState = (hostId: string): InternalHostState => {
    let st = states.get(hostId)
    if (st === undefined) {
      st = { phase: 'disconnected', workspaces: [], unavailable: [] }
      states.set(hostId, st)
    }
    return st
  }

  const closeLiveConnection = (hostId: string, st: InternalHostState): void => {
    try {
      st.unsubClose?.()
    } catch {
      // 忽略取消订阅异常
    }
    delete st.unsubClose
    const remote = st.liveRemote
    delete st.liveRemote
    delete st.liveGateway
    router.unbindHost(hostId)
    if (typeof remote?.client?.close === 'function') {
      void remote.client.close().catch(() => undefined)
    }
  }

  const bindTreeEntities = (
    hostId: string,
    treeData: DsRemoteTreeData | undefined,
    workspaces: readonly DsRemoteWorkspace[],
  ): void => {
    for (const ws of workspaces) {
      if (ws.backend === 'harness' && ws.workspaceId !== '') {
        router.bindWorkspace(hostId, ws.workspaceId)
      }
    }
    if (treeData === undefined) return
    for (const wsId of Object.values(treeData.workspaceByPath ?? {})) {
      if (typeof wsId === 'string' && wsId !== '') router.bindWorkspace(hostId, wsId)
    }
    for (const proj of treeData.projects ?? []) {
      const fallbackWsId =
        typeof proj.key === 'string' && proj.key.startsWith('ws:') ? proj.key.slice('ws:'.length) : undefined
      if (fallbackWsId !== undefined) router.bindWorkspace(hostId, fallbackWsId)
      for (const wt of proj.worktrees ?? []) {
        const wtWsId = wt.workspaceId ?? treeData.workspaceByPath?.[wt.path] ?? fallbackWsId
        if (wtWsId !== undefined) router.bindWorkspace(hostId, wtWsId)
        for (const s of wt.sessions ?? []) router.bindSession(hostId, s.sessionId, wtWsId)
      }
      for (const s of proj.history ?? []) router.bindSession(hostId, s.sessionId, fallbackWsId)
      for (const s of proj.flatSessions ?? []) router.bindSession(hostId, s.sessionId, fallbackWsId)
    }
    for (const s of treeData.ungrouped ?? []) router.bindSession(hostId, s.sessionId)
  }

  const loadTreeOverRemote = async (
    hostId: string,
    remote: DsRemoteToolRemoteHandle,
    liveGateway: RemoteLiveGatewayLike | undefined,
    preloadedHarnessWorkspaces: readonly WorkspaceRow[] | undefined,
    activeSignal: AbortSignal,
  ): Promise<{ mode: DsRemoteTreeMode; data: DsRemoteTreeData } | undefined> => {
    const rpc = remote.client?.rpc
    if (typeof rpc !== 'function') return undefined

    // Tier 1：远端主机也安装了 dsh-worktree-groups 时直接取完整 worktree 树
    if (remote.features?.pluginRoute !== false) {
      try {
        const rawPlugin = await rpc(
          'plugin.route.call',
          { route: 'dsh-worktree-groups', body: { endpoint: 'tree', payload: {} } },
          activeSignal,
        )
        if (rawPlugin !== null && typeof rawPlugin === 'object') {
          const rec = rawPlugin as Record<string, unknown>
          const status = typeof rec['status'] === 'number' ? rec['status'] : 200
          const json = rec['json']
          if (
            status >= 200 &&
            status < 300 &&
            json !== null &&
            typeof json === 'object' &&
            (json as Record<string, unknown>)['ok'] === true &&
            Array.isArray((json as Record<string, unknown>)['projects'])
          ) {
            const jp = json as Record<string, unknown>
            return {
              mode: 'tier1',
              data: {
                projects: jp['projects'] as ProjectNode[],
                ungrouped: Array.isArray(jp['ungrouped']) ? (jp['ungrouped'] as SessionRow[]) : [],
                workspaceByPath:
                  jp['workspaceByPath'] !== null && typeof jp['workspaceByPath'] === 'object'
                    ? (jp['workspaceByPath'] as Record<string, string>)
                    : {},
                archivedSessionIds: Array.isArray(jp['archivedSessionIds'])
                  ? (jp['archivedSessionIds'] as string[])
                  : [],
              },
            }
          }
        }
      } catch {
        // Tier 1 不可用，降级到 Tier 2
      }
    }

    // Tier 2：远端未安装本插件时，经远端网关重建 worktree 树
    if (remote.features?.remoteGateway !== false && typeof options.buildGatewayTree === 'function') {
      const gateway: DsRemoteUnaryGateway =
        liveGateway !== undefined && typeof liveGateway.invoke === 'function'
          ? {
              invoke: (req) => liveGateway.invoke!(req),
              ...(typeof liveGateway.open === 'function'
                ? {
                    stream: (req) =>
                      liveGateway.open!(
                        `${req.namespace}/${req.method}`,
                        { args: req.args ?? {} },
                        req.signal ?? new AbortController().signal,
                      ),
                  }
                : {}),
            }
          : createUnaryGatewayAdapter(rpc.bind(remote.client))
      const data = await options.buildGatewayTree(
        gateway,
        `ds-remote:${hostId}`,
        preloadedHarnessWorkspaces,
        activeSignal,
      )
      return { mode: 'tier2', data }
    }

    return undefined
  }

  const snapshotOf = (hostId: string, st: InternalHostState): DsRemoteHostStateSnapshot => ({
    hostId,
    phase: st.phase,
    workspaces: st.workspaces,
    unavailable: st.unavailable,
    ...(st.treeMode !== undefined ? { treeMode: st.treeMode } : {}),
    ...(st.projects !== undefined ? { projects: st.projects } : {}),
    ...(st.ungrouped !== undefined ? { ungrouped: st.ungrouped } : {}),
    ...(st.workspaceByPath !== undefined ? { workspaceByPath: st.workspaceByPath } : {}),
    ...(st.archivedSessionIds !== undefined ? { archivedSessionIds: st.archivedSessionIds } : {}),
    ...(st.fetchedAt !== undefined ? { fetchedAt: st.fetchedAt } : {}),
    ...(st.error !== undefined ? { error: st.error } : {}),
    ...(st.errorCode !== undefined ? { errorCode: st.errorCode } : {}),
  })

  const allSnapshots = (): Record<string, DsRemoteHostStateSnapshot> => {
    const out: Record<string, DsRemoteHostStateSnapshot> = {}
    for (const [hostId, st] of states) {
      out[hostId] = snapshotOf(hostId, st)
    }
    return out
  }

  async function runTool(
    operation: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const hostKey = typeof args['hostId'] === 'string' ? args['hostId'] : '__default__'
    // 若该主机已持有持久化后台连接，禁止再通过 runSessionTool 另起短连接顶掉主连接（WebSocket 4003）
    if (args['backend'] === 'harness' && states.get(hostKey)?.liveGateway !== undefined) {
      return {
        ok: false,
        code: 'REMOTE_CALL_FAILED',
        message: '该远端主机已启用原生直通连接，请直接在 DSH 原生会话窗口操作。',
      }
    }
    return serializeByHost(hostKey, async () => {
      const client = getDsRemoteClient(ctx)
      if (client === undefined || typeof client.runSessionTool !== 'function') {
        return {
          ok: false,
          code: 'REMOTE_PLUGIN_UNAVAILABLE',
          message: 'ds-harness-remote 插件未安装或未启用',
        }
      }
      const scoped = createScopedSignal(signal)
      try {
        const result = await client.runSessionTool(operation, args, scoped.signal)
        if (result !== null && typeof result === 'object') {
          return { ok: true, ...(result as Record<string, unknown>) }
        }
        return { ok: true, result }
      } catch (error) {
        const classified = classifyRemoteError(error)
        return { ok: false, code: classified.code, message: classified.message }
      } finally {
        scoped.cleanup()
      }
    })
  }

  return {
    async listHosts(signal) {
      const client = getDsRemoteClient(ctx)
      const { globalMode, activeTargetDeviceId } = readGlobalMode(client)
      if (client === undefined || typeof client.devices !== 'function') {
        return {
          ok: false,
          available: false,
          globalMode,
          ...(activeTargetDeviceId !== undefined ? { activeTargetDeviceId } : {}),
          hosts: [],
          states: allSnapshots(),
          code: 'REMOTE_PLUGIN_UNAVAILABLE',
          message: 'ds-harness-remote 插件未安装或未启用',
        }
      }
      const scoped = createScopedSignal(signal, 15_000)
      try {
        const raw = await client.devices(scoped.signal)
        return {
          ok: true,
          available: true,
          globalMode,
          ...(activeTargetDeviceId !== undefined ? { activeTargetDeviceId } : {}),
          hosts: normalizeHosts(raw),
          states: allSnapshots(),
        }
      } catch (error) {
        const classified = classifyRemoteError(error)
        return {
          ok: false,
          available: true,
          globalMode,
          ...(activeTargetDeviceId !== undefined ? { activeTargetDeviceId } : {}),
          hosts: [],
          states: allSnapshots(),
          code: classified.code,
          message: classified.message,
        }
      } finally {
        scoped.cleanup()
      }
    },

    async connectHost(hostId, signal) {
      const trimmed = typeof hostId === 'string' ? hostId.trim() : ''
      if (trimmed === '') {
        return { ok: false, code: 'INVALID_INPUT', message: 'hostId 不能为空' }
      }
      const client = getDsRemoteClient(ctx)
      if (
        client === undefined ||
        (typeof client.connection?.connect !== 'function' && typeof client.discoverToolWorkspaces !== 'function')
      ) {
        return {
          ok: false,
          code: 'REMOTE_PLUGIN_UNAVAILABLE',
          message: 'ds-harness-remote 插件未安装或未启用',
        }
      }
      const st = getOrCreateState(trimmed)
      const isRefresh = st.phase === 'connected' && st.liveRemote !== undefined
      st.controller?.abort()
      const hostController = new AbortController()
      st.controller = hostController
      if (!isRefresh) {
        st.phase = 'connecting'
        delete st.error
        delete st.errorCode
      }

      const combined = signal !== undefined ? AbortSignal.any([signal, hostController.signal]) : hostController.signal
      const scoped = createScopedSignal(combined, 45_000)
      try {
        let workspaces: DsRemoteWorkspace[] = []
        let unavailable: DsRemoteUnavailableBackend[] = []
        let treeMode: DsRemoteTreeMode = 'flat'
        let treeData: DsRemoteTreeData | undefined

        // 优先走单一持久化后台连接（彻底消除并发握手导致的 CONNECTION_REPLACED 4003，并支撑原生对话直通）
        if (typeof client.connection?.connect === 'function') {
          let liveRemote = st.liveRemote
          let liveGateway = st.liveGateway
          if (liveRemote === undefined) {
            if (client.identity === undefined && typeof client.ensureIdentity === 'function') {
              await client.ensureIdentity()
            }
            liveRemote = await client.connection.connect(trimmed, scoped.signal, { background: true })
            if (st.controller !== hostController || hostController.signal.aborted) {
              void liveRemote.client?.close?.().catch(() => undefined)
              return { ok: false, state: snapshotOf(trimmed, st), code: 'REMOTE_CALL_FAILED', message: '连接已取消' }
            }
            liveGateway =
              typeof client.remoteTypertGateway === 'function'
                ? client.remoteTypertGateway(liveRemote)
                : typeof liveRemote.client?.rpc === 'function'
                  ? createUnaryGatewayAdapter(liveRemote.client.rpc.bind(liveRemote.client))
                  : undefined
            st.liveRemote = liveRemote
            if (liveGateway !== undefined) st.liveGateway = liveGateway
            if (typeof liveRemote.client?.onClose === 'function') {
              const capturedRemote = liveRemote
              st.unsubClose = liveRemote.client.onClose(() => {
                if (st.liveRemote === capturedRemote) {
                  delete st.liveRemote
                  delete st.liveGateway
                  delete st.unsubClose
                  router.unbindHost(trimmed)
                  if (st.phase === 'connected') {
                    st.phase = 'error'
                    st.error = '远端连接已断开，请点击重试连接'
                  }
                }
              })
            }
          }

          const loaded = await loadTreeOverRemote(trimmed, liveRemote, liveGateway, undefined, scoped.signal)
          if (loaded !== undefined) {
            treeMode = loaded.mode
            treeData = loaded.data
            workspaces = Object.entries(loaded.data.workspaceByPath).map(([path, workspaceId]) => ({
              backend: 'harness',
              workspaceId,
              path,
              title: path.split(/[\\/]/).filter(Boolean).pop() || workspaceId,
            }))
          }
        } else if (typeof client.discoverToolWorkspaces === 'function') {
          const raw = await client.discoverToolWorkspaces(trimmed, scoped.signal)
          if (st.controller !== hostController || hostController.signal.aborted) {
            return { ok: false, state: snapshotOf(trimmed, st), code: 'REMOTE_CALL_FAILED', message: '连接已取消' }
          }
          const normalized = normalizeWorkspaces(raw)
          workspaces = normalized.workspaces
          unavailable = normalized.unavailable

          if (typeof client.withToolRemote === 'function') {
            try {
              const harnessWorkspaces: WorkspaceRow[] = normalized.workspaces
                .filter((ws) => ws.backend === 'harness')
                .map((ws) => ({
                  workspaceId: ws.workspaceId,
                  path: ws.path,
                  title: ws.title,
                  createdAt: '',
                  updatedAt: '',
                }))
              const loaded = await client.withToolRemote(trimmed, scoped.signal, (remote, activeSignal) =>
                loadTreeOverRemote(trimmed, remote, undefined, harnessWorkspaces, activeSignal),
              )
              if (loaded !== undefined) {
                treeMode = loaded.mode
                treeData = loaded.data
              }
            } catch {
              // worktree 建树失败不影响基本连接，自动回退为 flat 列表
            }
          }
        }

        if (st.controller !== hostController || hostController.signal.aborted) {
          return { ok: false, state: snapshotOf(trimmed, st), code: 'REMOTE_CALL_FAILED', message: '连接已取消' }
        }
        st.phase = 'connected'
        st.workspaces = workspaces
        st.unavailable = unavailable
        st.treeMode = treeMode
        if (treeData !== undefined) {
          st.projects = [...treeData.projects]
          st.ungrouped = [...treeData.ungrouped]
          st.workspaceByPath = { ...treeData.workspaceByPath }
          st.archivedSessionIds = [...treeData.archivedSessionIds]
        } else {
          delete st.projects
          delete st.ungrouped
          delete st.workspaceByPath
          delete st.archivedSessionIds
        }
        bindTreeEntities(trimmed, treeData, workspaces)
        ensureRouterInstalled()
        router.attachHostEvents(trimmed)
        st.fetchedAt = Date.now()
        delete st.error
        delete st.errorCode
        return { ok: true, state: snapshotOf(trimmed, st) }
      } catch (error) {
        const classified = classifyRemoteError(error)
        if (st.controller === hostController) {
          if (isRefresh && st.liveRemote !== undefined) {
            st.phase = 'connected'
          } else {
            st.phase = 'error'
            st.error = classified.message
            st.errorCode = classified.code
          }
        }
        return { ok: false, state: snapshotOf(trimmed, st), code: classified.code, message: classified.message }
      } finally {
        scoped.cleanup()
      }
    },

    disconnectHost(hostId) {
      const trimmed = typeof hostId === 'string' ? hostId.trim() : ''
      const st = getOrCreateState(trimmed)
      st.controller?.abort()
      delete st.controller
      closeLiveConnection(trimmed, st)
      st.phase = 'disconnected'
      delete st.error
      delete st.errorCode
      return { ok: true, state: snapshotOf(trimmed, st) }
    },

    bindSession(input) {
      const hostId = typeof input.hostId === 'string' ? input.hostId.trim() : ''
      const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : ''
      if (hostId === '' || sessionId === '') {
        return { ok: false, nativeRouting: false, code: 'INVALID_INPUT', message: '缺少 hostId 或 sessionId' }
      }
      const routerReady = ensureRouterInstalled()
      router.bindSession(hostId, sessionId, input.workspaceId)
      const st = states.get(hostId)
      const hasLiveGateway = st?.liveGateway !== undefined
      if (routerReady && hasLiveGateway) {
        router.attachHostEvents(hostId)
      }
      return {
        ok: true,
        nativeRouting: routerReady && hasLiveGateway,
        routerReady,
        hasLiveGateway,
      }
    },

    router,

    async openWorkspace(input, signal) {
      const hostId = typeof input.hostId === 'string' ? input.hostId.trim() : ''
      const path = typeof input.path === 'string' ? input.path.trim() : ''
      if (hostId === '' || path === '') {
        return { ok: false, code: 'INVALID_INPUT', message: '缺少 hostId 或 path' }
      }
      const st = states.get(hostId)
      const scoped = createScopedSignal(signal, 30_000)
      try {
        let created: unknown
        if (typeof st?.liveGateway?.invoke === 'function') {
          created = await st.liveGateway.invoke({
            namespace: 'workspace',
            method: 'create',
            args: { request: { path } },
            signal: scoped.signal,
          })
        } else {
          const client = getDsRemoteClient(ctx)
          if (client === undefined || typeof client.withToolRemote !== 'function') {
            return {
              ok: false,
              code: 'REMOTE_PLUGIN_UNAVAILABLE',
              message: 'ds-harness-remote 插件未安装或不支持后台工作区注册',
            }
          }
          created = await client.withToolRemote(hostId, scoped.signal, async (remote, activeSignal) => {
            const rpc = remote.client?.rpc
            if (typeof rpc !== 'function') throw new Error('远端 RPC 不可用')
            const gateway = createUnaryGatewayAdapter(rpc.bind(remote.client))
            return gateway.invoke({
              namespace: 'workspace',
              method: 'create',
              args: { request: { path } },
              signal: activeSignal,
            })
          })
        }
        if (created !== null && typeof created === 'object') {
          const rec = created as Record<string, unknown>
          const ws =
            rec['workspace'] !== null && typeof rec['workspace'] === 'object'
              ? (rec['workspace'] as Record<string, unknown>)
              : rec
          const workspaceId =
            typeof ws['workspaceId'] === 'string' ? ws['workspaceId'] : typeof ws['id'] === 'string' ? ws['id'] : ''
          if (workspaceId !== '') {
            if (st !== undefined) {
              st.workspaceByPath = { ...(st.workspaceByPath ?? {}), [path]: workspaceId }
            }
            router.bindWorkspace(hostId, workspaceId)
            return { ok: true, workspaceId }
          }
        }
        return { ok: false, code: 'REMOTE_CALL_FAILED', message: '远端未返回 workspaceId' }
      } catch (error) {
        const classified = classifyRemoteError(error)
        return { ok: false, code: classified.code, message: classified.message }
      } finally {
        scoped.cleanup()
      }
    },

    async listSessions(input, signal) {
      if (!input.hostId?.trim() || !input.backend?.trim() || !input.workspaceId?.trim()) {
        return { ok: false, code: 'INVALID_INPUT', message: '缺少 hostId / backend / workspaceId' }
      }
      return runTool(
        'remote_list_sessions',
        {
          hostId: input.hostId.trim(),
          backend: input.backend.trim(),
          workspaceId: input.workspaceId.trim(),
          ...(typeof input.offset === 'number' ? { offset: input.offset } : {}),
          ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
        },
        signal,
      )
    },

    async readSession(input, signal) {
      if (!input.hostId?.trim() || !input.backend?.trim() || !input.workspaceId?.trim() || !input.sessionId?.trim()) {
        return { ok: false, code: 'INVALID_INPUT', message: '缺少必要会话定位参数' }
      }
      return runTool(
        'remote_read_session',
        {
          hostId: input.hostId.trim(),
          backend: input.backend.trim(),
          workspaceId: input.workspaceId.trim(),
          sessionId: input.sessionId.trim(),
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
          ...(typeof input.maxMessages === 'number' ? { maxMessages: input.maxMessages } : {}),
        },
        signal,
      )
    },

    async createSession(input, signal) {
      if (!input.hostId?.trim() || !input.backend?.trim() || !input.workspaceId?.trim()) {
        return { ok: false, code: 'INVALID_INPUT', message: '缺少 hostId / backend / workspaceId' }
      }
      const hostId = input.hostId.trim()
      const backend = input.backend.trim()
      const workspaceId = input.workspaceId.trim()
      const st = states.get(hostId)
      if (backend === 'harness' && typeof st?.liveGateway?.dispatch === 'function') {
        const scoped = createScopedSignal(signal, 30_000)
        try {
          const createReq: Record<string, unknown> = { workspaceId }
          if (typeof input.preset === 'string' && input.preset.trim() !== '') {
            createReq['agentPreset'] = input.preset.trim()
          }
          const raw = await st.liveGateway.dispatch(
            'session/create',
            { args: { request: createReq } },
            scoped.signal,
          )
          if (raw !== null && typeof raw === 'object') {
            const rec = raw as Record<string, unknown>
            if (rec['ok'] === true && rec['value'] !== null && typeof rec['value'] === 'object') {
              const val = rec['value'] as Record<string, unknown>
              const nested = val['session'] !== null && typeof val['session'] === 'object'
                ? (val['session'] as Record<string, unknown>)
                : val
              const sessionId =
                typeof nested['sessionId'] === 'string'
                  ? nested['sessionId']
                  : typeof nested['id'] === 'string'
                    ? nested['id']
                    : ''
              if (sessionId !== '') {
                const routerReady = ensureRouterInstalled()
                router.bindSession(hostId, sessionId, workspaceId)
                if (routerReady) {
                  router.attachHostEvents(hostId)
                }
                return { ok: true, sessionId, nativeRouting: routerReady }
              }
            }
          }
          return { ok: false, code: 'REMOTE_CALL_FAILED', message: '远端创建会话失败' }
        } catch (error) {
          const classified = classifyRemoteError(error)
          return { ok: false, code: classified.code, message: classified.message }
        } finally {
          scoped.cleanup()
        }
      }

      const res = await runTool(
        'remote_create_session',
        {
          hostId,
          backend,
          workspaceId,
          operationId: generateOperationId('create'),
          ...(typeof input.preset === 'string' && input.preset.trim() !== '' ? { preset: input.preset.trim() } : {}),
        },
        signal,
      )
      if (res['ok'] === true && typeof res['sessionId'] === 'string') {
        router.bindSession(hostId, res['sessionId'], workspaceId)
      }
      if (res['ok'] === true && res['status'] === 'rejected') {
        return {
          ok: false,
          code: 'REMOTE_CALL_FAILED',
          message: typeof res['reason'] === 'string' ? res['reason'] : '远端拒绝创建会话',
          receipt: res,
        }
      }
      return res
    },

    async sendMessage(input, signal) {
      if (
        !input.hostId?.trim() ||
        !input.backend?.trim() ||
        !input.workspaceId?.trim() ||
        !input.sessionId?.trim() ||
        typeof input.message !== 'string' ||
        input.message.trim() === ''
      ) {
        return { ok: false, code: 'INVALID_INPUT', message: '消息内容或会话参数无效' }
      }
      const res = await runTool(
        'remote_send_message',
        {
          hostId: input.hostId.trim(),
          backend: input.backend.trim(),
          workspaceId: input.workspaceId.trim(),
          sessionId: input.sessionId.trim(),
          operationId: generateOperationId('send'),
          message: input.message,
        },
        signal,
      )
      if (res['ok'] === true && res['status'] === 'rejected') {
        return {
          ok: false,
          code: 'REMOTE_CALL_FAILED',
          message: typeof res['reason'] === 'string' ? res['reason'] : '远端拒绝发送消息',
          receipt: res,
        }
      }
      return res
    },

    async interruptSession(input, signal) {
      if (!input.hostId?.trim() || !input.backend?.trim() || !input.workspaceId?.trim() || !input.sessionId?.trim()) {
        return { ok: false, code: 'INVALID_INPUT', message: '缺少必要会话定位参数' }
      }
      return runTool(
        'remote_interrupt_session',
        {
          hostId: input.hostId.trim(),
          backend: input.backend.trim(),
          workspaceId: input.workspaceId.trim(),
          sessionId: input.sessionId.trim(),
          operationId: generateOperationId('stop'),
        },
        signal,
      )
    },

    async listPresets(input, signal) {
      const hostId = input.hostId?.trim() ?? ''
      if (!hostId) {
        return { ok: false, code: 'INVALID_INPUT', message: 'hostId 不能为空' }
      }
      const st = states.get(hostId)
      if (typeof st?.liveGateway?.dispatch === 'function') {
        const scoped = createScopedSignal(signal, 20_000)
        try {
          const raw = await st.liveGateway.dispatch('agentPresets/list', { args: {} }, scoped.signal)
          if (raw !== null && typeof raw === 'object') {
            const rec = raw as Record<string, unknown>
            if (rec['ok'] === true && rec['value'] !== null && typeof rec['value'] === 'object') {
              const val = rec['value'] as Record<string, unknown>
              return { ok: true, presets: Array.isArray(val['presets']) ? val['presets'] : [] }
            }
            if (rec['ok'] === false) {
              const err = rec['error'] as Record<string, unknown> | undefined
              return {
                ok: false,
                code: 'REMOTE_CALL_FAILED',
                message: typeof err?.['message'] === 'string' ? err['message'] : '获取远端预设列表失败',
              }
            }
          }
          return { ok: false, code: 'REMOTE_CALL_FAILED', message: '远端预设列表响应异常' }
        } catch (error) {
          const classified = classifyRemoteError(error)
          return { ok: false, code: classified.code, message: classified.message }
        } finally {
          scoped.cleanup()
        }
      }
      return runTool(
        'remote_list_presets',
        {
          hostId,
          backend: 'harness',
          ...(typeof input.workspaceId === 'string' && input.workspaceId.trim() !== ''
            ? { workspaceId: input.workspaceId.trim() }
            : {}),
        },
        signal,
      )
    },

    async selectPreset(input, signal) {
      const hostId = input.hostId?.trim() ?? ''
      const workspaceId = input.workspaceId?.trim() ?? ''
      const sessionId = input.sessionId?.trim() ?? ''
      const preset = input.preset?.trim() ?? ''
      if (!hostId || !workspaceId || !sessionId || !preset) {
        return { ok: false, code: 'INVALID_INPUT', message: '缺少预设切换必要参数' }
      }
      const st = states.get(hostId)
      if (typeof st?.liveGateway?.dispatch === 'function') {
        const scoped = createScopedSignal(signal, 20_000)
        try {
          const raw = await st.liveGateway.dispatch(
            'agentPresets/select',
            { args: { agentId: sessionId, agentPreset: preset } },
            scoped.signal,
          )
          if (raw !== null && typeof raw === 'object') {
            const rec = raw as Record<string, unknown>
            if (rec['ok'] === true) {
              return { ok: true, preset: typeof rec['value'] === 'string' ? rec['value'] : preset }
            }
            if (rec['ok'] === false) {
              const err = rec['error'] as Record<string, unknown> | undefined
              return {
                ok: false,
                code: 'REMOTE_CALL_FAILED',
                message: typeof err?.['message'] === 'string' ? err['message'] : '切换预设失败',
              }
            }
          }
          return { ok: false, code: 'REMOTE_CALL_FAILED', message: '切换预设失败' }
        } catch (error) {
          const classified = classifyRemoteError(error)
          return { ok: false, code: classified.code, message: classified.message }
        } finally {
          scoped.cleanup()
        }
      }
      const res = await runTool(
        'remote_select_preset',
        {
          hostId,
          backend: 'harness',
          workspaceId,
          sessionId,
          operationId: generateOperationId('preset'),
          preset,
        },
        signal,
      )
      if (res['ok'] === true && res['status'] === 'rejected') {
        return {
          ok: false,
          code: 'REMOTE_CALL_FAILED',
          message: typeof res['reason'] === 'string' ? res['reason'] : '切换预设失败',
          receipt: res,
        }
      }
      return res
    },

    async getModelCatalog(hostId, signal) {
      const trimmed = typeof hostId === 'string' ? hostId.trim() : ''
      if (trimmed === '') {
        return { ok: false, code: 'INVALID_INPUT', message: 'hostId 不能为空' }
      }
      const st = states.get(trimmed)
      const gw = st?.liveGateway
      if (gw === undefined) {
        return { ok: false, code: 'REMOTE_CALL_FAILED', message: '远端主机未建立持久化连接' }
      }
      const scoped = createScopedSignal(signal, 20_000)
      try {
        if (typeof gw.dispatch === 'function') {
          const raw = await gw.dispatch('session/modelCatalog', { args: {} }, scoped.signal)
          if (raw !== null && typeof raw === 'object') {
            const rec = raw as Record<string, unknown>
            if (rec['ok'] === true && rec['value'] !== undefined) {
              return { ok: true, catalog: rec['value'] }
            }
            if (rec['ok'] === false) {
              const err = rec['error'] as Record<string, unknown> | undefined
              return {
                ok: false,
                code: 'REMOTE_CALL_FAILED',
                message: typeof err?.['message'] === 'string' ? err['message'] : '获取远端模型目录失败',
              }
            }
          }
          return { ok: true, catalog: raw }
        }
        if (typeof gw.invoke === 'function') {
          const value = await gw.invoke({
            namespace: 'session',
            method: 'modelCatalog',
            args: {},
            signal: scoped.signal,
          })
          return { ok: true, catalog: value }
        }
        return { ok: false, code: 'REMOTE_CALL_FAILED', message: '远端网关不支持 modelCatalog 调用' }
      } catch (err) {
        return {
          ok: false,
          code: 'REMOTE_CALL_FAILED',
          message: err instanceof Error ? err.message : String(err),
        }
      } finally {
        scoped.cleanup()
      }
    },

    async switchFullRemote(hostId, signal) {
      const trimmed = typeof hostId === 'string' ? hostId.trim() : ''
      if (trimmed === '') {
        return { ok: false, code: 'INVALID_INPUT', message: 'hostId 不能为空' }
      }
      const client = getDsRemoteClient(ctx)
      if (client === undefined || typeof client.setMode !== 'function') {
        return {
          ok: false,
          code: 'REMOTE_PLUGIN_UNAVAILABLE',
          message: 'ds-harness-remote 插件未安装或未启用',
        }
      }
      const scoped = createScopedSignal(signal, 45_000)
      try {
        await client.setMode('remote', trimmed, scoped.signal)
        return { ok: true }
      } catch (error) {
        const classified = classifyRemoteError(error)
        return { ok: false, code: classified.code, message: classified.message }
      } finally {
        scoped.cleanup()
      }
    },
  }
}
