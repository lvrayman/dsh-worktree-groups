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

export function forkSessionId(result: unknown): string | undefined {
  const id = isPlainObject(result) ? result['sessionId'] : result
  return typeof id === 'string' && id.trim() !== '' ? id : undefined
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
  parentSessionId?: string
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
    nonEmptyString(req['childSessionId']) ??
    nonEmptyString(req['agentId']) ??
    nonEmptyString(req['agent']) ??
    nonEmptyString(address?.['sessionId']) ??
    nonEmptyString(address?.['childSessionId']) ??
    nonEmptyString(fileScope?.['sessionId']) ??
    nonEmptyString(agent?.['sessionId']) ??
    nonEmptyString(args['sessionId']) ??
    nonEmptyString(args['childSessionId']) ??
    nonEmptyString(args['agentId']) ??
    nonEmptyString(args['agent'])

  const parentSessionId =
    nonEmptyString(address?.['parentSessionId']) ??
    nonEmptyString(req['parentSessionId']) ??
    nonEmptyString(args['parentSessionId'])

  const workspaceId =
    nonEmptyString(req['workspaceId']) ??
    nonEmptyString(fileScope?.['workspaceId']) ??
    nonEmptyString(args['workspaceId'])

  return parentSessionId !== undefined
    ? { sessionId, workspaceId, parentSessionId }
    : { sessionId, workspaceId }
}

export interface RemoteHostSessionStateSeed {
  readonly sessionId: string
  readonly origin?: string
  readonly parentSessionId?: string
  readonly running?: boolean
}

export interface SessionScopedTypertRouterOptions {
  /** 处于完整 Remote 模式时路由器完全退让，交由 `ds-harness-remote` 自身接管。 */
  readonly isFullRemoteMode: () => boolean
  /** 按 `hostId` 取当前存活的远端持久化 `RemoteTypertGateway`。 */
  readonly resolveHostGateway: (hostId: string) => RemoteLiveGatewayLike | undefined
  /** 检查一个裸会话 ID 是否属于本机（用于防止未绑定远端状态事件碰撞本机会话）。 */
  readonly isLocalSessionId?: (bareSessionId: string) => boolean
  /**
   * 优先通过宿主 `sessionController.controlState.broadcast` 投递远端 `session/control` 增量帧，
   * 使 `router.install` 之前已打开的标签页也能收到投影增量；返回 `true` 表示已投递。
   */
  readonly broadcastControlFrame?: (frame: unknown) => boolean
}

export interface SessionScopedTypertRouter {
  bindSession(hostId: string, sessionId: string, workspaceId?: string): string | undefined
  bindSessionReceipt(hostId: string, sessionId: string, workspaceId?: string): string | undefined
  retainSessionBinding(hostId: string, sessionId: string): void
  sessionBindingError(hostId: string, sessionId: string): string | undefined
  replaceHostSessions(hostId: string, sessionIds: readonly string[]): void
  hasHostSession(hostId: string, sessionId: string): boolean
  confirmHostSession(hostId: string, sessionId: string): void
  bindWorkspace(hostId: string, workspaceId: string): void
  seedHostSessionStates(hostId: string, items: readonly RemoteHostSessionStateSeed[]): void
  publishBoundSessionStatus(hostId: string, sessionId: string, running: boolean): void
  getCachedSessionRunning(hostId: string, sessionId: string): boolean | undefined
  attachHostEvents(hostId: string): void
  unbindHost(hostId: string): void
  resolveHostForPayload(endpoint: string, payload: unknown): string | undefined
  install(gateway: HostTypertGatewayMutable): () => void
}

export function createSessionScopedTypertRouter(
  options: SessionScopedTypertRouterOptions,
): SessionScopedTypertRouter {
  interface SessionOwnership {
    readonly hosts: Set<string>
    // 通过同一连接的会话目录或创建/分叉回执确认，独立于树的展示范围。
    readonly confirmedHosts: Set<string>
    // 断线时保留，阻止已打开会话的请求落入本机或被其他主机接管。
    boundHostId?: string
    // 写回执能证明同一个 ID 来自另一个主机，源主机断线后也保留此证据。
    conflictingReceipt?: boolean
  }

  const sessions = new Map<string, SessionOwnership>()
  const treeSessions = new Map<string, Set<string>>()
  const disconnectedError = '远端主机连接已断开或尚未重新确认会话归属，请重新连接'
  const conflictError = '远端会话 ID 存在跨主机归属冲突，无法使用原生路由'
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
  const hostChildrenByParent = new Map<string, Map<string, Set<string>>>()
  const liveStatusObserved = new Map<string, Set<string>>()
  const cachedRunning = new Map<string, Map<string, { rawId: string; running: boolean }>>()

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



  const ownershipOf = (id: string): SessionOwnership => {
    let ownership = sessions.get(id)
    if (ownership === undefined) {
      ownership = { hosts: new Set(), confirmedHosts: new Set() }
      sessions.set(id, ownership)
    }
    return ownership
  }

  const replaceHostSessions = (hostId: string, sessionIds: readonly string[]): void => {
    const next = new Set<string>()
    for (const raw of sessionIds) {
      const id = nonEmptyString(raw)
      if (id !== undefined) next.add(bareSessionId(id))
    }
    next.delete('')
    for (const id of treeSessions.get(hostId) ?? []) {
      const ownership = sessions.get(id)
      if (ownership === undefined || next.has(id) || ownership.confirmedHosts.has(hostId)) continue
      ownership.hosts.delete(hostId)
      if (ownership.hosts.size === 0 && ownership.boundHostId === undefined) sessions.delete(id)
    }
    if (next.size === 0) treeSessions.delete(hostId)
    else treeSessions.set(hostId, next)
    for (const id of next) ownershipOf(id).hosts.add(hostId)
  }

  const confirmHostSession = (hostId: string, sessionId: string): void => {
    const id = bareSessionId(sessionId.trim())
    if (id === '' || options.resolveHostGateway(hostId) === undefined) return
    const ownership = ownershipOf(id)
    ownership.hosts.add(hostId)
    ownership.confirmedHosts.add(hostId)
  }

  const hasOwnershipConflict = (ownership: SessionOwnership): boolean =>
    ownership.hosts.size > 1 || ownership.conflictingReceipt === true

  const bindSession = (hostId: string, sessionId: string, workspaceId?: string): string | undefined => {
    const h = hostId.trim()
    const id = bareSessionId(sessionId.trim())
    if (h === '' || id === '') return '缺少 hostId 或 sessionId'
    if (options.resolveHostGateway(h) === undefined) return disconnectedError
    confirmHostSession(h, sessionId)
    const ownership = ownershipOf(id)
    if (hasOwnershipConflict(ownership) || (ownership.boundHostId !== undefined && ownership.boundHostId !== h)) {
      return conflictError
    }
    ownership.boundHostId = h
    bindKnownDescendants(h, id)
    if (workspaceId !== undefined) bindWorkspace(h, workspaceId)
    return undefined
  }

  const bindWorkspace = (hostId: string, workspaceId: string): void => {
    const h = hostId.trim()
    const w = workspaceId.trim()
    if (h === '' || w === '') return
    workspaceToHost.set(w, h)
  }

  const ownsHostSession = (hostId: string, sessionId: unknown, gateway: RemoteLiveGatewayLike): boolean => {
    const id = nonEmptyString(sessionId)
    if (id === undefined || options.resolveHostGateway(hostId) !== gateway) return false
    const ownership = sessions.get(bareSessionId(id))
    return ownership !== undefined && ownership.hosts.has(hostId) && !hasOwnershipConflict(ownership)
  }

  const ownsBoundSession = (hostId: string, sessionId: unknown, gateway: RemoteLiveGatewayLike): boolean => {
    const id = nonEmptyString(sessionId)
    if (id === undefined || options.resolveHostGateway(hostId) !== gateway) return false
    const ownership = sessions.get(bareSessionId(id))
    return ownership?.boundHostId === hostId && !hasOwnershipConflict(ownership) && ownership.hosts.has(hostId)
  }

  const bindKnownDescendants = (hostId: string, bareParentId: string): void => {
    const childrenByParent = hostChildrenByParent.get(hostId)
    if (childrenByParent === undefined) return
    const queue = [bareParentId]
    const visited = new Set<string>(queue)
    while (queue.length > 0) {
      const cur = queue.shift()!
      const kids = childrenByParent.get(cur)
      if (kids === undefined) continue
      for (const childBareId of kids) {
        if (visited.has(childBareId)) continue
        visited.add(childBareId)
        const childOwnership = sessions.get(childBareId)
        if (childOwnership !== undefined && !hasOwnershipConflict(childOwnership) && childOwnership.hosts.has(hostId)) {
          if (childOwnership.boundHostId === undefined) {
            childOwnership.boundHostId = hostId
          }
        }
        queue.push(childBareId)
      }
    }
  }

  const registerHostSubagent = (hostId: string, rawChildId: string, rawParentId: string): boolean => {
    const h = hostId.trim()
    const childBare = bareSessionId(rawChildId.trim())
    const parentBare = bareSessionId(rawParentId.trim())
    if (h === '' || childBare === '' || parentBare === '' || childBare === parentBare) return false
    if (options.resolveHostGateway(h) === undefined) return false
    const parentOwnership = sessions.get(parentBare)
    if (parentOwnership === undefined || !parentOwnership.hosts.has(h) || hasOwnershipConflict(parentOwnership)) {
      return false
    }
    const childOwnership = ownershipOf(childBare)
    childOwnership.hosts.add(h)
    childOwnership.confirmedHosts.add(h)
    let childrenByParent = hostChildrenByParent.get(h)
    if (childrenByParent === undefined) {
      childrenByParent = new Map()
      hostChildrenByParent.set(h, childrenByParent)
    }
    let kids = childrenByParent.get(parentBare)
    if (kids === undefined) {
      kids = new Set()
      childrenByParent.set(parentBare, kids)
    }
    kids.add(childBare)
    if (
      parentOwnership.boundHostId === h &&
      !hasOwnershipConflict(childOwnership) &&
      (childOwnership.boundHostId === undefined || childOwnership.boundHostId === h)
    ) {
      childOwnership.boundHostId = h
      bindKnownDescendants(h, childBare)
    }
    return true
  }

  const extractSubagentCatalogIds = (val: unknown): string[] => {
    if (!Array.isArray(val)) return []
    const ids: string[] = []
    for (const item of val) {
      if (!isPlainObject(item) || item['mode'] === 'external') continue
      const id = nonEmptyString(item['id'])
      if (id !== undefined) ids.push(id)
    }
    return ids
  }

  const ingestControlBaseline = (hostId: string, frame: Record<string, unknown>): void => {
    const value = isPlainObject(frame['value']) ? frame['value'] : undefined
    const projections = isPlainObject(value?.['projections']) ? value['projections'] : undefined
    if (projections === undefined) return
    const pairs: Array<{ parentId: string; childId: string }> = []
    for (const [parentId, block] of Object.entries(projections)) {
      if (!isPlainObject(block) || !isPlainObject(block['values'])) continue
      for (const childId of extractSubagentCatalogIds(block['values']['subagentCatalog'])) {
        pairs.push({ parentId, childId })
      }
    }
    let progressed = true
    while (progressed) {
      progressed = false
      for (const { parentId, childId } of pairs) {
        const childOwnership = sessions.get(bareSessionId(childId))
        const alreadyKnown = childOwnership?.hosts.has(hostId) === true
        const alreadyBound = childOwnership?.boundHostId === hostId
        if (registerHostSubagent(hostId, childId, parentId)) {
          const updated = sessions.get(bareSessionId(childId))
          if ((!alreadyKnown && updated?.hosts.has(hostId)) || (!alreadyBound && updated?.boundHostId === hostId)) {
            progressed = true
          }
        }
      }
    }
  }

  const ingestControlProjection = (hostId: string, sessionId: unknown, changes: readonly unknown[]): void => {
    const parentId = nonEmptyString(sessionId)
    if (parentId === undefined) return
    for (const change of changes) {
      if (!isPlainObject(change) || change['key'] !== 'subagentCatalog') continue
      for (const childId of extractSubagentCatalogIds(change['val'])) {
        registerHostSubagent(hostId, childId, parentId)
      }
    }
  }

  const deliverControlFrame = (frame: unknown): void => {
    if (typeof options.broadcastControlFrame === 'function') {
      try {
        if (options.broadcastControlFrame(frame)) return
      } catch {
        // 回落至本地多路复用控制流
      }
    }
    for (const sink of activeControlSinks) {
      sink.push(frame)
    }
  }

  const canForwardStatusForHost = (hostId: string, sessionId: string, gateway: RemoteLiveGatewayLike): boolean => {
    if (ownsBoundSession(hostId, sessionId, gateway)) return true
    if (!ownsHostSession(hostId, sessionId, gateway)) return false
    const bare = bareSessionId(sessionId)
    const ownership = sessions.get(bare)
    if (ownership?.boundHostId !== undefined && ownership.boundHostId !== hostId) return false
    if (options.isLocalSessionId?.(bare) === true) return false
    return true
  }

  const recordAndEmitStatus = (
    hostId: string,
    rawSessionId: string,
    running: boolean,
    source: 'live' | 'seed',
    gateway: RemoteLiveGatewayLike,
  ): void => {
    const sessionId = rawSessionId.trim()
    const bare = bareSessionId(sessionId)
    if (bare === '') return
    if (source === 'seed' && liveStatusObserved.get(hostId)?.has(bare)) return
    if (source === 'live') {
      let set = liveStatusObserved.get(hostId)
      if (set === undefined) {
        set = new Set()
        liveStatusObserved.set(hostId, set)
      }
      set.add(bare)
    }
    let cache = cachedRunning.get(hostId)
    if (cache === undefined) {
      cache = new Map()
      cachedRunning.set(hostId, cache)
    }
    const prevRunning = cache.get(bare)?.running
    cache.set(bare, { rawId: sessionId, running })
    // 种子快照仅推送正在运行或 true -> false 跳变，禁止对成百上千条空闲会话产生事件风暴
    if (source === 'seed' && !running && prevRunning !== true) return
    if (!options.isFullRemoteMode() && canForwardStatusForHost(hostId, sessionId, gateway)) {
      deliverFrameToLocalClients({ type: 'emit', event: 'api-session/status', args: [sessionId, running] })
    }
  }

  const seedHostSessionStates = (hostId: string, items: readonly RemoteHostSessionStateSeed[]): void => {
    const h = hostId.trim()
    if (h === '') return
    const gateway = options.resolveHostGateway(h)
    if (gateway === undefined) return
    let progressed = true
    while (progressed) {
      progressed = false
      for (const item of items) {
        if (item.origin !== 'subagent' || item.parentSessionId === undefined) continue
        const childBare = bareSessionId(item.sessionId.trim())
        const prev = sessions.get(childBare)
        const wasKnown = prev?.hosts.has(h) === true
        const wasBound = prev?.boundHostId === h
        if (registerHostSubagent(h, item.sessionId, item.parentSessionId)) {
          const cur = sessions.get(childBare)
          if ((!wasKnown && cur?.hosts.has(h)) || (!wasBound && cur?.boundHostId === h)) {
            progressed = true
          }
        }
      }
    }
    for (const item of items) {
      if (typeof item.running !== 'boolean') continue
      recordAndEmitStatus(h, item.sessionId, item.running, 'seed', gateway)
    }
  }

  const publishBoundSessionStatus = (hostId: string, sessionId: string, running: boolean): void => {
    const h = hostId.trim()
    if (h === '') return
    const gateway = options.resolveHostGateway(h)
    if (gateway === undefined) return
    recordAndEmitStatus(h, sessionId, running, 'seed', gateway)
  }

  const getCachedSessionRunning = (hostId: string, sessionId: string): boolean | undefined => {
    const h = hostId.trim()
    const bare = bareSessionId(sessionId.trim())
    if (h === '' || bare === '') return undefined
    return cachedRunning.get(h)?.get(bare)?.running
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
          if (fType === 'emit') {
            if (options.isFullRemoteMode()) continue
            const evName = nonEmptyString(frame['event'])
            const evArgs = Array.isArray(frame['args']) ? frame['args'] : undefined
            if (evName === undefined || evArgs === undefined) continue
            if (evName === 'api-session/added') {
              const summary = isPlainObject(evArgs[0]) ? evArgs[0] : undefined
              const childId = nonEmptyString(summary?.['sessionId'])
              const parentId = nonEmptyString(summary?.['parentSessionId'])
              if (summary?.['origin'] === 'subagent' && childId !== undefined && parentId !== undefined) {
                if (registerHostSubagent(h, childId, parentId) && summary['running'] === true) {
                  recordAndEmitStatus(h, childId, true, 'live', remoteGw)
                }
              }
              continue
            }
            if (evName === 'api-session/status') {
              const sid = nonEmptyString(evArgs[0])
              if (sid !== undefined && typeof evArgs[1] === 'boolean') {
                recordAndEmitStatus(h, sid, evArgs[1], 'live', remoteGw)
              }
              continue
            }
            if (evName === 'api-session/activity') {
              const sid = nonEmptyString(evArgs[0])
              if (sid !== undefined && ownsBoundSession(h, sid, remoteGw)) {
                deliverFrameToLocalClients({ type: 'emit', event: evName, args: evArgs })
              }
              continue
            }
            if (evName === 'api-session/error' || evName === 'api-session/removed') {
              const sid = nonEmptyString(evArgs[0])
              if (sid !== undefined && ownsBoundSession(h, sid, remoteGw)) {
                if (evName === 'api-session/removed') {
                  cachedRunning.get(h)?.set(bareSessionId(sid), { rawId: sid, running: false })
                }
                deliverFrameToLocalClients({ type: 'emit', event: evName, args: evArgs })
              }
            }
            continue
          }
          if (fType === 'waterfall') {
            if (options.isFullRemoteMode()) continue
            const eventId = typeof frame['eventId'] === 'string' ? frame['eventId'] : ''
            if (eventId === '' || remoteClientId === undefined || remoteEventRoutes.has(eventId)) continue
            const delivered = ownsBoundSession(h, frame['agentId'], remoteGw)
              ? deliverFrameToLocalClients(frame)
              : 0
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
            if (remoteEventRoutes.get(eventId)?.hostId === h) {
              remoteEventRoutes.delete(eventId)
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

    // 同步桥接远端 session/control 投影增量帧（modelSelection / title / permissionPreset / subagentCatalog 等），过滤远端 baseline
    void (async () => {
      try {
        const controlStream = await remoteGw.open!('session/control', { args: {} }, ac.signal)
        for await (const frame of controlStream) {
          if (ac.signal.aborted) break
          if (options.isFullRemoteMode()) continue
          if (!isPlainObject(frame)) continue
          if (frame['type'] === 'baseline') {
            ingestControlBaseline(h, frame)
            continue
          }
          if (!Array.isArray(frame['changes'])) continue
          ingestControlProjection(h, frame['sessionId'], frame['changes'])
          if (!ownsBoundSession(h, frame['sessionId'], remoteGw)) continue
          deliverControlFrame(frame)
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
    treeSessions.delete(hostId)
    hostChildrenByParent.delete(hostId)
    liveStatusObserved.delete(hostId)
    cachedRunning.delete(hostId)
    for (const [id, ownership] of sessions) {
      ownership.hosts.delete(hostId)
      ownership.confirmedHosts.delete(hostId)
      if (ownership.hosts.size === 0 && ownership.boundHostId === undefined) sessions.delete(id)
    }
    for (const [k, v] of workspaceToHost) {
      if (v === hostId) workspaceToHost.delete(k)
    }
  }

  const boundSessionError = (hostId: string, ownership: SessionOwnership | undefined): string | undefined => {
    if (ownership?.boundHostId === undefined) return disconnectedError
    if (ownership.boundHostId !== hostId || hasOwnershipConflict(ownership)) return conflictError
    if (!ownership.hosts.has(hostId) || options.resolveHostGateway(hostId) === undefined) return disconnectedError
    return undefined
  }

  const resolveHostForPayload = (endpoint: string, payload: unknown): string | undefined => {
    if (options.isFullRemoteMode()) return undefined
    if (isGlobalLocalEndpoint(endpoint)) return undefined
    const { sessionId, parentSessionId, workspaceId } = extractRoutingIds(payload)
    if (sessionId !== undefined) {
      let ownership = sessions.get(bareSessionId(sessionId))
      if (ownership?.boundHostId === undefined && parentSessionId !== undefined) {
        const parentOwnership = sessions.get(bareSessionId(parentSessionId))
        if (parentOwnership?.boundHostId !== undefined) {
          const parentHostId = parentOwnership.boundHostId
          const parentError = boundSessionError(parentHostId, parentOwnership)
          if (parentError !== undefined) throw new Error(parentError)
          registerHostSubagent(parentHostId, sessionId, parentSessionId)
          ownership = sessions.get(bareSessionId(sessionId))
        }
      }
      if (ownership?.boundHostId === undefined) return undefined
      const hostId = ownership.boundHostId
      const bindingError = boundSessionError(hostId, ownership)
      if (bindingError !== undefined) throw new Error(bindingError)
      return hostId
    }
    if (workspaceId !== undefined) {
      const hit = workspaceToHost.get(workspaceId)
      if (hit !== undefined) return hit
    }
    return undefined
  }

  // 创建回执确认 ID 来自远端，即使此时连接已经断开也禁止回落本机。
  const retainSessionBinding = (hostId: string, sessionId: string): void => {
    const id = bareSessionId(sessionId.trim())
    if (id === '') return
    const ownership = ownershipOf(id)
    ownership.boundHostId ??= hostId
    if (ownership.boundHostId !== hostId) ownership.conflictingReceipt = true
  }

  const bindSessionReceipt = (hostId: string, sessionId: string, workspaceId?: string): string | undefined => {
    const bindingError = bindSession(hostId, sessionId, workspaceId)
    if (bindingError !== undefined) retainSessionBinding(hostId, sessionId)
    return bindingError
  }

  const bindForkResult = (hostId: string, gateway: RemoteLiveGatewayLike, result: unknown): void => {
    const sessionId = forkSessionId(result)
    if (sessionId === undefined) return
    if (options.resolveHostGateway(hostId) !== gateway) {
      retainSessionBinding(hostId, sessionId)
      return
    }
    bindSessionReceipt(hostId, sessionId)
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
                if (endpoint === 'session/fork') bindForkResult(hostId, remoteGw, res)
                return res
              }
              throw new Error('远端网关不支持该 RPC')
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
              throw new Error('远端网关不支持该流')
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
            let hostId: string | undefined
            try {
              hostId = resolveHostForPayload(endpoint, payload)
            } catch (error) {
              return { ok: false, error: { message: error instanceof Error ? error.message : String(error) } }
            }
            if (hostId !== undefined) {
              const remoteGw = options.resolveHostGateway(hostId)
              if (typeof remoteGw?.dispatch === 'function') {
                const res = await remoteGw.dispatch(endpoint, payload, signal)
                if (
                  endpoint === 'session/fork' &&
                  isPlainObject(res) &&
                  res['ok'] === true
                ) {
                  bindForkResult(hostId, remoteGw, res['value'])
                }
                return res
              }
              return { ok: false, error: { message: '远端网关不支持该 RPC' } }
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
            const hostId = resolveHostForPayload(ep, payload)
            if (hostId === undefined && !options.isFullRemoteMode() && ep === 'session/control') {
              const localStream = await Reflect.apply(origOpen, gateway, arguments)
              return multiplexLocalControlStream(localStream)
            }
            if (hostId !== undefined) {
              const remoteGw = options.resolveHostGateway(hostId)
              if (typeof remoteGw?.open === 'function') {
                const is5Arg = arguments.length >= 4 || arg4 instanceof AbortSignal || arg3 !== undefined
                const rawSignal = is5Arg ? arg4 : arg2
                const signal = rawSignal instanceof AbortSignal ? rawSignal : new AbortController().signal
                const uplink = is5Arg ? arg2 : undefined
                const opened = await remoteGw.open(ep, payload, signal, uplink)
                if (ep === 'session/follow') {
                  const { sessionId: followSid } = extractRoutingIds(payload)
                  if (followSid !== undefined) {
                    const bare = bareSessionId(followSid)
                    const replayFollowStatuses = (includeSelf: boolean): void => {
                      if (options.isFullRemoteMode()) return
                      const hostCache = cachedRunning.get(hostId)
                      if (hostCache === undefined) return
                      if (includeSelf && hostCache.get(bare)?.running === true) {
                        deliverFrameToLocalClients({
                          type: 'emit',
                          event: 'api-session/status',
                          args: [followSid, true],
                        })
                      }
                      const childrenByParent = hostChildrenByParent.get(hostId)
                      if (childrenByParent === undefined) return
                      const queue = [bare]
                      const visited = new Set<string>(queue)
                      while (queue.length > 0) {
                        const cur = queue.shift()!
                        const kids = childrenByParent.get(cur)
                        if (kids === undefined) continue
                        for (const childBare of kids) {
                          if (visited.has(childBare)) continue
                          visited.add(childBare)
                          queue.push(childBare)
                          const childCached = hostCache.get(childBare)
                          if (childCached?.running === true) {
                            deliverFrameToLocalClients({
                              type: 'emit',
                              event: 'api-session/status',
                              args: [childCached.rawId, true],
                            })
                          }
                        }
                      }
                    }
                    const cached = cachedRunning.get(hostId)?.get(bare)
                    let replayedSelfImmediately = false
                    if (cached?.running === true) {
                      replayedSelfImmediately = true
                      queueMicrotask(() => {
                        if (options.isFullRemoteMode()) return
                        if (cachedRunning.get(hostId)?.get(bare)?.running === true) {
                          deliverFrameToLocalClients({
                            type: 'emit',
                            event: 'api-session/status',
                            args: [followSid, true],
                          })
                        }
                      })
                    }
                    return (async function* () {
                      let snapshotSeen = false
                      for await (const frame of opened) {
                        if (!snapshotSeen && isPlainObject(frame) && frame['type'] === 'snapshot') {
                          snapshotSeen = true
                          const proj = isPlainObject(frame['projections']) ? frame['projections'] : undefined
                          const vals = isPlainObject(proj?.['values']) ? proj['values'] : undefined
                          if (vals !== undefined) {
                            for (const childId of extractSubagentCatalogIds(vals['subagentCatalog'])) {
                              registerHostSubagent(hostId, childId, followSid)
                            }
                          }
                          yield frame
                          // 在浏览器消费 snapshot 并把 subagentCatalog 写入 list.byId 后再补发状态，
                          // 防止早期种子状态被 UiSession.reconcileStatus 提前清除。
                          setTimeout(() => {
                            replayFollowStatuses(!replayedSelfImmediately)
                          }, 0)
                          continue
                        }
                        yield frame
                      }
                    })()
                  }
                }
                return opened
              }
              throw new Error('远端网关不支持该流')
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
    bindSessionReceipt,
    retainSessionBinding,
    sessionBindingError: (hostId, sessionId) => boundSessionError(hostId, sessions.get(bareSessionId(sessionId.trim()))),
    replaceHostSessions,
    hasHostSession: (hostId, sessionId) => sessions.get(bareSessionId(sessionId))?.hosts.has(hostId) === true,
    confirmHostSession,
    bindWorkspace,
    seedHostSessionStates,
    publishBoundSessionStatus,
    getCachedSessionRunning,
    attachHostEvents,
    unbindHost,
    resolveHostForPayload,
    install,
  }
}
