import assert from 'node:assert/strict'
import test from 'node:test'

import { createSessionScopedTypertRouter, extractRoutingIds } from '../lib/ds-remote-router.js'

test('ds-remote-router: extractRoutingIds 提取各种 DSH Typert payload 中的 sessionId 与 workspaceId', () => {
  assert.deepEqual(
    extractRoutingIds({ args: { request: { address: { sessionId: 's-1' } } } }),
    { sessionId: 's-1', workspaceId: undefined },
  )
  assert.deepEqual(
    extractRoutingIds({ args: { sessionId: 's-2', workspaceId: 'w-2' } }),
    { sessionId: 's-2', workspaceId: 'w-2' },
  )
  assert.deepEqual(
    extractRoutingIds({ args: { workspaceFileScope: { sessionId: 's-3', workspaceId: 'w-3' } } }),
    { sessionId: 's-3', workspaceId: 'w-3' },
  )
  assert.deepEqual(
    extractRoutingIds({ args: { request: { agentId: 's-4' } } }),
    { sessionId: 's-4', workspaceId: undefined },
  )
})

test('ds-remote-router: 仅拦截已绑定的远端会话 RPC/流，本地会话与全局列表完全透传', async () => {
  const localCalls = []
  const remoteCalls = []

  const gateway = {
    invoke: async (req) => {
      localCalls.push(`invoke:${req.namespace}/${req.method}`)
      return { source: 'local' }
    },
    dispatchRpc: async (endpoint, payload) => {
      localCalls.push(`dispatch:${endpoint}`)
      return { ok: true, value: { source: 'local', endpoint, payload } }
    },
    openWireStream: async (endpoint) => {
      localCalls.push(`stream:${endpoint}`)
      return (async function* () {
        yield { source: 'local' }
      })()
    },
  }

  const remoteGateway = {
    invoke: async (req) => {
      remoteCalls.push(`invoke:${req.namespace}/${req.method}`)
      return { source: 'remote-mbp14' }
    },
    dispatch: async (endpoint) => {
      remoteCalls.push(`dispatch:${endpoint}`)
      return { ok: true, value: { source: 'remote-mbp14', endpoint } }
    },
    open: async (endpoint) => {
      remoteCalls.push(`stream:${endpoint}`)
      return (async function* () {
        yield { source: 'remote-mbp14' }
      })()
    },
  }

  let fullRemote = false
  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => fullRemote,
    resolveHostGateway: (hostId) => (hostId === 'mbp14' ? remoteGateway : undefined),
  })

  const dispose = router.install(gateway)
  router.bindSession('mbp14', 'session-abc', 'ws-remote-1')

  // 1. 远端会话（带/不带 session- 前缀）都应路由到 mbp14
  const r1 = await gateway.dispatchRpc('session/prompt', { args: { request: { address: { sessionId: 'abc' } } } })
  assert.equal(r1.value.source, 'remote-mbp14')

  const r2 = await gateway.dispatchRpc('workspaceFiles/read', {
    args: { workspaceFileScope: { sessionId: 'session-abc', workspaceId: 'ws-remote-1' } },
  })
  assert.equal(r2.value.source, 'remote-mbp14')

  const stream = await gateway.openWireStream(
    'session/follow',
    { args: { request: { address: { sessionId: 'session-abc' } } } },
    undefined,
    undefined,
    new AbortController().signal,
  )
  const frames = []
  for await (const f of stream) frames.push(f)
  assert.equal(frames[0].source, 'remote-mbp14')

  // 2. 本地会话与全局目录列表永远走本地
  const l1 = await gateway.dispatchRpc('session/prompt', { args: { request: { address: { sessionId: 'local-1' } } } })
  assert.equal(l1.value.source, 'local')

  const l2 = await gateway.dispatchRpc('session/list', { args: {} })
  assert.equal(l2.value.source, 'local')

  // 3. 当处于完整 Remote 模式时，路由器完全退让透传
  fullRemote = true
  const p1 = await gateway.dispatchRpc('session/prompt', { args: { request: { address: { sessionId: 'abc' } } } })
  assert.equal(p1.value.source, 'local')
  fullRemote = false

  // 4. unbindHost 后不再拦截
  router.unbindHost('mbp14')
  const afterUnbind = await gateway.dispatchRpc('session/prompt', {
    args: { request: { address: { sessionId: 'abc' } } },
  })
  assert.equal(afterUnbind.value.source, 'local')

  dispose()
  assert.ok(remoteCalls.length === 3)
  assert.ok(localCalls.length === 4)
})

test('ds-remote-router: wrapped openWireStream 保持 5 参 arity（.length === 5）并完整透传 peer 与 signal', async () => {
  let receivedPeer
  let receivedSignal
  const gateway = {
    openWireStream: async (endpoint, payload, uplink, peer, signal) => {
      receivedPeer = peer
      receivedSignal = signal
      return (async function* () {
        yield { endpoint, payload, uplink, peerSignal: peer.signal }
      })()
    },
  }

  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: () => undefined,
  })
  const dispose = router.install(gateway)

  // 关键回归断言：ds-harness-remote 的 usesRc1Arity(open) 检查 open.length >= 5
  assert.equal(gateway.openWireStream.length, 5)

  const peerController = new AbortController()
  const callController = new AbortController()
  const peer = { signal: peerController.signal }
  const stream = await gateway.openWireStream(
    'session/follow',
    { args: { request: { address: { sessionId: 'local-sess' } } } },
    undefined,
    peer,
    callController.signal,
  )
  const items = []
  for await (const item of stream) items.push(item)
  assert.equal(receivedPeer, peer)
  assert.equal(receivedSignal, callController.signal)
  assert.equal(items[0].peerSignal, peerController.signal)

  dispose()
})

function createPushStream() {
  const queue = []
  let waiter = null
  let closed = false
  return {
    push(frame) {
      if (closed) return
      queue.push(frame)
      if (waiter !== null) {
        const w = waiter
        waiter = null
        w()
      }
    },
    close() {
      closed = true
      if (waiter !== null) {
        const w = waiter
        waiter = null
        w()
      }
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        while (queue.length > 0) yield queue.shift()
        if (closed) return
        await new Promise((resolve) => {
          waiter = resolve
        })
      }
    },
  }
}

test('ds-remote-router: 桥接远端 $events waterfall（user-questions/request）至本机并改写 $events/result clientId', async () => {
  const localEvents = createPushStream()
  const remoteEvents = createPushStream()
  const localDispatches = []
  const remoteDispatches = []

  const gateway = {
    dispatchRpc: async (endpoint, payload) => {
      localDispatches.push({ endpoint, payload })
      return { ok: true, value: undefined }
    },
    openWireStream: async (endpoint, _payload, _uplink, _peer, _signal) => {
      if (endpoint === '$events') return localEvents
      return (async function* () {})()
    },
  }

  const remoteGateway = {
    dispatch: async (endpoint, payload) => {
      remoteDispatches.push({ endpoint, payload })
      return { ok: true, value: undefined }
    },
    open: async (endpoint) => {
      if (endpoint === '$events') return remoteEvents
      return (async function* () {})()
    },
  }

  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: (hostId) => (hostId === 'mbp-remote' ? remoteGateway : undefined),
  })
  const dispose = router.install(gateway)

  // 1. 本机浏览器打开 $events 流
  const localAbort = new AbortController()
  const mergedStream = await gateway.openWireStream('$events', { args: {} }, undefined, undefined, localAbort.signal)
  const received = []
  const readerDone = (async () => {
    for await (const frame of mergedStream) {
      received.push(frame)
    }
  })()

  localEvents.push({ type: 'ready', clientId: 'local-client-1', host: { home: '/Users/local' } })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(received.length, 1)
  assert.equal(received[0].clientId, 'local-client-1')

  // 2. 挂载远端主机的 $events 桥接；远端发送 ready、emit（应丢弃）与 waterfall（应转发）
  router.attachHostEvents('mbp-remote')
  remoteEvents.push({ type: 'ready', clientId: 'remote-client-99', host: { home: '/Users/remote' } })
  remoteEvents.push({ type: 'emit', event: 'settings/document-updated', args: [] })
  remoteEvents.push({
    type: 'waterfall',
    event: 'user-questions/request',
    eventId: 'ev-ask-1',
    agentId: 'session-remote-ask',
    request: { questions: [{ id: 'q1', question: '继续吗？', options: [{ label: '是' }] }] },
  })
  await new Promise((r) => setTimeout(r, 25))

  // 远端 ready 与 emit 不得污染本机流，只收到 1 条 waterfall
  assert.equal(received.length, 2)
  assert.equal(received[1].type, 'waterfall')
  assert.equal(received[1].event, 'user-questions/request')
  assert.equal(received[1].eventId, 'ev-ask-1')
  assert.equal(received[1].agentId, 'session-remote-ask')

  // 同时该 agentId 应已自动绑定至 mbp-remote，确保后续 userQuestions/attachWait 走远端
  assert.equal(
    router.resolveHostForPayload('userQuestions/attachWait', { args: { agentId: 'session-remote-ask', callId: 'c1' } }),
    'mbp-remote',
  )

  // 3. 浏览器回传 $events/result，应改写 clientId 为 remote-client-99 并转发到远端
  const answerOutcome = { kind: 'result', value: { answers: [{ id: 'q1', selected: ['是'] }] } }
  const res = await gateway.dispatchRpc('$events/result', {
    args: { clientId: 'local-client-1', eventId: 'ev-ask-1', outcome: answerOutcome },
  })
  assert.equal(res.ok, true)
  assert.equal(remoteDispatches.length, 1)
  assert.equal(remoteDispatches[0].endpoint, '$events/result')
  assert.deepEqual(remoteDispatches[0].payload, {
    args: { clientId: 'remote-client-99', eventId: 'ev-ask-1', outcome: answerOutcome },
  })
  assert.equal(localDispatches.length, 0)

  // 4. 本地事件自己的 $events/result 仍原样透传本地
  await gateway.dispatchRpc('$events/result', {
    args: { clientId: 'local-client-1', eventId: 'ev-local-2', outcome: { kind: 'next' } },
  })
  assert.equal(localDispatches.length, 1)
  assert.equal(localDispatches[0].payload.args.eventId, 'ev-local-2')

  router.unbindHost('mbp-remote')
  localEvents.close()
  await readerDone
  dispose()
})

test('ds-remote-router: 预存 remoteEventClients 推送、多客户端 next 聚合与 unbindHost 断连取消', async () => {
  const remoteEvents = createPushStream()
  const remoteDispatches = []
  const tab1Frames = []
  const tab2Frames = []

  // 模拟在 router.install(gateway) 之前浏览器就已打开的两个 owner $events 连接
  const preExistingClients = new Map([
    [
      'pre-client-1',
      {
        id: 'pre-client-1',
        answers: true,
        signal: new AbortController().signal,
        queue: { push: (f) => tab1Frames.push(f) },
      },
    ],
    [
      'pre-client-2',
      {
        id: 'pre-client-2',
        answers: true,
        signal: new AbortController().signal,
        queue: { push: (f) => tab2Frames.push(f) },
      },
    ],
  ])

  const gateway = {
    remoteEventClients: preExistingClients,
    dispatchRpc: async () => ({ ok: true, value: undefined }),
    openWireStream: async () => (async function* () {})(),
  }

  const remoteGateway = {
    dispatch: async (endpoint, payload) => {
      remoteDispatches.push({ endpoint, payload })
      return { ok: true, value: undefined }
    },
    open: async (endpoint) => (endpoint === '$events' ? remoteEvents : (async function* () {})()),
  }

  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: (hostId) => (hostId === 'mbp-2' ? remoteGateway : undefined),
  })
  const dispose = router.install(gateway)
  router.attachHostEvents('mbp-2')

  remoteEvents.push({ type: 'ready', clientId: 'remote-c2', host: { home: '/Users/r2' } })
  remoteEvents.push({
    type: 'waterfall',
    event: 'user-questions/request',
    eventId: 'ev-multi-1',
    agentId: 'session-r2',
    request: { questions: [] },
  })
  await new Promise((r) => setTimeout(r, 20))

  // 两个预存客户端都收到 waterfall 帧
  assert.equal(tab1Frames.length, 1)
  assert.equal(tab2Frames.length, 1)

  // tab1 没有打开该会话，回传 next —— 不得提前向远端发送 next
  await gateway.dispatchRpc('$events/result', {
    args: { clientId: 'pre-client-1', eventId: 'ev-multi-1', outcome: { kind: 'next' } },
  })
  assert.equal(remoteDispatches.length, 0)

  // tab2 作答 result —— 立即向远端转发，并通知其他客户端 cancel
  await gateway.dispatchRpc('$events/result', {
    args: { clientId: 'pre-client-2', eventId: 'ev-multi-1', outcome: { kind: 'result', value: { answers: [] } } },
  })
  assert.equal(remoteDispatches.length, 1)
  assert.equal(remoteDispatches[0].payload.args.clientId, 'remote-c2')

  // 未决问题在 unbindHost 时应向本机补发 cancel 帧，防止卡住面板
  remoteEvents.push({
    type: 'waterfall',
    event: 'approval/request',
    eventId: 'ev-dangling',
    agentId: 'session-r2',
    request: { toolName: 'bash' },
  })
  await new Promise((r) => setTimeout(r, 20))
  router.unbindHost('mbp-2')
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(tab1Frames.some((f) => f.type === 'cancel' && f.eventId === 'ev-dangling'))
  assert.ok(tab2Frames.some((f) => f.type === 'cancel' && f.eventId === 'ev-dangling'))

  dispose()
})

test('ds-remote-router: 桥接远端 session/control 投影增量帧（modelSelection 等）并过滤远端 baseline', async () => {
  const localControl = createPushStream()
  const remoteControl = createPushStream()
  const remoteEvents = createPushStream()

  const gateway = {
    dispatchRpc: async () => ({ ok: true, value: undefined }),
    openWireStream: async (endpoint) => {
      if (endpoint === 'session/control') return localControl
      return (async function* () {})()
    },
  }

  const remoteGateway = {
    dispatch: async () => ({ ok: true, value: undefined }),
    open: async (endpoint) => {
      if (endpoint === 'session/control') return remoteControl
      if (endpoint === '$events') return remoteEvents
      return (async function* () {})()
    },
  }

  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: (hostId) => (hostId === 'mbp-ctrl' ? remoteGateway : undefined),
  })
  const dispose = router.install(gateway)

  const mergedControl = await gateway.openWireStream(
    'session/control',
    { args: {} },
    undefined,
    undefined,
    new AbortController().signal,
  )
  const received = []
  const readerDone = (async () => {
    for await (const frame of mergedControl) received.push(frame)
  })()

  localControl.push({ type: 'baseline', value: { projections: { 'local-1': { asOfSeq: 1, values: {} } } } })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(received.length, 1)
  assert.equal(received[0].type, 'baseline')

  router.attachHostEvents('mbp-ctrl')
  // 远端 baseline 必须过滤，不得覆盖本地基线
  remoteControl.push({ type: 'baseline', value: { projections: { 'session-r1': { asOfSeq: 0, values: {} } } } })
  // 远端 delta（如 modelSelection 切换）必须转发到本机 session/control 流
  remoteControl.push({
    type: 'delta',
    sessionId: 'session-r1',
    seq: 1,
    changes: [
      {
        key: 'modelSelection',
        val: { lastUsed: null, next: { provider: 'magpie-responses', model: 'group/smart' } },
      },
    ],
  })
  await new Promise((r) => setTimeout(r, 25))

  assert.equal(received.length, 2)
  assert.equal(received[1].type, 'delta')
  assert.equal(received[1].sessionId, 'session-r1')
  assert.equal(received[1].changes[0].key, 'modelSelection')
  assert.equal(received[1].changes[0].val.next.model, 'group/smart')

  router.unbindHost('mbp-ctrl')
  localControl.close()
  await readerDone
  dispose()
})

