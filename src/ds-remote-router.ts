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

export interface HostEventClientLike {
  readonly id?: string
  readonly answers?: boolean
  readonly signal?: AbortSignal
  readonly queue?: {
    push?: (frame: unknown) => unknown
  }
}

export interface HostTypertGatewayMutable {
  invoke?: (request: Record<string, unknown>) => Promise<unknown>
  stream?: (request: Record<string, unknown>) => Promise<AsyncIterable<unknown>>
  dispatchRpc?: (...args: unknown[]) => Promise<unknown>
  openWireStream?: (...args: unknown[]) => Promise<AsyncIterable<unknown>>
  remoteEventClients?: Map<string, HostEventClientLike>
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
  attachHostEvents(hostId: string): void
  unbindHost(hostId: string): void
  resolveHostForPayload(endpoint: string, payload: unknown): string | undefined
  install(gateway: HostTypertGatewayMutable): () => void
}

export function createSessionScopedTypertRouter(
  options: SessionScopedTypertRouterOptions,
): SessionScopedTypertRouter {
  const sessionToHost = new Map<string, string>()
  const workspaceToHost = new Map<string, string>()

  interface LocalEventSink {
    readonly sinkId: string
    localClientId?: string
    push(frame: unknown): void
  }

  interface RemoteEventRoute {
    readonly hostId: string
    readonly remoteClientId: string
    remainingDeliveries: number
  }

  let sinkSeq = 0
  let installedGateway: HostTypertGatewayMutable | undefined
  const activeEventSinks = new Set<LocalEventSink>()
  const activeControlSinks = new Set<LocalEventSink>()
  const hostEventBridges = new Map<string, { gw: RemoteLiveGatewayLike; ac: AbortController }>()
  const remoteEventRoutes = new Map<string, RemoteEventRoute>()

  const deliverFrameToLocalClients = (frame: unknown, excludeClientId?: string): number => {
    let delivered = 0
    const wrappedClientIds = new Set<string>()
    for (const sink of activeEventSinks) {
      if (sink.localClientId !== undefined) {
        wrappedClientIds.add(sink.localClientId)
      }
      if (excludeClientId !== undefined && sink.localClientId === excludeClientId) continue
      sink.push(frame)
      delivered += 1
    }
    const existingClients = installedGateway?.remoteEventClients
    if (existingClients instanceof Map) {
      for (const [cid, client] of existingClients) {
        if (wrappedClientIds.has(cid)) continue
        if (excludeClientId !== undefined && cid === excludeClientId) continue
        if (client?.answers === true && !client?.signal?.aborted && typeof client?.queue?.push === 'function') {
          client.queue.push(frame)
          delivered += 1
        }
      }
    }
    return delivered
  }

  const cancelHostPendingEvents = (hostId: string): void => {
    for (const [eventId, route] of [...remoteEventRoutes.entries()]) {
      if (route.hostId !== hostId) continue
      remoteEventRoutes.delete(eventId)
      deliverFrameToLocalClients({ type: 'cancel', eventId })
    }
  }

  const multiplexLocalStream = (
    localStream: AsyncIterable<unknown>,
    sinkSet: Set<LocalEventSink>,
    captureReadyClientId: boolean,
  ): AsyncIterable<unknown> => {
    const queue: unknown[] = []
    let waiter: (() => void) | null = null
    let localDone = false
    let localError: unknown
    let hasLocalError = false

    const wake = (): void => {
      if (waiter !== null) {
        const w = waiter
        waiter = null
        w()
      }
    }

    const sink: LocalEventSink = {
      sinkId: `sink-${++sinkSeq}`,
      push(frame: unknown) {
        if (localDone) return
        queue.push(frame)
        wake()
      },
    }
    sinkSet.add(sink)

    const pumpLocal = (async () => {
      try {
        for await (const frame of localStream) {
          if (
            captureReadyClientId &&
            isPlainObject(frame) &&
            frame['type'] === 'ready' &&
            typeof frame['clientId'] === 'string' &&
            frame['clientId'] !== ''
          ) {
            sink.localClientId = frame['clientId']
          }
          queue.push(frame)
          wake()
        }
      } catch (err) {
        localError = err
        hasLocalError = true
      } finally {
        localDone = true
        sinkSet.delete(sink)
        wake()
      }
    })()

    return {
      async *[Symbol.asyncIterator]() {
        try {
          while (true) {
            while (queue.length > 0) {
              yield queue.shift()
            }
            if (localDone) {
              if (hasLocalError) throw localError
              return
            }
            await new Promise<void>((resolve) => {
              waiter = resolve
            })
          }
        } finally {
          localDone = true
          sinkSet.delete(sink)
          void pumpLocal.catch(() => undefined)
        }
      },
    }
  }

  const multiplexLocalEventStream = (localStream: AsyncIterable<unknown>): AsyncIterable<unknown> =>
    multiplexLocalStream(localStream, activeEventSinks, true)

  const multiplexLocalControlStream = (localStream: AsyncIterable<unknown>): AsyncIterable<unknown> =>
    multiplexLocalStream(localStream, activeControlSinks, false)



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

  const attachHostEvents = (hostId: string): void => {
    const h = hostId.trim()
    if (h === '') return
    const remoteGw = options.resolveHostGateway(h)
    if (typeof remoteGw?.open !== 'function') return
    const existing = hostEventBridges.get(h)
    if (existing !== undefined) {
      if (existing.gw === remoteGw && !existing.ac.signal.aborted) return
      existing.ac.abort()
      hostEventBridges.delete(h)
    }
    const ac = new AbortController()
    hostEventBridges.set(h, { gw: remoteGw, ac })

    void (async () => {
      let remoteClientId: string | undefined
      try {
        const stream = await remoteGw.open!('$events', { args: {} }, ac.signal)
        for await (const frame of stream) {
          if (ac.signal.aborted) break
          if (!isPlainObject(frame)) continue
          const fType = frame['type']
          if (fType === 'ready') {
            if (typeof frame['clientId'] === 'string' && frame['clientId'] !== '') {
              remoteClientId = frame['clientId']
            }
            continue
          }
          if (fType === 'waterfall') {
            if (options.isFullRemoteMode()) continue
            const eventId = typeof frame['eventId'] === 'string' ? frame['eventId'] : ''
            if (eventId === '' || remoteClientId === undefined) continue
            if (typeof frame['agentId'] === 'string' && frame['agentId'].trim() !== '') {
              bindSession(h, frame['agentId'])
            }
            const delivered = deliverFrameToLocalClients(frame)
            if (delivered > 0) {
              remoteEventRoutes.set(eventId, {
                hostId: h,
                remoteClientId,
                remainingDeliveries: delivered,
              })
            } else if (typeof remoteGw.dispatch === 'function') {
              void remoteGw
                .dispatch(
                  '$events/result',
                  { args: { clientId: remoteClientId, eventId, outcome: { kind: 'next' } } },
                  ac.signal,
                )
                .catch(() => undefined)
            }
            continue
          }
          if (fType === 'cancel') {
            const eventId = typeof frame['eventId'] === 'string' ? frame['eventId'] : ''
            if (eventId !== '' && remoteEventRoutes.delete(eventId)) {
              deliverFrameToLocalClients(frame)
            }
          }
        }
      } catch {
        // 远端断连或流取消，由 finally 清理未决事件
      } finally {
        if (hostEventBridges.get(h)?.ac === ac) {
          hostEventBridges.delete(h)
        }
        cancelHostPendingEvents(h)
      }
    })()

    // 同步桥接远端 session/control 投影增量帧（modelSelection / title / permissionPreset 等），过滤远端 baseline
    void (async () => {
      try {
        const controlStream = await remoteGw.open!('session/control', { args: {} }, ac.signal)
        for await (const frame of controlStream) {
          if (ac.signal.aborted) break
          if (options.isFullRemoteMode()) continue
          if (!isPlainObject(frame)) continue
          if (frame['type'] === 'baseline') continue
          if (typeof frame['sessionId'] !== 'string' || !Array.isArray(frame['changes'])) continue
          for (const sink of activeControlSinks) {
            sink.push(frame)
          }
        }
      } catch {
        // 远端断连或不支持 session/control 时静默退出
      }
    })()
  }

  const unbindHost = (hostId: string): void => {
    const bridge = hostEventBridges.get(hostId)
    if (bridge !== undefined) {
      hostEventBridges.delete(hostId)
      bridge.ac.abort()
    }
    cancelHostPendingEvents(hostId)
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
    installedGateway = gateway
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
            if (
              !options.isFullRemoteMode() &&
              endpoint === '$events/result' &&
              isPlainObject(payload) &&
              isPlainObject(payload['args'])
            ) {
              const evArgs = payload['args'] as Record<string, unknown>
              const eventId = typeof evArgs['eventId'] === 'string' ? evArgs['eventId'] : undefined
              const route = eventId !== undefined ? remoteEventRoutes.get(eventId) : undefined
              if (route !== undefined && eventId !== undefined) {
                const localCid = typeof evArgs['clientId'] === 'string' ? evArgs['clientId'] : undefined
                const outcome = isPlainObject(evArgs['outcome']) ? evArgs['outcome'] : undefined
                const outcomeKind = outcome?.['kind']
                if (outcomeKind === 'next') {
                  route.remainingDeliveries -= 1
                  if (route.remainingDeliveries > 0) {
                    return { ok: true, value: undefined }
                  }
                }
                remoteEventRoutes.delete(eventId)
                if (outcomeKind !== 'next') {
                  deliverFrameToLocalClients({ type: 'cancel', eventId }, localCid)
                }
                const remoteGw = options.resolveHostGateway(route.hostId)
                if (typeof remoteGw?.dispatch === 'function') {
                  return remoteGw.dispatch(
                    '$events/result',
                    { args: { ...evArgs, clientId: route.remoteClientId } },
                    signal,
                  )
                }
                return { ok: true, value: undefined }
              }
            }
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
            if (!options.isFullRemoteMode() && ep === '$events') {
              const localStream = await Reflect.apply(origOpen, gateway, arguments)
              return multiplexLocalEventStream(localStream)
            }
            if (!options.isFullRemoteMode() && ep === 'session/control') {
              const localStream = await Reflect.apply(origOpen, gateway, arguments)
              return multiplexLocalControlStream(localStream)
            }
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
      if (installedGateway === gateway) installedGateway = undefined
      if (wrappedInvoke !== undefined && gateway.invoke === wrappedInvoke) gateway.invoke = origInvoke
      if (wrappedStream !== undefined && gateway.stream === wrappedStream) gateway.stream = origStream
      if (wrappedDispatch !== undefined && gateway.dispatchRpc === wrappedDispatch) gateway.dispatchRpc = origDispatch
      if (wrappedOpen !== undefined && gateway.openWireStream === wrappedOpen) gateway.openWireStream = origOpen
    }
  }

  return {
    bindSession,
    bindWorkspace,
    attachHostEvents,
    unbindHost,
    resolveHostForPayload,
    install,
  }
}
