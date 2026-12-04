/**
 * 会话级 Typert 路由器（Session-Scoped Typert Router）。
 *
 * 在保持本地 DSH 全局连接（侧栏工作区、本地会话、设置、账号）100% 不切换的前提下，
 * 仅对已绑定到某个 `ds-harness-remote` 远端主机的 `sessionId` / `workspaceId`
 * 将原生 Typert RPC（`dispatchRpc` / `invoke`）与流（`openWireStream` / `stream`）
 * 透明转发至该远端主机的持久化 `RemoteTypertGateway`，使 DSH 原生主对话界面
 * （聊天、工具卡、审批、右侧文件树与远端终端）直接可用。
 */

export interface RemoteLiveGatewayLike {
  invoke?: (request: {
    namespace: string
    method: string
    args?: Record<string, unknown>
    signal?: AbortSignal
  }) => Promise<unknown>
  dispatch?: (endpoint: string, payload: unknown, signal: AbortSignal) => Promise<unknown>
  open?: (endpoint: string, payload: unknown, signal: AbortSignal, uplink?: unknown) => Promise<AsyncIterable<unknown>>
}

export interface HostTypertGatewayMutable {
  invoke?: (request: Record<string, unknown>) => Promise<unknown>
  stream?: (request: Record<string, unknown>) => Promise<AsyncIterable<unknown>>
  dispatchRpc?: (...args: unknown[]) => Promise<unknown>
  openWireStream?: (...args: unknown[]) => Promise<AsyncIterable<unknown>>
}

const GLOBAL_LOCAL_ONLY_ENDPOINTS = new Set([
  'workspace/follow',
  'session/list',
  'account/getState',
  'account/watch',
  'settings/describe',
  'settings/mutate',
  'pluginManager/listPlugins',
  'pluginManager/listBundles',
])

const GLOBAL_LOCAL_ONLY_PREFIXES = ['account/', 'settings/', 'pluginManager/', 'auth/', 'deepseekAccount/']

function isGlobalLocalEndpoint(endpoint: string): boolean {
  if (GLOBAL_LOCAL_ONLY_ENDPOINTS.has(endpoint)) return true
  for (const prefix of GLOBAL_LOCAL_ONLY_PREFIXES) {
    if (endpoint.startsWith(prefix)) return true
  }
  return false
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function bareSessionId(id: string): string {
  return id.startsWith('session-') ? id.slice('session-'.length) : id
}

/**
 * 从任意 DSH Typert payload（`dispatchRpc` / `openWireStream` / `invoke`）中提取
 * `sessionId` 与 `workspaceId`。
 */
export function extractRoutingIds(payload: unknown): {
  sessionId: string | undefined
  workspaceId: string | undefined
} {
  if (!isPlainObject(payload)) return { sessionId: undefined, workspaceId: undefined }
  const args = isPlainObject(payload['args']) ? payload['args'] : payload
  const req = isPlainObject(args['request'])
    ? args['request']
    : isPlainObject(args['_request'])
      ? args['_request']
      : args
  const address = isPlainObject(req['address']) ? req['address'] : undefined
  const fileScope = isPlainObject(args['workspaceFileScope'])
    ? args['workspaceFileScope']
    : isPlainObject(req['workspaceFileScope'])
      ? req['workspaceFileScope']
      : undefined
  const agent = isPlainObject(args['agent']) ? args['agent'] : isPlainObject(req['agent']) ? req['agent'] : undefined

  const sessionId =
    nonEmptyString(req['sessionId']) ??
    nonEmptyString(req['agentId']) ??
    nonEmptyString(req['agent']) ??
    nonEmptyString(address?.['sessionId']) ??
    nonEmptyString(address?.['childSessionId']) ??
    nonEmptyString(fileScope?.['sessionId']) ??
    nonEmptyString(agent?.['sessionId']) ??
    nonEmptyString(args['sessionId']) ??
    nonEmptyString(args['agentId']) ??
    nonEmptyString(args['agent'])

  const workspaceId =
    nonEmptyString(req['workspaceId']) ??
    nonEmptyString(fileScope?.['workspaceId']) ??
    nonEmptyString(args['workspaceId'])

  return { sessionId, workspaceId }
}

export interface SessionScopedTypertRouterOptions {
  /** 处于完整 Remote 模式时路由器完全退让，交由 `ds-harness-remote` 自身接管。 */
  readonly isFullRemoteMode: () => boolean
  /** 按 `hostId` 取当前存活的远端持久化 `RemoteTypertGateway`。 */
  readonly resolveHostGateway: (hostId: string) => RemoteLiveGatewayLike | undefined
}

export interface SessionScopedTypertRouter {
  bindSession(hostId: string, sessionId?: string, workspaceId?: string): void
  bindWorkspace(hostId: string, workspaceId: string): void
  unbindHost(hostId: string): void
  resolveHostForPayload(endpoint: string, payload: unknown): string | undefined
  install(gateway: HostTypertGatewayMutable): () => void
}

export function createSessionScopedTypertRouter(
  options: SessionScopedTypertRouterOptions,
): SessionScopedTypertRouter {
  const sessionToHost = new Map<string, string>()
  const workspaceToHost = new Map<string, string>()

  const bindSession = (hostId: string, sessionId?: string, workspaceId?: string): void => {
    const h = hostId.trim()
    if (h === '') return
    if (typeof sessionId === 'string' && sessionId.trim() !== '') {
      const s = sessionId.trim()
      const bare = bareSessionId(s)
      sessionToHost.set(s, h)
      sessionToHost.set(bare, h)
      sessionToHost.set(`session-${bare}`, h)
    }
    if (typeof workspaceId === 'string' && workspaceId.trim() !== '') {
      workspaceToHost.set(workspaceId.trim(), h)
    }
  }

  const bindWorkspace = (hostId: string, workspaceId: string): void => {
    const h = hostId.trim()
    const w = workspaceId.trim()
    if (h === '' || w === '') return
    workspaceToHost.set(w, h)
  }

  const unbindHost = (hostId: string): void => {
    for (const [k, v] of sessionToHost) {
      if (v === hostId) sessionToHost.delete(k)
    }
    for (const [k, v] of workspaceToHost) {
      if (v === hostId) workspaceToHost.delete(k)
    }
  }

  const resolveHostForPayload = (endpoint: string, payload: unknown): string | undefined => {
    if (options.isFullRemoteMode()) return undefined
    if (isGlobalLocalEndpoint(endpoint)) return undefined
    const { sessionId, workspaceId } = extractRoutingIds(payload)
    if (sessionId !== undefined) {
      const hit = sessionToHost.get(sessionId) ?? sessionToHost.get(bareSessionId(sessionId))
      if (hit !== undefined) return hit
    }
    if (workspaceId !== undefined) {
      const hit = workspaceToHost.get(workspaceId)
      if (hit !== undefined) return hit
    }
    return undefined
  }

  const install = (gateway: HostTypertGatewayMutable): (() => void) => {
    const origInvoke = gateway.invoke
    const origStream = gateway.stream
    const origDispatch = gateway.dispatchRpc
    const origOpen = gateway.openWireStream

    const wrappedInvoke =
      typeof origInvoke === 'function'
        ? async (request: Record<string, unknown>): Promise<unknown> => {
            const ns = typeof request['namespace'] === 'string' ? request['namespace'] : ''
            const method = typeof request['method'] === 'string' ? request['method'] : ''
            const endpoint = `${ns}/${method}`
            const hostId = resolveHostForPayload(endpoint, { args: request['args'] })
            if (hostId !== undefined) {
              const remoteGw = options.resolveHostGateway(hostId)
              if (typeof remoteGw?.invoke === 'function') {
                const res = await remoteGw.invoke({
                  namespace: ns,
                  method,
                  ...(isPlainObject(request['args']) ? { args: request['args'] } : {}),
                  ...(request['signal'] instanceof AbortSignal ? { signal: request['signal'] } : {}),
                })
                if (endpoint === 'session/fork' && typeof res === 'string' && res !== '') {
                  bindSession(hostId, res)
                }
                return res
              }
            }
            return origInvoke.call(gateway, request)
          }
        : undefined

    const wrappedStream =
      typeof origStream === 'function'
        ? async (request: Record<string, unknown>): Promise<AsyncIterable<unknown>> => {
            const ns = typeof request['namespace'] === 'string' ? request['namespace'] : ''
            const method = typeof request['method'] === 'string' ? request['method'] : ''
            const endpoint = `${ns}/${method}`
            const hostId = resolveHostForPayload(endpoint, { args: request['args'] })
            if (hostId !== undefined) {
              const remoteGw = options.resolveHostGateway(hostId)
              if (typeof remoteGw?.open === 'function') {
                const signal =
                  request['signal'] instanceof AbortSignal ? request['signal'] : new AbortController().signal
                return remoteGw.open(endpoint, { args: request['args'] }, signal, request['uplink'])
              }
            }
            return origStream.call(gateway, request)
          }
        : undefined

    const wrappedDispatch =
      typeof origDispatch === 'function'
        ? async (...args: unknown[]): Promise<unknown> => {
            const endpoint = typeof args[0] === 'string' ? args[0] : ''
            const payload = args[1]
            const signal = args[2] instanceof AbortSignal ? args[2] : new AbortController().signal
            const hostId = resolveHostForPayload(endpoint, payload)
            if (hostId !== undefined) {
              const remoteGw = options.resolveHostGateway(hostId)
              if (typeof remoteGw?.dispatch === 'function') {
                const res = await remoteGw.dispatch(endpoint, payload, signal)
                if (
                  endpoint === 'session/fork' &&
                  isPlainObject(res) &&
                  res['ok'] === true &&
                  typeof res['value'] === 'string'
                ) {
                  bindSession(hostId, res['value'])
                }
                return res
              }
            }
            return origDispatch.apply(gateway, args)
          }
        : undefined

    // 必须保留 5 个显式形参（`.length === 5`），否则 `ds-harness-remote` 的
    // `usesRc1Arity(open) => open.length >= 5` 会误判为旧 3 参签名，从而丢弃 `peer`
    // 导致本地会话报 `Cannot read properties of undefined (reading 'signal')`。
    const wrappedOpen =
      typeof origOpen === 'function'
        ? async function (
            endpoint: unknown,
            payload: unknown,
            arg2: unknown,
            arg3: unknown,
            arg4: unknown,
          ): Promise<AsyncIterable<unknown>> {
            const ep = typeof endpoint === 'string' ? endpoint : ''
            const hostId = resolveHostForPayload(ep, payload)
            if (hostId !== undefined) {
              const remoteGw = options.resolveHostGateway(hostId)
              if (typeof remoteGw?.open === 'function') {
                const is5Arg = arguments.length >= 4 || arg4 instanceof AbortSignal || arg3 !== undefined
                const rawSignal = is5Arg ? arg4 : arg2
                const signal = rawSignal instanceof AbortSignal ? rawSignal : new AbortController().signal
                const uplink = is5Arg ? arg2 : undefined
                return remoteGw.open(ep, payload, signal, uplink)
              }
            }
            return Reflect.apply(origOpen, gateway, arguments)
          }
        : undefined

    if (wrappedInvoke !== undefined) gateway.invoke = wrappedInvoke
    if (wrappedStream !== undefined) gateway.stream = wrappedStream
    if (wrappedDispatch !== undefined) gateway.dispatchRpc = wrappedDispatch
    if (wrappedOpen !== undefined) gateway.openWireStream = wrappedOpen

    return () => {
      if (wrappedInvoke !== undefined && gateway.invoke === wrappedInvoke) gateway.invoke = origInvoke
      if (wrappedStream !== undefined && gateway.stream === wrappedStream) gateway.stream = origStream
      if (wrappedDispatch !== undefined && gateway.dispatchRpc === wrappedDispatch) gateway.dispatchRpc = origDispatch
      if (wrappedOpen !== undefined && gateway.openWireStream === wrappedOpen) gateway.openWireStream = origOpen
    }
  }

  return {
    bindSession,
    bindWorkspace,
    unbindHost,
    resolveHostForPayload,
    install,
  }
}
