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
  forkSessionId,
  type HostTypertGatewayMutable,
  type RemoteHostSessionStateSeed,
  type RemoteLiveGatewayLike,
  type SessionScopedTypertRouter,
} from './ds-remote-router.js'
import type { ArchivedProjectRow, DsRemoteSessionCreateActions, ProjectNode, SessionRow, WorkspaceRow } from './types.js'

export const DS_REMOTE_SERVICE_NAME = 'dshRemoteClient'
export const DS_REMOTE_HOST_NAMES = ['dsHarnessRemote', 'dshRemote'] as const
export const DS_REMOTE_CLIENT_NAMES = ['dsHarnessRemoteClient', DS_REMOTE_SERVICE_NAME] as const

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

export const DS_REMOTE_ACTION_ROUTES = {
  sessionUnarchive: '/dsh-worktree-groups/ds-remote/session/unarchive',
  sessionArchive: '/dsh-worktree-groups/ds-remote/session/archive',
  sessionFork: '/dsh-worktree-groups/ds-remote/session/fork',
  sessionRename: '/dsh-worktree-groups/ds-remote/session/rename',
  sessionPin: '/dsh-worktree-groups/ds-remote/session/pin',
  worktreeRemove: '/dsh-worktree-groups/ds-remote/worktree/remove',
  worktreeCreate: '/dsh-worktree-groups/ds-remote/worktree/create',
  worktreeBranches: '/dsh-worktree-groups/ds-remote/worktree/branches',
  workspaceUnarchive: '/dsh-worktree-groups/ds-remote/workspace/unarchive',
  workspaceArchive: '/dsh-worktree-groups/ds-remote/workspace/archive',
  workspaceRename: '/dsh-worktree-groups/ds-remote/workspace/rename',
} as const

const actionRoutes = Object.entries(DS_REMOTE_ACTION_ROUTES) as [DsRemoteAction, string][]
type DsRemoteAction = keyof typeof DS_REMOTE_ACTION_ROUTES

function isTier1Action(action: DsRemoteAction): boolean {
  return action.startsWith('worktree') || action === 'workspaceArchive' || action === 'workspaceUnarchive'
}

export type DsRemoteErrorCode =
  | 'REMOTE_PLUGIN_UNAVAILABLE'
  | 'REMOTE_CLIENT_UNAVAILABLE'
  | 'REMOTE_CAPABILITY_UNAVAILABLE'
  | 'REMOTE_NOT_SIGNED_IN'
  | 'INVALID_INPUT'
  | 'REMOTE_CALL_FAILED'

export type DsRemoteHostPhase = 'disconnected' | 'connecting' | 'connected' | 'error'

export interface DsRemoteHostInfo extends DsRemoteHostSummary {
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

export interface DsRemoteHostSummary {
  readonly connected: boolean
  readonly tier: 1 | 2 | null
  readonly bridgeCapabilities?: DsRemoteToolRemoteHandle['features']
  readonly actions?: Partial<Record<DsRemoteAction, boolean> & DsRemoteSessionCreateActions>
  readonly archivedProjects?: readonly ArchivedProjectRow[]
  readonly pinnedSessionIds?: readonly string[]
}

export interface DsRemoteTreeData {
  readonly projects: readonly ProjectNode[]
  readonly ungrouped: readonly SessionRow[]
  readonly workspaceByPath: Readonly<Record<string, string>>
  readonly archivedSessionIds: readonly string[]
  readonly archivedProjects?: readonly ArchivedProjectRow[]
  readonly pinnedSessionIds?: readonly string[]
}

export interface DsRemoteHostStateSnapshot extends DsRemoteHostSummary {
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
  acquirePeerRemote?: (hostId: string, signal: AbortSignal,
    options: { foreground: false; leaseKind: 'tool' }) => Promise<DsRemoteToolRemoteHandle>
  releaseToolLease?: (remote: DsRemoteToolRemoteHandle) => void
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
  /** 旧版 Tier 1 未提供置顶信息时，读取同一主机的工作区 baseline。 */
  readonly readGatewayWorkspacePins?: (gateway: DsRemoteUnaryGateway, signal: AbortSignal) => Promise<readonly string[] | undefined>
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
  archivedProjects?: ArchivedProjectRow[]
  pinnedSessionIds?: string[]
  fetchedAt?: number
  error?: string
  errorCode?: DsRemoteErrorCode
  controller?: AbortController
  pendingConnection?: ReturnType<DsRemoteHostManager['connectHost']>
  connectionGen?: number
  liveLifetime?: AbortController
  treeVersion?: number
  liveRemote?: DsRemoteToolRemoteHandle
  releaseRemote?: () => void
  liveGateway?: RemoteLiveGatewayLike
  seededCatalogGateway?: RemoteLiveGatewayLike
  unsubClose?: () => void
}

function remoteOpener(client: DsRemoteClientLike) {
  if (typeof client.acquirePeerRemote === 'function' && typeof client.releaseToolLease === 'function') {
    const acquire = client.acquirePeerRemote.bind(client)
    const release = client.releaseToolLease.bind(client)
    return async (hostId: string, signal: AbortSignal) => {
      const remote = await acquire(hostId, signal, { foreground: false, leaseKind: 'tool' })
      return { remote, release: () => release(remote) }
    }
  }
  const connection = client.connection
  if (typeof connection?.connect !== 'function') return undefined
  const connect = connection.connect.bind(connection)
  return async (hostId: string, signal: AbortSignal) => {
    if (client.identity === undefined) await client.ensureIdentity?.()
    signal.throwIfAborted()
    const remote = await connect(hostId, signal, { background: true })
    return { remote, release: () => { void remote.client?.close?.().catch(() => undefined) } }
  }
}

function supportsNativeWrites(remote: DsRemoteToolRemoteHandle, gateway: RemoteLiveGatewayLike | undefined): boolean {
  return remote.features?.remoteGateway !== false &&
    (typeof gateway?.dispatch === 'function' || typeof gateway?.invoke === 'function')
}

function supportsTier1Writes(remote: DsRemoteToolRemoteHandle, mode: DsRemoteTreeMode | undefined): boolean {
  return mode === 'tier1' && remote.features?.pluginRoute !== false && typeof remote.client?.rpc === 'function'
}

const DEFAULT_TIMEOUT_MS = 30_000

/** 生成符合 `ds-harness-remote` 约束（16–128 字符，仅字母/数字/`_`/`-`）的操作键。 */
export function generateOperationId(prefix = 'dshwg'): string {
  const ts = Date.now().toString(36)
  const rand = randomBytes(8).toString('hex')
  return `${prefix}_${ts}_${rand}`
}

/** 惰性获取 `ds-harness-remote` 提供的客户端运行时服务；缺失时返回 `undefined`。 */
function getCordisService(ctx: Context, name: string): unknown {
  if (ctx === null || typeof ctx !== 'object') return undefined
  const primary = ctx as unknown as Record<string, unknown>
  const scopes: Record<string, unknown>[] = [primary]
  try {
    const root = (ctx as unknown as { root?: unknown }).root
    if (root !== null && typeof root === 'object' && root !== ctx) {
      scopes.push(root as Record<string, unknown>)
    }
  } catch { /* Some Cordis contexts expose a throwing root getter. */ }
  for (const scope of scopes) {
    if (!scope) continue
    try {
      const get = scope['get']
      if (typeof get === 'function') {
        const service = (get as (serviceName: string) => unknown).call(scope, name)
        if (service !== undefined && service !== null) return service
      }
    } catch { /* Service may not be registered in this fiber. */ }
    try {
      const service = scope[name]
      if (service !== undefined && service !== null) return service
    } catch { /* Cordis may throw for undeclared property access. */ }
  }
  return undefined
}

export function getDsRemoteClient(ctx: Context): DsRemoteClientLike | undefined {
  for (const name of DS_REMOTE_CLIENT_NAMES) {
    const service = getCordisService(ctx, name)
    if (service !== null && typeof service === 'object') return service as DsRemoteClientLike
  }
  return undefined
}

/** 探测 `ds-harness-remote` 插件是否已安装并启用（与 `REMOTE_PLUGIN_UNAVAILABLE` 同源）。 */
export function isDsRemotePluginAvailable(ctx: Context): boolean {
  return getDsRemoteClient(ctx) !== undefined || DS_REMOTE_HOST_NAMES.some(name => getCordisService(ctx, name) !== undefined)
}

function unavailableRemote(ctx: Context, capability?: string): { code: DsRemoteErrorCode; message: string } {
  if (capability) return { code: 'REMOTE_CAPABILITY_UNAVAILABLE', message: `ds-harness-remote 缺少当前操作所需能力：${capability}` }
  if (DS_REMOTE_HOST_NAMES.some(name => getCordisService(ctx, name) !== undefined)) {
    return { code: 'REMOTE_CLIENT_UNAVAILABLE', message: 'ds-harness-remote 已启用，但远程客户端尚未就绪或未配置客户端模式' }
  }
  return { code: 'REMOTE_PLUGIN_UNAVAILABLE', message: 'ds-harness-remote 插件未安装或未启用' }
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

function normalizeHosts(raw: unknown): Omit<DsRemoteHostInfo, keyof DsRemoteHostSummary>[] {
  if (!Array.isArray(raw)) return []
  const out: Omit<DsRemoteHostInfo, keyof DsRemoteHostSummary>[] = []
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
  dispose(): void
  listHosts(signal?: AbortSignal): Promise<{
    ok: boolean
    available: boolean
    globalMode: 'local' | 'remote'
    activeTargetDeviceId?: string
    hosts: DsRemoteHostInfo[]
    supportedRoutes: string[]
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
    connectionGen?: number
    code?: DsRemoteErrorCode
    message?: string
  }>
  disconnectHost(hostId: string, expectedConnectionGen?: number):
    | { ok: true; state: DsRemoteHostStateSnapshot }
    | { ok: true; ignoredStale: true }
  openWorkspace(
    input: { hostId: string; path: string },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; workspaceId?: string; code?: DsRemoteErrorCode; message?: string; error?: string; uncertainOutcome?: true }>
  bindSession(input: { hostId: string; sessionId: string; workspaceId?: string }): Promise<{
    ok: boolean
    nativeRouting: boolean
    routerReady?: boolean
    hasLiveGateway?: boolean
    running?: boolean
    code?: DsRemoteErrorCode
    message?: string
  }>
  readonly router: SessionScopedTypertRouter
  performAction(action: DsRemoteAction, input: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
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
    input: {
      hostId: string
      backend: string
      workspaceId: string
      preset?: string
      reuseBlank?: boolean
      currentSessionId?: string
    },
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

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function actionString(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function requiredActionString(input: Record<string, unknown>, key: string): string {
  const value = actionString(input, key)
  if (value === undefined) throw new Error(`缺少 ${key}`)
  return value
}

function remoteErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error !== '') return error
  const record = asRecord(error)
  return actionString(record ?? {}, 'message') ?? actionString(record ?? {}, 'code') ?? fallback
}

class RemoteGatewayRejected extends Error {
  constructor(readonly remoteError: unknown) {
    super(remoteErrorMessage(remoteError, '远端网关操作失败'))
  }
}

class RemoteWriteReceiptMissing extends Error {}

function isUncertainWriteFailure(error: unknown): boolean {
  if (error instanceof RemoteWriteReceiptMissing) return true
  const raw = error instanceof RemoteGatewayRejected ? error.remoteError : error
  const details = asRecord(raw)
  const code = actionString(details ?? {}, 'code') ?? ''
  const name = actionString(details ?? {}, 'name') ?? ''
  const message = remoteErrorMessage(raw, '')
  const transportError = /abort|timeout|timed.?out|disconnect|transport|connection.?(closed|lost|reset|replaced)|econnreset|epipe/i
  if (details?.['uncertainOutcome'] === true || transportError.test(code + ' ' + name)) {
    return true
  }
  if (error instanceof RemoteGatewayRejected || code.includes('/') ||
    /forbidden|permission|unauthori[sz]ed|unauthenticated|bad.?request|invalid.?arg/i.test(code) ||
    /^(permission denied|forbidden|unauthorized|invalid (argument|input|parameter))\b/i.test(message)) {
    return false
  }
  return true
}

function gatewayWriteFailure(error: unknown, dispatched: boolean) {
  const { code, message } = classifyRemoteError(error)
  return {
    ok: false, code, message,
    ...(dispatched && isUncertainWriteFailure(error) ? { error: message, uncertainOutcome: true as const } : {}),
  }
}

function isActiveSessionError(error: unknown): boolean {
  const code = 'workspace/session-active'
  const raw = error instanceof RemoteGatewayRejected ? error.remoteError : error
  const details = asRecord(raw)
  return details?.['code'] === code || details?.['name'] === code ||
    remoteErrorMessage(raw, '').includes(code) || remoteErrorMessage(details?.['cause'], '').includes(code)
}

async function invokeLiveGateway(
  gateway: RemoteLiveGatewayLike | undefined,
  endpoint: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  if (typeof gateway?.dispatch === 'function') {
    return unwrapGatewayReply(await gateway.dispatch(endpoint, { args }, signal), true)
  }
  if (typeof gateway?.invoke === 'function') {
    const [namespace, method] = endpoint.split('/')
    return unwrapGatewayReply(await gateway.invoke({ namespace: namespace!, method: method!, args, signal }), false)
  }
  throw new Error('远端网关不支持此操作')
}

function rejectGatewayFailure(reply: Record<string, unknown> | undefined, dispatched: boolean): void {
  if (reply === undefined) return
  const status = dispatched ? reply['status'] : undefined
  const httpError = typeof status === 'number' && status >= 400 && status < 600
  const failed = httpError || (typeof status === 'string' && /^(error|failed|failure|rejected)$/i.test(status))
  const error = reply['error'] ?? reply
  if (reply['ok'] === false || (dispatched && (reply['error'] != null || failed))) {
    if (reply['uncertainOutcome'] === true || (httpError && status >= 500)) {
      throw new RemoteWriteReceiptMissing(remoteErrorMessage(error, '未收到目标主机网关回执'))
    }
    throw new RemoteGatewayRejected(error)
  }
}

function unwrapGatewayReply(raw: unknown, dispatched: boolean): unknown {
  const result = asRecord(raw)
  rejectGatewayFailure(result, dispatched)
  if (dispatched && result?.['ok'] !== true) {
    throw new RemoteWriteReceiptMissing('未收到有效的目标主机网关回执')
  }
  if (result?.['ok'] !== true || (!dispatched && !('value' in result))) return raw
  const value = result['value']
  rejectGatewayFailure(asRecord(value), dispatched)
  return value
}

async function invokePluginRoute(
  remote: DsRemoteToolRemoteHandle,
  endpoint: string,
  payload: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  if (remote.features?.pluginRoute === false || typeof remote.client?.rpc !== 'function') {
    throw new Error('目标主机不支持 Tier 1 插件操作')
  }
  const raw = asRecord(await remote.client.rpc('plugin.route.call', {
    route: 'dsh-worktree-groups',
    body: { endpoint, payload },
  }, signal))
  const body = asRecord(raw?.['json'])
  const status = typeof raw?.['status'] === 'number' ? raw['status'] : 200
  if (body?.['ok'] === true && status >= 200 && status < 300) return body
  if ((status >= 500 && status < 600) || body?.['uncertainOutcome'] === true ||
    (body?.['ok'] !== false && (status === 408 || (body === undefined && (status < 400 || status >= 500))))) {
    throw new RemoteWriteReceiptMissing(remoteErrorMessage(body?.['error'], '未收到目标主机插件操作回执'))
  }
  const error = body === undefined && status === 404
    ? '目标主机插件不支持此 Tier 1 操作'
    : remoteErrorMessage(body?.['error'] ?? body, '目标主机插件操作失败')
  return { ...body, ok: false, error }
}

function optionalIds(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : undefined
}

function requireHostRepo(projects: readonly ProjectNode[] | undefined, repoPath: string): void {
  if (!projects?.some((project) => project.isGit &&
    (project.key === repoPath || project.mainPath === repoPath || project.worktrees?.some((tree) => tree.path === repoPath)))) {
    throw new Error('目标主机没有此 Git 仓库')
  }
}

function canonicalSessionId(id: string): string {
  return id.startsWith('session-') ? id.slice(8) : id
}

function matchesSessionId(id: string, other: string): boolean {
  return canonicalSessionId(id) === canonicalSessionId(other)
}

function sessionRows(st: InternalHostState): SessionRow[] {
  return [
    ...(st.ungrouped ?? []),
    ...(st.projects ?? []).flatMap((project) => [
      ...(project.flatSessions ?? []),
      ...(project.history ?? []),
      ...(project.worktrees ?? []).flatMap((tree) => tree.sessions ?? []),
    ]),
  ]
}

function isHostSessionArchived(st: InternalHostState, sessionId: string): boolean {
  return st.archivedSessionIds?.some((id) => matchesSessionId(id, sessionId)) === true
}

async function requireHostSession(st: InternalHostState, sessionId: string, signal: AbortSignal): Promise<void> {
  if (!isHostSessionArchived(st, sessionId)) {
    if (sessionRows(st).some((row) => matchesSessionId(row.sessionId, sessionId))) return
    if (st.liveGateway !== undefined) {
      const catalog = await readSessionCatalog(st.liveGateway, signal)
      signal.throwIfAborted()
      const snapshot = asRecord(catalog)
      const catalogArchived = optionalIds(snapshot?.['archivedSessionIds']) ?? []
      if (!catalogArchived.some((id) => matchesSessionId(id, sessionId)) && sessionCatalogItems(catalog).some((row) => {
        const id = actionString(row, 'sessionId') ?? actionString(row, 'id')
        return row['archived'] !== true && id !== undefined && matchesSessionId(id, sessionId)
      })) return
    }
  }
  throw new Error('目标主机没有此未归档的 Harness 会话')
}

function updateHostSessionRows(
  st: InternalHostState,
  sessionId: string,
  update: (session: SessionRow) => SessionRow | undefined,
): void {
  const mapRows = (sessions: SessionRow[]): SessionRow[] => sessions.flatMap((session) => {
    if (!matchesSessionId(session.sessionId, sessionId)) return [session]
    const updated = update(session)
    return updated === undefined ? [] : [updated]
  })
  st.ungrouped = st.ungrouped && mapRows(st.ungrouped)
  st.projects = st.projects?.map((project) => ({
    ...project,
    flatSessions: mapRows(project.flatSessions ?? []),
    history: mapRows(project.history ?? []),
    worktrees: project.worktrees?.map((tree) => ({ ...tree, sessions: mapRows(tree.sessions ?? []) })) ?? [],
  }))
}

async function invokePassiveGatewayRead(
  gateway: RemoteLiveGatewayLike | undefined,
  endpoint: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  if (typeof gateway?.invoke === 'function') {
    const [namespace, method] = endpoint.split('/')
    return unwrapGatewayReply(await gateway.invoke({ namespace: namespace!, method: method!, args, signal }), false)
  }
  return invokeLiveGateway(gateway, endpoint, args, signal)
}

async function readSessionCatalog(gateway: RemoteLiveGatewayLike, signal: AbortSignal): Promise<unknown> {
  try {
    return await invokeLiveGateway(gateway, 'session/list', { _request: {} }, signal)
  } catch {
    if (!signal.aborted) {
      try {
        return await invokeLiveGateway(gateway, 'session/list', { request: {} }, signal)
      } catch {
        // 旧网关可能不提供 session/list。
      }
    }
    return undefined
  }
}

async function readPassiveSessionCatalog(gateway: RemoteLiveGatewayLike, signal: AbortSignal): Promise<unknown> {
  try {
    return await invokePassiveGatewayRead(gateway, 'session/list', { _request: {} }, signal)
  } catch {
    if (!signal.aborted) {
      try {
        return await invokePassiveGatewayRead(gateway, 'session/list', { request: {} }, signal)
      } catch {
        // 旧网关可能不提供 session/list。
      }
    }
    return undefined
  }
}

async function readSessionOwnRunning(
  gateway: RemoteLiveGatewayLike | undefined,
  sessionId: string,
  signal: AbortSignal,
): Promise<boolean | undefined> {
  if (gateway === undefined || signal.aborted) return undefined
  try {
    const raw = await invokePassiveGatewayRead(gateway, 'session/state', { request: { sessionId } }, signal)
    const rec = asRecord(raw)
    return typeof rec?.['running'] === 'boolean' ? rec['running'] : undefined
  } catch {
    return undefined
  }
}

function catalogToSessionStateSeeds(catalog: unknown): RemoteHostSessionStateSeed[] {
  const seeds: RemoteHostSessionStateSeed[] = []
  for (const row of sessionCatalogItems(catalog)) {
    const sessionId = typeof row['sessionId'] === 'string' && row['sessionId'].trim() !== '' ? row['sessionId'].trim() : undefined
    if (sessionId === undefined) continue
    const origin = typeof row['origin'] === 'string' && row['origin'].trim() !== '' ? row['origin'].trim() : undefined
    const parentSessionId =
      typeof row['parentSessionId'] === 'string' && row['parentSessionId'].trim() !== ''
        ? row['parentSessionId'].trim()
        : undefined
    const running = typeof row['running'] === 'boolean' ? row['running'] : undefined
    seeds.push({
      sessionId,
      ...(origin !== undefined ? { origin } : {}),
      ...(parentSessionId !== undefined ? { parentSessionId } : {}),
      ...(running !== undefined ? { running } : {}),
    })
  }
  return seeds
}

function hostWorkspacePaths(st: InternalHostState, workspaceId: string): Set<string> {
  return new Set([
    ...Object.entries(st.workspaceByPath ?? {}).filter(([, id]) => id === workspaceId).map(([path]) => path),
    ...st.workspaces.filter((workspace) => workspace.backend === 'harness' && workspace.workspaceId === workspaceId)
      .map((workspace) => workspace.path),
  ])
}

function sessionCatalogItems(catalog: unknown): Record<string, unknown>[] {
  const items = Array.isArray(catalog) ? catalog : asRecord(catalog)?.['items']
  return Array.isArray(items) ? items.flatMap((item) => {
    const row = asRecord(item)
    return row === undefined ? [] : [row]
  }) : []
}

function selectBlankCandidate(
  catalog: unknown,
  archivedIds: readonly string[],
  workspaceId: string,
  paths: ReadonlySet<string>,
  currentSessionId: string | undefined,
): string | undefined {
  const snapshot = asRecord(catalog)
  const archived = new Set([...archivedIds, ...(optionalIds(snapshot?.['archivedSessionIds']) ?? [])].map(canonicalSessionId))
  let latest: { id: string; updatedAt: number } | undefined
  for (const row of sessionCatalogItems(catalog)) {
    if (row['blank'] !== true || row['archived'] === true || row['running'] === true) continue
    const id = actionString(row, 'sessionId') ?? actionString(row, 'id')
    if (id === undefined || archived.has(canonicalSessionId(id))) continue
    const rowWorkspace = actionString(row, 'workspaceId')
    // 老宿主的 SessionSummary 以 cwd 定位，且目标路径必须来自已注册的 Harness 工作区。
    if (rowWorkspace === undefined ? !paths.has(actionString(row, 'cwd') ?? '') : rowWorkspace !== workspaceId) continue
    if (currentSessionId !== undefined && matchesSessionId(id, currentSessionId)) return id
    const rawUpdatedAt = row['updatedAt']
    const updatedAt = typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) ? rawUpdatedAt : -Infinity
    if (latest === undefined || updatedAt > latest.updatedAt) latest = { id, updatedAt }
  }
  return latest?.id
}

function parsePluginTree(body: Record<string, unknown>): DsRemoteTreeData | undefined {
  if (body['ok'] !== true || !Array.isArray(body['projects'])) return undefined
  return {
    projects: body['projects'] as ProjectNode[],
    ungrouped: Array.isArray(body['ungrouped']) ? body['ungrouped'] as SessionRow[] : [],
    workspaceByPath: Object.fromEntries(Object.entries(asRecord(body['workspaceByPath']) ?? {})
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')),
    archivedSessionIds: optionalIds(body['archivedSessionIds']) ?? [],
    archivedProjects: Array.isArray(body['archivedProjects']) ? body['archivedProjects'] as ArchivedProjectRow[] : undefined,
    pinnedSessionIds: optionalIds(body['pinnedSessionIds']),
  }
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
          throw new RemoteGatewayRejected(rec['error'] ?? rec)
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
  let connectionGen = 0

  const resolveHostService = (name: string): unknown => {
    const readFrom = (targetCtx: unknown): unknown => {
      if (targetCtx === null || typeof targetCtx !== 'object') return undefined
      const rec = targetCtx as { get?: (key: string, strict?: boolean) => unknown } & Record<string, unknown>
      try {
        if (typeof rec.get === 'function') {
          const direct = rec.get.call(targetCtx, name)
          if (direct !== undefined) return direct
          if (rec.get.length >= 2) {
            const nonStrict = rec.get.call(targetCtx, name, false)
            if (nonStrict !== undefined) return nonStrict
          }
        }
      } catch {
        // 忽略并尝试属性兜底
      }
      return rec[name]
    }
    const direct = readFrom(ctx)
    if (direct !== undefined) return direct
    const root = (ctx as unknown as { root?: unknown }).root
    if (root !== undefined && root !== ctx) return readFrom(root)
    return undefined
  }

  const router: SessionScopedTypertRouter = createSessionScopedTypertRouter({
    isFullRemoteMode: () => readGlobalMode(getDsRemoteClient(ctx)).globalMode === 'remote',
    resolveHostGateway: (hostId) => {
      const st = states.get(hostId)
      return st?.liveLifetime?.signal.aborted === false && st.liveRemote?.features?.remoteGateway !== false
        ? st.liveGateway
        : undefined
    },
    isLocalSessionId: (bareId) => {
      const sessions = resolveHostService('sessions') as { get?: (id: string) => unknown } | undefined
      if (typeof sessions?.get !== 'function') return false
      try {
        return sessions.get(bareId) !== undefined || sessions.get(`session-${bareId}`) !== undefined
      } catch {
        return false
      }
    },
    broadcastControlFrame: (frame) => {
      const ctrl = resolveHostService('sessionController') as
        | { controlState?: { streams?: { size?: number }; broadcast?: (f: unknown) => void } }
        | undefined
      const cs = ctrl?.controlState
      if (typeof cs?.broadcast !== 'function') return false
      if (typeof cs.streams?.size === 'number' && cs.streams.size === 0) return false
      try {
        cs.broadcast(frame)
        return true
      } catch {
        return false
      }
    },
  })

  const seedHostCatalogStates = (
    hostId: string,
    st: InternalHostState,
    gateway: RemoteLiveGatewayLike | undefined,
    lifetimeSignal: AbortSignal | undefined,
  ): void => {
    if (gateway === undefined || lifetimeSignal === undefined || lifetimeSignal.aborted) return
    if (st.seededCatalogGateway === gateway) return
    st.seededCatalogGateway = gateway
    const scoped = createScopedSignal(lifetimeSignal, 10_000)
    void readPassiveSessionCatalog(gateway, scoped.signal)
      .then((catalog) => {
        if (scoped.signal.aborted || catalog === undefined) return
        const seeds = catalogToSessionStateSeeds(catalog)
        if (seeds.length > 0) router.seedHostSessionStates(hostId, seeds)
      })
      .catch(() => {
        if (st.seededCatalogGateway === gateway) delete st.seededCatalogGateway
      })
      .finally(() => { scoped.cleanup() })
  }

  const refreshBoundSessionRunningAsync = (
    hostId: string,
    sessionId: string,
    gateway: RemoteLiveGatewayLike,
    lifetimeSignal: AbortSignal,
  ): void => {
    if (lifetimeSignal.aborted) return
    const scoped = createScopedSignal(lifetimeSignal, 5_000)
    void readSessionOwnRunning(gateway, sessionId, scoped.signal)
      .then((running) => {
        if (!scoped.signal.aborted && typeof running === 'boolean') {
          router.publishBoundSessionStatus(hostId, sessionId, running)
        }
      })
      .catch(() => undefined)
      .finally(() => { scoped.cleanup() })
  }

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
  const canRouteNatively = (gateway: RemoteLiveGatewayLike | undefined): boolean =>
    typeof gateway?.open === 'function' && readGlobalMode(getDsRemoteClient(ctx)).globalMode === 'local' && ensureRouterInstalled() &&
    typeof installedGateway?.openWireStream === 'function' &&
    (typeof installedGateway.dispatchRpc === 'function'
      ? typeof gateway.dispatch === 'function'
      : typeof installedGateway.invoke === 'function' && typeof gateway.invoke === 'function')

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
    st.liveLifetime?.abort()
    delete st.liveLifetime
    const release = st.releaseRemote
    delete st.releaseRemote
    delete st.liveRemote
    delete st.liveGateway
    delete st.seededCatalogGateway
    router.unbindHost(hostId)
    release?.()
  }

  const bindTreeWorkspaces = (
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
      }
    }
  }

  const treeGateway = (
    remote: DsRemoteToolRemoteHandle,
    liveGateway: RemoteLiveGatewayLike | undefined,
  ): DsRemoteUnaryGateway | undefined => {
    if (remote.features?.remoteGateway === false) return undefined
    if (typeof liveGateway?.invoke === 'function' || typeof liveGateway?.dispatch === 'function') {
      return {
        invoke: (req) => typeof liveGateway.invoke === 'function' ? liveGateway.invoke(req) : invokeLiveGateway(
          liveGateway, req.namespace + '/' + req.method, req.args ?? {}, req.signal ?? new AbortController().signal,
        ),
        ...(typeof liveGateway.open === 'function' ? {
          stream: (req) => liveGateway.open!(req.namespace + '/' + req.method,
            { args: req.args ?? {} }, req.signal ?? new AbortController().signal),
        } : {}),
      }
    }
    const client = remote.client
    return typeof client?.rpc === 'function' ? createUnaryGatewayAdapter(client.rpc.bind(client)) : undefined
  }

  const withWorkspacePins = async (
    data: DsRemoteTreeData,
    gateway: DsRemoteUnaryGateway | undefined,
    signal: AbortSignal,
  ): Promise<DsRemoteTreeData> => {
    if (data.pinnedSessionIds !== undefined || gateway?.stream === undefined) return data
    try {
      const pinnedSessionIds = await options.readGatewayWorkspacePins?.(gateway, signal)
      return pinnedSessionIds === undefined ? data : { ...data, pinnedSessionIds }
    } catch {
      return data
    }
  }

  const gatewayOnly = new WeakSet<DsRemoteToolRemoteHandle>()
  const loadTreeOverRemote = async (
    hostId: string,
    remote: DsRemoteToolRemoteHandle,
    liveGateway: RemoteLiveGatewayLike | undefined,
    preloadedHarnessWorkspaces: readonly WorkspaceRow[] | undefined,
    activeSignal: AbortSignal,
  ): Promise<{ mode: DsRemoteTreeMode; data: DsRemoteTreeData } | undefined> => {
    const gateway = treeGateway(remote, liveGateway)
    if (!gatewayOnly.has(remote) && remote.features?.pluginRoute !== false && typeof remote.client?.rpc === 'function') {
      try {
        const data = parsePluginTree(await invokePluginRoute(remote, 'tree', {}, activeSignal))
        if (data !== undefined) return { mode: 'tier1', data: await withWorkspacePins(data, gateway, activeSignal) }
      } catch {
        // Tier 1 不可用，降级到 Tier 2
      }
    }

    if (gateway !== undefined && typeof options.buildGatewayTree === 'function') {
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

  const publishTree = (hostId: string, st: InternalHostState, data: DsRemoteTreeData | undefined): void => {
    st.projects = data && [...data.projects]
    st.ungrouped = data && [...data.ungrouped]
    st.workspaceByPath = data && { ...data.workspaceByPath }
    if (data !== undefined && st.liveRemote !== undefined) {
      const titles = new Map<string, string>()
      for (const project of data.projects) {
        if (project.key?.startsWith('ws:')) titles.set(project.key.slice(3), project.title)
        for (const worktree of project.worktrees ?? []) {
          if (worktree.workspaceId !== undefined) titles.set(worktree.workspaceId, worktree.title)
        }
      }
      st.workspaces = [
        ...st.workspaces.filter(({ backend }) => backend !== 'harness'),
        ...Object.entries(data.workspaceByPath).map(([path, workspaceId]) => ({
          backend: 'harness',
          workspaceId,
          path,
          title: titles.get(workspaceId) || path.split(/[\\/]/).filter(Boolean).at(-1) || workspaceId,
        })),
      ]
    }
    st.archivedSessionIds = data && [...data.archivedSessionIds]
    st.archivedProjects = data?.archivedProjects && [...data.archivedProjects]
    st.pinnedSessionIds = data?.pinnedSessionIds && [...data.pinnedSessionIds]
    if (st.liveRemote !== undefined) {
      const rows = sessionRows(st)
      router.replaceHostSessions(hostId, rows.map(({ sessionId }) => sessionId))
      if (st.liveGateway !== undefined && st.liveRemote.features?.remoteGateway !== false) {
        bindTreeWorkspaces(hostId, data, st.workspaces)
        const seeds: RemoteHostSessionStateSeed[] = []
        for (const row of rows) {
          const isSubagent = row.origin === 'subagent'
          // Tier 1 父行 running 可能仅由子代理运行推导而来，不作为父会话自身 running 种子
          const ownRunningKnown =
            isSubagent ||
            st.treeMode !== 'tier1' ||
            !(typeof row.runningSubagents === 'number' && row.runningSubagents > 0)
          seeds.push({
            sessionId: row.sessionId,
            ...(row.origin !== undefined ? { origin: row.origin } : {}),
            ...(row.parentSessionId !== undefined ? { parentSessionId: row.parentSessionId } : {}),
            ...(ownRunningKnown && typeof row.running === 'boolean' ? { running: row.running } : {}),
          })
        }
        if (seeds.length > 0) router.seedHostSessionStates(hostId, seeds)
      }
    }
    st.fetchedAt = Date.now()
  }

  const refreshAfterAction = async (
    hostId: string,
    st: InternalHostState,
    remote: DsRemoteToolRemoteHandle,
    signal: AbortSignal,
  ): Promise<void> => {
    if (signal.aborted) return
    st.treeVersion = (st.treeVersion ?? 0) + 1
    try {
      let data: DsRemoteTreeData | undefined
      if (st.treeMode === 'tier1') {
        data = parsePluginTree(await invokePluginRoute(remote, 'tree', {}, signal))
        if (data !== undefined && !signal.aborted) {
          data = await withWorkspacePins(data, treeGateway(remote, st.liveGateway), signal)
        }
      } else {
        data = (await loadTreeOverRemote(hostId, remote, st.liveGateway, undefined, signal))?.data
      }
      if (data === undefined || signal.aborted) return
      publishTree(hostId, st, data)
      st.treeVersion = (st.treeVersion ?? 0) + 1
    } catch {
      // 已完成的写操作不因后续树读取失败被报告成失败。
    }
  }

  const reconcileUncertainWrite = async (
    hostId: string,
    st: InternalHostState,
    remote: DsRemoteToolRemoteHandle,
    lifetime: AbortSignal,
  ): Promise<void> => {
    if (lifetime.aborted) return
    const refresh = createScopedSignal(lifetime)
    try {
      await refreshAfterAction(hostId, st, remote, refresh.signal)
    } finally {
      refresh.cleanup()
    }
  }

  const summarize = (st: InternalHostState | undefined): DsRemoteHostSummary => {
    const remote = st?.phase === 'connected' && st.liveLifetime?.signal.aborted === false ? st.liveRemote : undefined
    const nativeActions = remote !== undefined && supportsNativeWrites(remote, st?.liveGateway)
    const tier1Actions = remote !== undefined && supportsTier1Writes(remote, st?.treeMode)
    const actions: NonNullable<DsRemoteHostSummary['actions']> = {
      sessionCreate: nativeActions,
      acpSessionCreate: typeof getDsRemoteClient(ctx)?.runSessionTool === 'function',
    }
    for (const [action] of actionRoutes) actions[action] = isTier1Action(action) ? tier1Actions : nativeActions
    if (remote === undefined) return { connected: false, tier: null, actions }
    return {
      connected: true,
      tier: st?.treeMode === 'tier1' ? 1 : st?.treeMode === 'tier2' ? 2 : null,
      actions,
      ...(remote.features === undefined ? {} : { bridgeCapabilities: remote.features }),
      ...(st?.archivedProjects === undefined ? {} : { archivedProjects: st.archivedProjects }),
      ...(st?.pinnedSessionIds === undefined ? {} : { pinnedSessionIds: st.pinnedSessionIds }),
    }
  }

  const snapshotOf = (hostId: string, st: InternalHostState): DsRemoteHostStateSnapshot => ({
    hostId,
    ...summarize(st),
    phase: st.phase,
    workspaces: st.workspaces,
    unavailable: st.unavailable,
    ...(st.treeMode !== undefined ? { treeMode: st.treeMode } : {}),
    ...(st.projects !== undefined ? { projects: st.projects } : {}),
    ...(st.ungrouped !== undefined ? { ungrouped: st.ungrouped } : {}),
    ...(st.workspaceByPath !== undefined ? { workspaceByPath: st.workspaceByPath } : {}),
    ...(st.archivedSessionIds !== undefined ? { archivedSessionIds: st.archivedSessionIds } : {}),
    ...(st.archivedProjects !== undefined ? { archivedProjects: st.archivedProjects } : {}),
    ...(st.pinnedSessionIds !== undefined ? { pinnedSessionIds: st.pinnedSessionIds } : {}),
    ...(st.fetchedAt !== undefined ? { fetchedAt: st.fetchedAt } : {}),
    ...(st.error !== undefined ? { error: st.error } : {}),
    ...(st.errorCode !== undefined ? { errorCode: st.errorCode } : {}),
  })

  const allSnapshots = (): Record<string, DsRemoteHostStateSnapshot> =>
    Object.fromEntries(Array.from(states, ([hostId, st]) => [hostId, snapshotOf(hostId, st)]))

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
        return { ok: false, ...unavailableRemote(ctx, client ? 'runSessionTool' : undefined) }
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

  const supportedRoutes = [...actionRoutes.map(([, path]) => path), DS_REMOTE_ROUTE_PATHS.sessionCreate]

  const connectedResponse = (hostId: string, st: InternalHostState) => {
    const state = snapshotOf(hostId, st)
    if (st.liveRemote === undefined) return { ok: true, state }
    return { ok: true, state, connectionGen: st.connectionGen }
  }

  const connectOrRefreshHost = async (
    client: DsRemoteClientLike,
    trimmed: string,
    st: InternalHostState,
    signal?: AbortSignal,
  ): ReturnType<DsRemoteHostManager['connectHost']> => {
    const isRefresh = st.phase === 'connected' && st.liveRemote !== undefined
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
      const treeVersion = st.treeVersion

      // Share the host pool with tools and native Remote. A second dial replaces the first peer.
      const acquire = remoteOpener(client)
      if (acquire) {
        let loaded: Awaited<ReturnType<typeof loadTreeOverRemote>>
        for (let attempt = 0; ; attempt++) {
          let liveRemote = st.liveRemote
          let liveGateway = st.liveGateway
          if (liveRemote === undefined) {
            const { remote, release } = await acquire(trimmed, scoped.signal)
            liveRemote = remote
            if (st.controller !== hostController || scoped.signal.aborted) {
              release()
              scoped.signal.throwIfAborted()
              throw new Error('连接已取消')
            }
            // A plugin tree response can close the transport. Do not repeat the same probe on refresh.
            if (attempt > 0 && options.buildGatewayTree && treeGateway(remote, undefined)) gatewayOnly.add(remote)
            st.releaseRemote = release
            liveGateway =
              typeof client.remoteTypertGateway === 'function'
                ? client.remoteTypertGateway(liveRemote)
                : typeof liveRemote.client?.rpc === 'function'
                  ? createUnaryGatewayAdapter(liveRemote.client.rpc.bind(liveRemote.client))
                  : undefined
            st.liveRemote = liveRemote
            st.liveLifetime = new AbortController()
            delete st.pinnedSessionIds
            if (liveGateway !== undefined) st.liveGateway = liveGateway
            const lifetime = st.liveLifetime
            st.unsubClose = liveRemote.client?.onClose?.(() => {
              if (st.liveLifetime !== lifetime) return
              closeLiveConnection(trimmed, st)
              delete st.pinnedSessionIds
              st.phase = 'error'
              st.error = '远端连接已断开，请点击重试连接'
            })
          }
          const lifetime = st.liveLifetime?.signal
          try {
            if (!lifetime) throw new Error(st.error)
            const liveSignal = AbortSignal.any([scoped.signal, lifetime])
            loaded = await loadTreeOverRemote(trimmed, liveRemote, liveGateway, undefined, liveSignal)
            liveSignal.throwIfAborted()
            break
          } catch (error) {
            scoped.signal.throwIfAborted()
            if (lifetime && !lifetime.aborted) throw error
            if (isRefresh || attempt > 0) throw new Error('远端连接已断开，请点击重试连接')
            st.phase = 'connecting'
            delete st.error
          }
        }
        if (isRefresh && st.treeVersion !== treeVersion) return connectedResponse(trimmed, st)
        if (isRefresh && st.projects !== undefined && loaded === undefined) throw new Error('目标主机树刷新失败')
        if (loaded !== undefined) {
          treeMode = loaded.mode
          treeData = loaded.data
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
      ensureRouterInstalled()
      publishTree(trimmed, st, treeData)
      router.attachHostEvents(trimmed)
      delete st.error
      delete st.errorCode
      return connectedResponse(trimmed, st)
    } catch (error) {
      const classified = classifyRemoteError(error)
      if (st.controller === hostController) {
        if (isRefresh && st.liveRemote !== undefined) {
          st.phase = 'connected'
        } else {
          closeLiveConnection(trimmed, st)
          st.phase = 'error'
          st.error = classified.message
          st.errorCode = classified.code
        }
      }
      return { ok: false, state: snapshotOf(trimmed, st), code: classified.code, message: classified.message }
    } finally {
      scoped.cleanup()
      if (st.controller === hostController) delete st.controller
    }
  }

  return {
    dispose() {
      for (const hostId of states.keys()) this.disconnectHost(hostId)
      states.clear()
    },

    async listHosts(signal) {
      const client = getDsRemoteClient(ctx)
      const { globalMode, activeTargetDeviceId } = readGlobalMode(client)
      if (client === undefined || typeof client.devices !== 'function') {
        const unavailable = unavailableRemote(ctx, client ? 'devices' : undefined)
        return {
          ok: false,
          available: false,
          globalMode,
          ...(activeTargetDeviceId !== undefined ? { activeTargetDeviceId } : {}),
          hosts: [],
          states: allSnapshots(),
          supportedRoutes,
          ...unavailable,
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
          hosts: normalizeHosts(raw).map((host) => ({ ...host, ...summarize(states.get(host.hostId)) })),
          states: allSnapshots(),
          supportedRoutes,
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
          supportedRoutes,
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
      if (client === undefined) return { ok: false, ...unavailableRemote(ctx) }
      if (!remoteOpener(client) && typeof client.discoverToolWorkspaces !== 'function') {
        return { ok: false, ...unavailableRemote(ctx, 'connection.connect / discoverToolWorkspaces') }
      }
      const st = getOrCreateState(trimmed)
      if (st.pendingConnection !== undefined) return st.pendingConnection
      // Invalidate older disconnect receipts before a new connection or refresh can await.
      st.connectionGen = ++connectionGen
      const pending = connectOrRefreshHost(client, trimmed, st, signal)
      st.pendingConnection = pending
      try {
        return await pending
      } finally {
        if (st.pendingConnection === pending) delete st.pendingConnection
      }
    },

    disconnectHost(hostId, expectedConnectionGen) {
      const trimmed = typeof hostId === 'string' ? hostId.trim() : ''
      const current = states.get(trimmed)
      if (expectedConnectionGen !== undefined && (current?.phase !== 'connected' ||
        current.liveRemote === undefined || current.connectionGen !== expectedConnectionGen)) {
        return { ok: true, ignoredStale: true }
      }
      const st = current ?? getOrCreateState(trimmed)
      st.controller?.abort()
      delete st.controller
      delete st.pendingConnection
      closeLiveConnection(trimmed, st)
      st.phase = 'disconnected'
      delete st.pinnedSessionIds
      delete st.error
      delete st.errorCode
      return { ok: true, state: snapshotOf(trimmed, st) }
    },

    async bindSession(input) {
      const hostId = typeof input.hostId === 'string' ? input.hostId.trim() : ''
      const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : ''
      if (hostId === '' || sessionId === '') {
        return { ok: false, nativeRouting: false, code: 'INVALID_INPUT', message: '缺少 hostId 或 sessionId' }
      }
      const st = states.get(hostId)
      const gateway = st?.liveGateway
      const remote = st?.liveRemote
      const lifetime = st?.liveLifetime
      if (st?.phase !== 'connected' || remote === undefined || lifetime === undefined || lifetime.signal.aborted) {
        return { ok: false, nativeRouting: false, code: 'REMOTE_CALL_FAILED', message: '目标远端主机未建立持久连接' }
      }
      if (!supportsNativeWrites(remote, gateway)) {
        return { ok: false, nativeRouting: false, code: 'REMOTE_CALL_FAILED', message: '目标主机不支持原生网关操作' }
      }
      const scoped = createScopedSignal(lifetime.signal)
      try {
        scoped.signal.throwIfAborted()
        if (isHostSessionArchived(st, sessionId) || !router.hasHostSession(hostId, sessionId)) {
          await requireHostSession(st, sessionId, scoped.signal)
        }
        scoped.signal.throwIfAborted()
        if (st.phase !== 'connected' || st.liveLifetime !== lifetime || st.liveGateway !== gateway) {
          throw new Error('目标远端主机未建立持久连接')
        }
        if (isHostSessionArchived(st, sessionId)) {
          throw new Error('目标主机没有此未归档的 Harness 会话')
        }
        const workspaceId = input.workspaceId?.trim()
        if (workspaceId && hostWorkspacePaths(st, workspaceId).size === 0) {
          throw new Error('目标主机未注册该 Harness 工作区')
        }
        const bindingError = router.bindSession(hostId, sessionId, workspaceId)
        if (bindingError !== undefined) throw new Error(bindingError)
        const nativeRouting = canRouteNatively(gateway)
        let running: boolean | undefined
        if (nativeRouting) {
          router.attachHostEvents(hostId)
          running = router.getCachedSessionRunning(hostId, sessionId)
          if (running === undefined && gateway !== undefined) {
            refreshBoundSessionRunningAsync(hostId, sessionId, gateway, lifetime.signal)
          }
          seedHostCatalogStates(hostId, st, gateway, lifetime.signal)
        }
        return {
          ok: true,
          nativeRouting,
          routerReady: installedGateway !== undefined,
          hasLiveGateway: true,
          ...(typeof running === 'boolean' ? { running } : {}),
        }
      } catch (error) {
        const { code, message } = classifyRemoteError(error)
        return { ok: false, nativeRouting: false, code, message }
      } finally {
        scoped.cleanup()
      }
    },

    router,

    async performAction(action, input, signal) {
      const hostId = actionString(input, 'hostId')
      const st = hostId === undefined ? undefined : states.get(hostId)
      const remote = st?.liveRemote
      const lifetime = st?.liveLifetime
      if (hostId === undefined || st?.phase !== 'connected' || remote === undefined || lifetime === undefined) {
        return { ok: false, error: '目标远端主机未建立持久连接' }
      }
      return serializeByHost(hostId, async () => {
        const scoped = createScopedSignal(AbortSignal.any(signal ? [signal, lifetime.signal] : [lifetime.signal]))
        let awaitingWriteReceipt = false
        const runNative = async (endpoint: string, request: Record<string, unknown>): Promise<unknown> => {
          scoped.signal.throwIfAborted()
          awaitingWriteReceipt = true
          const result = await invokeLiveGateway(st.liveGateway, endpoint, { request }, scoped.signal)
          awaitingWriteReceipt = false
          return result
        }
        const runPlugin = async (endpoint: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
          scoped.signal.throwIfAborted()
          awaitingWriteReceipt = endpoint !== 'worktree-branches'
          const result = await invokePluginRoute(remote, endpoint, payload, scoped.signal)
          awaitingWriteReceipt = false
          return result
        }
        try {
          scoped.signal.throwIfAborted()
          if (isTier1Action(action)) {
            if (!supportsTier1Writes(remote, st.treeMode)) throw new Error('目标主机不支持 Tier 1 插件操作')
          } else if (!supportsNativeWrites(remote, st.liveGateway)) {
            throw new Error('目标主机不支持原生网关操作')
          }
          const writeTree = async (payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
            const result = await runPlugin('tree', payload)
            if (result['ok'] === false) return result
            scoped.signal.throwIfAborted()
            const data = parsePluginTree(result)
            if (data === undefined) throw new Error('目标主机未返回有效树快照')
            const tree = await withWorkspacePins(data, treeGateway(remote, st.liveGateway), scoped.signal)
            scoped.signal.throwIfAborted()
            publishTree(hostId, st, tree)
            st.treeVersion = (st.treeVersion ?? 0) + 1
            return tree.pinnedSessionIds === undefined ? result : { ...result, pinnedSessionIds: tree.pinnedSessionIds }
          }
          switch (action) {
            case 'sessionUnarchive': {
              const sessionId = requiredActionString(input, 'sessionId')
              if (!isHostSessionArchived(st, sessionId)) throw new Error('目标主机没有此归档会话')
              await runNative('workspace/unarchiveSession', { sessionId })
              scoped.signal.throwIfAborted()
              await refreshAfterAction(hostId, st, remote, scoped.signal)
              return { ok: true }
            }
            case 'sessionArchive': {
              const sessionId = requiredActionString(input, 'sessionId')
              await requireHostSession(st, sessionId, scoped.signal)
              try {
                await runNative('workspace/archiveSession', { sessionId, ...(input['stopActivity'] === true ? { stopActivity: true } : {}) })
              } catch (error) {
                if (isActiveSessionError(error)) {
                  return { ok: false, sessionActive: true, error: remoteErrorMessage(error, '会话仍在运行') }
                }
                throw error
              }
              scoped.signal.throwIfAborted()
              const archived = st.archivedSessionIds ?? []
              if (!archived.some((id) => matchesSessionId(id, sessionId))) st.archivedSessionIds = [...archived, sessionId]
              updateHostSessionRows(st, sessionId, () => undefined)
              st.treeVersion = (st.treeVersion ?? 0) + 1
              return { ok: true }
            }
            case 'sessionFork': {
              const sessionId = requiredActionString(input, 'sessionId')
              await requireHostSession(st, sessionId, scoped.signal)
              const result = await runNative('session/fork', { sessionId })
              const forkedId = forkSessionId(result)
              if (forkedId === undefined) throw new RemoteWriteReceiptMissing('目标主机未返回分叉会话 ID')
              if (scoped.signal.aborted) router.retainSessionBinding(hostId, forkedId)
              const receiptError = scoped.signal.aborted ? undefined : router.bindSessionReceipt(hostId, forkedId)
              await refreshAfterAction(hostId, st, remote, scoped.signal)
              const bindingError = receiptError ?? router.sessionBindingError(hostId, forkedId) ??
                (scoped.signal.aborted || !canRouteNatively(st.liveGateway)
                  ? '无法绑定分叉会话的原生路由'
                  : undefined)
              if (bindingError !== undefined) {
                return { ok: true, sessionId: forkedId, nativeRouting: false, bindingError }
              }
              router.attachHostEvents(hostId)
              return { ok: true, sessionId: forkedId, nativeRouting: true }
            }
            case 'sessionRename': {
              const sessionId = requiredActionString(input, 'sessionId')
              const title = requiredActionString(input, 'title')
              await requireHostSession(st, sessionId, scoped.signal)
              await runNative('session/rename', { sessionId, title })
              scoped.signal.throwIfAborted()
              updateHostSessionRows(st, sessionId, (session) => ({ ...session, title }))
              st.treeVersion = (st.treeVersion ?? 0) + 1
              return { ok: true }
            }
            case 'sessionPin': {
              const sessionId = requiredActionString(input, 'sessionId')
              const pinned = input['pinned']
              if (typeof pinned !== 'boolean') throw new Error('pinned 必须为布尔值')
              await requireHostSession(st, sessionId, scoped.signal)
              await runNative(pinned ? 'workspace/pinSession' : 'workspace/unpinSession', { sessionId })
              scoped.signal.throwIfAborted()
              const ids = (st.pinnedSessionIds ?? []).filter((id) => !matchesSessionId(id, sessionId))
              st.pinnedSessionIds = pinned ? [...ids, sessionId] : ids
              st.treeVersion = (st.treeVersion ?? 0) + 1
              return { ok: true }
            }
            case 'worktreeRemove': {
              const path = requiredActionString(input, 'path')
              const worktree = st.projects?.flatMap((project) => project.worktrees ?? []).find((candidate) => candidate.path === path)
              if (worktree?.isMain !== false || !(worktree.workspaceId || st.workspaceByPath?.[path])) {
                throw new Error('仅支持移除目标主机已注册的非主 worktree')
              }
              const result = await runPlugin('worktree-remove', {
                path,
                ...(input['force'] === true ? { force: true } : {}),
              })
              if (result['ok'] === true) await refreshAfterAction(hostId, st, remote, scoped.signal)
              return result
            }
            case 'worktreeCreate': {
              const repoPath = requiredActionString(input, 'repoPath')
              const branch = requiredActionString(input, 'branch')
              requireHostRepo(st.projects, repoPath)
              const baseRef = actionString(input, 'baseRef')
              const targetPath = actionString(input, 'targetPath')
              const result = await runPlugin('worktree-create', {
                repoPath,
                branch,
                createBranch: input['createBranch'] === true,
                ...(baseRef === undefined ? {} : { baseRef }),
                ...(targetPath === undefined ? {} : { targetPath }),
              })
              if (result['ok'] === true) await refreshAfterAction(hostId, st, remote, scoped.signal)
              return result
            }
            case 'worktreeBranches': {
              const repoPath = requiredActionString(input, 'repoPath')
              requireHostRepo(st.projects, repoPath)
              return await runPlugin('worktree-branches', { repoPath })
            }
            case 'workspaceUnarchive': {
              const key = actionString(input, 'projectKey')
              const path = actionString(input, 'path')
              if (key === undefined && path === undefined) throw new Error('缺少 projectKey 或 path')
              const ownsKey = key === undefined || st.archivedProjects?.some((project) => project.key === key)
              const ownsPath = path === undefined || st.archivedProjects?.some((project) => project.path === path) ||
                Object.hasOwn(st.workspaceByPath ?? {}, path)
              if (!ownsKey || !ownsPath) {
                throw new Error('目标主机没有此归档工作空间')
              }
              return await writeTree({
                ...(key === undefined ? {} : { unarchiveProjectKey: key }),
                ...(path === undefined ? {} : { unarchivePath: path }),
              })
            }
            case 'workspaceArchive': {
              const projectKey = requiredActionString(input, 'projectKey')
              if (!st.projects?.some((project) => project.key === projectKey)) {
                throw new Error('目标主机没有此工作空间')
              }
              return await writeTree({ archiveProjectKey: projectKey })
            }
            case 'workspaceRename': {
              const workspaceId = requiredActionString(input, 'workspaceId')
              const title = requiredActionString(input, 'title')
              if (hostWorkspacePaths(st, workspaceId).size === 0) {
                throw new Error('目标主机未注册该 Harness 工作区')
              }
              await runNative('workspace/rename', { workspaceId, title })
              scoped.signal.throwIfAborted()
              st.workspaces = st.workspaces.map((workspace) => workspace.backend === 'harness' && workspace.workspaceId === workspaceId
                ? { ...workspace, title } : workspace)
              st.projects = st.projects?.map((project) => {
                if (project.key === 'ws:' + workspaceId) return { ...project, title }
                const worktrees = (project.worktrees ?? []).map((worktree) =>
                  (worktree.workspaceId ?? st.workspaceByPath?.[worktree.path]) === workspaceId
                    ? { ...worktree, title } : worktree)
                const registeredIds = worktrees
                  .map((wt) => ({ isMain: wt.isMain, id: wt.workspaceId ?? st.workspaceByPath?.[wt.path] }))
                  .filter((entry): entry is { isMain: boolean; id: string } => typeof entry.id === 'string' && entry.id !== '')
                const matchesPrimary = project.isGit === true && (
                  (project.mainPath !== undefined && st.workspaceByPath?.[project.mainPath] === workspaceId) ||
                  registeredIds.some((entry) => entry.isMain && entry.id === workspaceId) ||
                  (registeredIds.length === 1 && registeredIds[0]?.id === workspaceId)
                )
                return { ...project, ...(matchesPrimary ? { title } : {}), worktrees }
              })
              st.treeVersion = (st.treeVersion ?? 0) + 1
              return { ok: true }
            }
          }
        } catch (error) {
          const uncertainOutcome = action !== 'worktreeBranches' &&
            (error instanceof RemoteWriteReceiptMissing || (awaitingWriteReceipt && isUncertainWriteFailure(error)))
          if (uncertainOutcome) await reconcileUncertainWrite(hostId, st, remote, lifetime.signal)
          return { ok: false, error: remoteErrorMessage(error, '远端操作失败'), ...(uncertainOutcome ? { uncertainOutcome } : {}) }
        } finally {
          scoped.cleanup()
        }
      })
    },

    async openWorkspace(input, signal) {
      const hostId = typeof input.hostId === 'string' ? input.hostId.trim() : ''
      const path = typeof input.path === 'string' ? input.path.trim() : ''
      if (hostId === '' || path === '') {
        return { ok: false, code: 'INVALID_INPUT', message: '缺少 hostId 或 path' }
      }
      const st = states.get(hostId)
      const scoped = createScopedSignal(signal, 30_000)
      let dispatched = false
      try {
        scoped.signal.throwIfAborted()
        let created: unknown
        if (typeof st?.liveGateway?.invoke === 'function') {
          dispatched = true
          created = unwrapGatewayReply(await st.liveGateway.invoke({
            namespace: 'workspace',
            method: 'create',
            args: { request: { path } },
            signal: scoped.signal,
          }), false)
        } else {
          const client = getDsRemoteClient(ctx)
          if (client === undefined || typeof client.withToolRemote !== 'function') {
            return { ok: false, ...unavailableRemote(ctx, client ? 'withToolRemote' : undefined) }
          }
          created = await client.withToolRemote(hostId, scoped.signal, async (remote, activeSignal) => {
            const rpc = remote.client?.rpc
            if (typeof rpc !== 'function') throw new Error('远端 RPC 不可用')
            activeSignal.throwIfAborted()
            dispatched = true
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
        throw new RemoteWriteReceiptMissing('远端未返回 workspaceId')
      } catch (error) {
        return gatewayWriteFailure(error, dispatched)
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
      const gateway = st?.liveGateway
      const remote = st?.liveRemote
      const lifetime = st?.liveLifetime
      if (backend === 'harness') {
        if (st?.phase !== 'connected' || remote === undefined || lifetime === undefined || lifetime.signal.aborted) {
          return { ok: false, code: 'REMOTE_CALL_FAILED', message: '目标远端主机未建立持久连接' }
        }
        return serializeByHost(hostId, async () => {
          const scoped = createScopedSignal(signal === undefined ? lifetime.signal : AbortSignal.any([signal, lifetime.signal]))
          let dispatched = false
          try {
            scoped.signal.throwIfAborted()
            const paths = hostWorkspacePaths(st, workspaceId)
            if (gateway === undefined || !supportsNativeWrites(remote, gateway)) throw new Error('目标主机不支持原生网关操作')
            if (paths.size === 0) throw new Error('目标主机未注册该 Harness 工作区')
            const createReq: Record<string, unknown> = { workspaceId }
            const preset = input.preset?.trim()
            if (preset) createReq['agentPreset'] = preset
            let candidate: string | undefined
            if (input.reuseBlank !== false) {
              candidate = selectBlankCandidate(await readSessionCatalog(gateway, scoped.signal), st.archivedSessionIds ?? [],
                workspaceId, paths, input.currentSessionId?.trim())
              if (candidate !== undefined) createReq['sessionId'] = candidate
            }
            scoped.signal.throwIfAborted()
            dispatched = true
            const value = await invokeLiveGateway(gateway, 'session/create', { request: createReq }, scoped.signal)
            const receipt = asRecord(value)
            const session = asRecord(receipt?.['session']) ?? receipt
            const sessionId = forkSessionId(value) ?? actionString(session ?? {}, 'sessionId') ?? actionString(session ?? {}, 'id')
            if (sessionId === undefined) throw new RemoteWriteReceiptMissing('远端创建会话未返回会话 ID')
            if (scoped.signal.aborted) router.retainSessionBinding(hostId, sessionId)
            const receiptError = scoped.signal.aborted ? undefined : router.bindSessionReceipt(hostId, sessionId, workspaceId)
            await refreshAfterAction(hostId, st, remote, scoped.signal)
            const bindingError = receiptError ?? router.sessionBindingError(hostId, sessionId) ??
              (scoped.signal.aborted || !canRouteNatively(st.liveGateway) ? '无法绑定新会话的原生路由' : undefined)
            if (bindingError === undefined) router.attachHostEvents(hostId)
            return {
              ok: true, sessionId, nativeRouting: bindingError === undefined,
              ...(bindingError === undefined ? {} : { bindingError }),
              reusedBlank: candidate !== undefined && matchesSessionId(sessionId, candidate),
            }
          } catch (error) {
            const failure = gatewayWriteFailure(error, dispatched)
            if (failure.uncertainOutcome) await reconcileUncertainWrite(hostId, st, remote, lifetime.signal)
            return failure
          } finally {
            scoped.cleanup()
          }
        })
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
        let dispatched = false
        try {
          scoped.signal.throwIfAborted()
          dispatched = true
          const value = await invokeLiveGateway(
            st.liveGateway,
            'agentPresets/select',
            { agentId: sessionId, agentPreset: preset },
            scoped.signal,
          )
          return { ok: true, preset: typeof value === 'string' ? value : preset }
        } catch (error) {
          return gatewayWriteFailure(error, dispatched)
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
        return { ok: false, ...unavailableRemote(ctx, client ? 'setMode' : undefined) }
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
