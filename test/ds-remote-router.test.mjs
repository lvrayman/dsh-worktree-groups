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
    stream: async () => {
      localCalls.push('stream:invoke')
      return (async function* () {})()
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

  // 4. 已打开的远端会话在断线后仍不得落入本机。
  const localCallsBeforeDisconnect = localCalls.length
  router.unbindHost('mbp14')
  const args = { request: { address: { sessionId: 'abc' } } }
  const afterUnbind = await gateway.dispatchRpc('session/prompt', { args })
  assert.equal(afterUnbind.ok, false)
  assert.match(afterUnbind.error.message, /断开/)
  await assert.rejects(gateway.invoke({ namespace: 'session', method: 'prompt', args }), /断开/)
  await assert.rejects(gateway.stream({ namespace: 'session', method: 'follow', args }), /断开/)
  await assert.rejects(gateway.openWireStream('session/follow', { args }), /断开/)
  assert.equal(localCalls.length - localCallsBeforeDisconnect, 0)

  router.bindSession('mbp14', 'session-abc', 'ws-remote-1')
  const reconnected = await gateway.dispatchRpc('session/prompt', { args })
  assert.equal(reconnected.value.source, 'remote-mbp14')

  dispose()
  assert.equal(remoteCalls.length, 4)
  assert.equal(localCalls.length, 3)
})

test('native routing keeps an unbound catalog collision local for RPC and streams', async () => {
  const calls = []
  const emptyStream = async function* () {}
  const gateway = {
    dispatchRpc: async () => { calls.push('local RPC'); return { ok: true } },
    openWireStream: async () => { calls.push('local stream'); return emptyStream() },
  }
  const remote = {
    dispatch: async () => { calls.push('remote RPC'); return { ok: true } },
    open: async () => { calls.push('remote stream'); return emptyStream() },
  }
  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: () => remote,
  })
  router.install(gateway)
  router.bindWorkspace('remote', 'workspace-collision')
  router.replaceHostSessions('remote', ['session-collision'])
  const payload = { args: { sessionId: 'collision', workspaceId: 'workspace-collision' } }
  assert.equal((await gateway.dispatchRpc('session/prompt', payload)).ok, true)
  await gateway.openWireStream('session/follow', payload)
  assert.deepEqual(calls, ['local RPC', 'local stream'])

  assert.equal(router.bindSession('remote', 'collision'), undefined)
  assert.equal((await gateway.dispatchRpc('session/prompt', payload)).ok, true)
  await gateway.openWireStream('session/follow', payload)
  assert.deepEqual(calls.slice(2), ['remote RPC', 'remote stream'])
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

  // 2. 显式打开会话后，远端 waterfall 可以进入本机流。
  assert.equal(router.bindSession('mbp-remote', 'session-remote-ask'), undefined)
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

  // 已显式绑定的会话继续将 userQuestions/attachWait 送至远端。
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
  assert.equal(router.bindSession('mbp-2', 'session-r2'), undefined)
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

test('waterfall forwards only explicitly bound, unambiguous sessions from the owning host', async () => {
  const received = []
  const gateway = {
    remoteEventClients: new Map([['local', { answers: true, queue: { push: (frame) => received.push(frame) } }]]),
  }
  const eventsA = createPushStream()
  const eventsB = createPushStream()
  const hosts = new Map([
    ['a', { open: async (endpoint) => endpoint === '$events' ? eventsA : createPushStream() }],
    ['b', { open: async (endpoint) => endpoint === '$events' ? eventsB : createPushStream() }],
  ])
  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: (host) => hosts.get(host),
  })
  router.install(gateway)
  router.replaceHostSessions('a', ['unopened'])
  assert.equal(router.bindSession('a', 'open'), undefined)
  assert.equal(router.bindSession('a', 'ambiguous'), undefined)
  router.replaceHostSessions('b', ['ambiguous'])
  router.attachHostEvents('a')
  router.attachHostEvents('b')
  const waterfall = (eventId, agentId) => ({ type: 'waterfall', eventId, agentId })
  eventsA.push({ type: 'ready', clientId: 'a' })
  eventsA.push(waterfall('allowed', 'session-open'))
  eventsA.push(waterfall('unopened-event', 'unopened'))
  eventsA.push(waterfall('ambiguous-event', 'ambiguous'))
  eventsA.push(waterfall('missing-agent', undefined))
  await new Promise(setImmediate)
  eventsB.push({ type: 'ready', clientId: 'b' })
  eventsB.push(waterfall('wrong-host', 'open'))
  eventsB.push({ type: 'cancel', eventId: 'allowed' })
  await new Promise(setImmediate)
  const forwarded = received.map(({ type, eventId }) => [type, eventId])
  const unopenedHost = router.resolveHostForPayload('session/read', { args: { sessionId: 'unopened' } })
  eventsA.close()
  eventsB.close()
  assert.deepEqual(forwarded, [['waterfall', 'allowed']])
  assert.equal(unopenedHost, undefined)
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

  assert.equal(router.bindSession('mbp-ctrl', 'session-r1'), undefined)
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



test('control forwards only explicitly bound, unambiguous sessions from the owning host', async () => {
  const local = createPushStream()
  const controls = new Map([['a', createPushStream()], ['b', createPushStream()]])
  const hosts = new Map([...controls].map(([host, stream]) => [host, {
    open: async (endpoint) => endpoint === 'session/control' ? stream : createPushStream(),
  }]))
  const gateway = { openWireStream: async () => local }
  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: (host) => hosts.get(host),
  })
  router.install(gateway)
  router.replaceHostSessions('a', ['unopened'])
  assert.equal(router.bindSession('a', 'open'), undefined)
  assert.equal(router.bindSession('a', 'ambiguous'), undefined)
  router.replaceHostSessions('b', ['ambiguous'])
  const merged = await gateway.openWireStream('session/control', { args: {} })
  const received = []
  const done = (async () => { for await (const frame of merged) received.push(frame) })()
  router.attachHostEvents('a')
  router.attachHostEvents('b')
  const delta = (sessionId, title) => ({ type: 'delta', sessionId, changes: [{ key: 'title', val: title }] })
  const accepted = delta('session-open', 'correct owner')
  controls.get('a').push(accepted)
  controls.get('a').push(delta('unopened', 'catalog only'))
  controls.get('a').push(delta('ambiguous', 'ambiguous owner'))
  controls.get('b').push(delta('open', 'incorrect owner'))
  controls.get('b').push(delta('ambiguous', 'ambiguous wrong host'))
  await new Promise(setImmediate)
  controls.get('a').close()
  controls.get('b').close()
  local.close()
  await done
  assert.deepEqual(received, [accepted])
})

test('native fork retains a disconnected child tombstone for reads, writes, and streams', async () => {
  for (const route of ['invoke', 'dispatch']) {
    let localCalls = 0
    const local = async () => { localCalls += 1; return { ok: true } }
    const gateway = { invoke: local, dispatchRpc: local, openWireStream: local }
    let disconnected = false
    const completeFork = () => {
      disconnected = true
      router.unbindHost('source')
      return { sessionId: 'session-child' }
    }
    const remote = {
      invoke: async () => completeFork(),
      dispatch: async () => ({ ok: true, value: completeFork() }),
    }
    const router = createSessionScopedTypertRouter({
      isFullRemoteMode: () => false,
      resolveHostGateway: () => disconnected ? undefined : remote,
    })
    router.install(gateway)
    assert.equal(router.bindSession('source', 'parent'), undefined)
    const args = { sessionId: 'parent' }
    const result = route === 'invoke'
      ? await gateway.invoke({ namespace: 'session', method: 'fork', args })
      : (await gateway.dispatchRpc('session/fork', { args })).value
    assert.deepEqual(result, { sessionId: 'session-child' })
    const child = { args: { sessionId: 'child' } }
    const write = await gateway.dispatchRpc('session/prompt', child)
    const read = await gateway.invoke({ namespace: 'session', method: 'read', ...child }).catch((error) => error)
    const stream = await gateway.openWireStream('session/follow', child).catch((error) => error)
    assert.equal(localCalls, 0, route)
    assert.equal(write.ok, false)
    assert.match(write.error.message, /断开/)
    assert.match(read.message, /断开/)
    assert.match(stream.message, /断开/)
  }
})

test('a late fork receipt cannot route a colliding child ID to another bound host', async () => {
  const calls = []
  const gateway = { dispatchRpc: async () => { calls.push('local'); return { ok: true } } }
  const hosts = new Map([
    ['a', { dispatch: async () => {
      hosts.delete('a')
      router.unbindHost('a')
      return { ok: true, value: 'child' }
    } }],
    ['b', { dispatch: async () => { calls.push('b'); return { ok: true } } }],
  ])
  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: (host) => hosts.get(host),
  })
  router.install(gateway)
  assert.equal(router.bindSession('a', 'parent'), undefined)
  assert.equal(router.bindSession('b', 'child'), undefined)
  assert.equal((await gateway.dispatchRpc('session/fork', { args: { sessionId: 'parent' } })).value, 'child')
  const routed = await gateway.dispatchRpc('session/prompt', { args: { sessionId: 'child' } })
  assert.deepEqual(calls, [])
  assert.equal(routed.ok, false)
  assert.match(routed.error.message, /冲突/)
})

test('a fork receipt received before disconnect still blocks a child ID bound to another host', async () => {
  const calls = []
  const hosts = new Map([
    ['a', { dispatch: async () => ({ ok: true, value: { sessionId: 'session-child' } }) }],
    ['b', { dispatch: async () => { calls.push('b'); return { ok: true } } }],
  ])
  const gateway = { dispatchRpc: async () => { calls.push('local'); return { ok: true } } }
  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: (hostId) => hosts.get(hostId),
  })
  router.install(gateway)
  assert.equal(router.bindSession('a', 'parent'), undefined)
  assert.equal(router.bindSession('b', 'child'), undefined)
  assert.deepEqual(await gateway.dispatchRpc('session/fork', { args: { sessionId: 'parent' } }), {
    ok: true, value: { sessionId: 'session-child' },
  })
  hosts.delete('a')
  router.unbindHost('a')

  const routed = await gateway.dispatchRpc('session/prompt', { args: { sessionId: 'child' } })
  assert.equal(routed.ok, false)
  assert.match(routed.error.message, /冲突/)
  assert.deepEqual(calls, [])
})

test('native fork binds string and object results through invoke and dispatch', async () => {
  for (const shape of ['string', 'object']) {
    for (const route of ['invoke', 'dispatch']) {
      const forked = shape === 'string' ? 'child' : { sessionId: 'child' }
      const gateway = {
        invoke: async () => 'local',
        dispatchRpc: async () => ({ ok: true, value: 'local' }),
      }
      const remote = {
        invoke: async ({ method }) => method === 'fork' ? forked : 'source-host',
        dispatch: async (endpoint) => ({ ok: true, value: endpoint === 'session/fork' ? forked : 'source-host' }),
      }
      const router = createSessionScopedTypertRouter({
        isFullRemoteMode: () => false,
        resolveHostGateway: (hostId) => hostId === 'source-host' ? remote : undefined,
      })
      router.install(gateway)
      router.bindSession('source-host', 'parent')
      const parent = { address: { sessionId: 'parent' } }
      const result = route === 'invoke'
        ? await gateway.invoke({ namespace: 'session', method: 'fork', args: { request: parent } })
        : (await gateway.dispatchRpc('session/fork', { args: { request: parent } })).value
      assert.deepEqual(result, forked)
      assert.equal(await gateway.invoke({ namespace: 'session', method: 'read', args: { sessionId: 'child' } }), 'source-host', shape + ' via ' + route)
    }
  }
})

test('ds-remote-router: 桥接远端 $events emit（api-session/status 等），且不向本机透传 api-session/added', async () => {
  const received = []
  const gateway = {
    remoteEventClients: new Map([
      ['pre-tab', { id: 'pre-tab', answers: true, signal: new AbortController().signal, queue: { push: (f) => received.push(f) } }],
    ]),
    dispatchRpc: async () => ({ ok: true, value: undefined }),
    openWireStream: async () => createPushStream(),
  }
  const remoteEvents = createPushStream()
  const remoteControl = createPushStream()
  const remoteGateway = {
    open: async (endpoint) => (endpoint === '$events' ? remoteEvents : endpoint === 'session/control' ? remoteControl : createPushStream()),
  }
  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: (hostId) => (hostId === 'mbp' ? remoteGateway : undefined),
    isLocalSessionId: (sid) => sid === 'local-collide',
  })
  const dispose = router.install(gateway)
  router.replaceHostSessions('mbp', ['session-open', 'session-unopened', 'session-local-collide'])
  assert.equal(router.bindSession('mbp', 'session-open'), undefined)
  router.attachHostEvents('mbp')

  remoteEvents.push({ type: 'ready', clientId: 'rc-1', host: {} })
  // 1. 已绑定远端会话的 status / activity / error 必须实时送达本机
  remoteEvents.push({ type: 'emit', event: 'api-session/status', args: ['session-open', true] })
  remoteEvents.push({ type: 'emit', event: 'api-session/activity', args: ['session-open', 1700000000] })
  remoteEvents.push({ type: 'emit', event: 'api-session/error', args: ['session-open', 'boom'] })
  // 2. 未打开但无本机冲突的远端会话 status 也应实时送达本机（驱动侧栏运行点）
  remoteEvents.push({ type: 'emit', event: 'api-session/status', args: ['session-unopened', true] })
  // 3. 与本机碰撞且未绑定的会话 status 不得透传
  remoteEvents.push({ type: 'emit', event: 'api-session/status', args: ['session-local-collide', true] })
  // 4. api-session/added 不得直接透传（防止污染本机侧栏），但若为子代理需嗅探归属并在 running:true 时补发 status
  remoteEvents.push({
    type: 'emit',
    event: 'api-session/added',
    args: [{ sessionId: 'session-root-other', running: true }],
  })
  remoteEvents.push({
    type: 'emit',
    event: 'api-session/added',
    args: [{ sessionId: 'session-sub-1', origin: 'subagent', parentSessionId: 'session-open', running: true }],
  })
  remoteEvents.push({ type: 'emit', event: 'api-session/status', args: ['session-sub-1', false] })

  await new Promise((r) => setTimeout(r, 25))
  remoteEvents.close()
  remoteControl.close()
  dispose()

  assert.equal(received.some((f) => f.event === 'api-session/added'), false)
  assert.deepEqual(received, [
    { type: 'emit', event: 'api-session/status', args: ['session-open', true] },
    { type: 'emit', event: 'api-session/activity', args: ['session-open', 1700000000] },
    { type: 'emit', event: 'api-session/error', args: ['session-open', 'boom'] },
    { type: 'emit', event: 'api-session/status', args: ['session-unopened', true] },
    { type: 'emit', event: 'api-session/status', args: ['session-sub-1', true] },
    { type: 'emit', event: 'api-session/status', args: ['session-sub-1', false] },
  ])
})

test('ds-remote-router: 子代理自动发现、路由 subagents/interruptByUser 与 prompt、并在 session/follow 时重放运行态', async () => {
  const receivedEvents = []
  const broadcastedControls = []
  const remoteDispatches = []
  const localDispatches = []

  const gateway = {
    remoteEventClients: new Map([
      ['tab-1', { id: 'tab-1', answers: true, signal: new AbortController().signal, queue: { push: (f) => receivedEvents.push(f) } }],
    ]),
    dispatchRpc: async (endpoint, payload) => {
      localDispatches.push({ endpoint, payload })
      return { ok: true, value: 'local' }
    },
    openWireStream: async () => createPushStream(),
  }

  const remoteEvents = createPushStream()
  const remoteControl = createPushStream()
  const remoteGateway = {
    dispatch: async (endpoint, payload) => {
      remoteDispatches.push({ endpoint, payload })
      return { ok: true, value: { accepted: true, endpoint } }
    },
    open: async (endpoint) => {
      if (endpoint === '$events') return remoteEvents
      if (endpoint === 'session/control') return remoteControl
      return (async function* () { yield { type: 'snapshot' } })()
    },
  }

  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: (hostId) => (hostId === 'mbp' ? remoteGateway : undefined),
    broadcastControlFrame: (frame) => {
      broadcastedControls.push(frame)
      return true
    },
  })
  const dispose = router.install(gateway)
  assert.equal(router.bindSession('mbp', 'session-parent'), undefined)
  router.attachHostEvents('mbp')

  // 1. session/control baseline 中的 subagentCatalog 应自动注册并绑定既有子代理（且不广播 baseline 本身）
  remoteControl.push({
    type: 'baseline',
    value: {
      projections: {
        'session-parent': { asOfSeq: 5, values: { subagentCatalog: [{ id: 'session-child-base', mode: 'continuable' }] } },
      },
    },
  })
  // 2. session/control projection 增量中的 subagentCatalog 应绑定新子代理，并通过 broadcastControlFrame 投递
  remoteControl.push({
    type: 'projection',
    sessionId: 'session-parent',
    seq: 6,
    changes: [{ key: 'subagentCatalog', val: [{ id: 'session-child-base', mode: 'continuable' }, { id: 'session-child-live', mode: 'continuable' }] }],
  })
  // 3. 子代理自身的 projection 也应放行投递
  remoteControl.push({
    type: 'projection',
    sessionId: 'session-child-live',
    seq: 1,
    changes: [{ key: 'title', val: 'Worker' }],
  })
  // 4. $events 推送子代理 running=true
  remoteEvents.push({ type: 'ready', clientId: 'rc-sub', host: {} })
  remoteEvents.push({ type: 'emit', event: 'api-session/status', args: ['session-child-live', true] })

  await new Promise((r) => setTimeout(r, 25))

  // subagents/interruptByUser 与 subagents/prompt 必须路由至远端（不落入本机）
  const stopRes = await gateway.dispatchRpc('subagents/interruptByUser', {
    args: { childSessionId: 'session-child-live' },
  })
  assert.equal(stopRes.ok, true)
  assert.equal(stopRes.value.endpoint, 'subagents/interruptByUser')

  const promptRes = await gateway.dispatchRpc('subagents/prompt', {
    args: { request: { requestId: 'r1', childSessionId: 'session-child-base', delivery: 'steer', content: [] } },
  })
  assert.equal(promptRes.ok, true)
  assert.equal(promptRes.value.endpoint, 'subagents/prompt')
  assert.equal(localDispatches.length, 0)

  // 5. 尚未在 catalog 中出现的新子代理通过 session/follow 的 address.parentSessionId 也可自动绑定到远端
  const eventsBeforeFollow = receivedEvents.length
  const followStream = await gateway.openWireStream(
    'session/follow',
    { args: { request: { address: { kind: 'subagent', parentSessionId: 'session-parent', childSessionId: 'session-child-live', mode: 'continuable' } } } },
    undefined,
    undefined,
    new AbortController().signal,
  )
  for await (const _ of followStream) { /* drain */ }
  await new Promise((r) => setTimeout(r, 15))

  // session/follow 打开已知运行中的子代理时，应重放 api-session/status(child, true) 修正 SessionManager.get 的初始 false
  const replayed = receivedEvents.slice(eventsBeforeFollow)
  assert.deepEqual(replayed, [{ type: 'emit', event: 'api-session/status', args: ['session-child-live', true] }])

  // 通过 address.parentSessionId 打开的全新子代理也可随后路由 subagents/interruptByUser
  const followNew = await gateway.openWireStream(
    'session/follow',
    { args: { request: { address: { kind: 'subagent', parentSessionId: 'session-parent', childSessionId: 'session-child-fresh', mode: 'continuable' } } } },
    undefined,
    undefined,
    new AbortController().signal,
  )
  for await (const _ of followNew) { /* drain */ }
  const stopFresh = await gateway.dispatchRpc('subagents/interruptByUser', { args: { childSessionId: 'session-child-fresh' } })
  assert.equal(stopFresh.ok, true)
  assert.equal(stopFresh.value.endpoint, 'subagents/interruptByUser')
  assert.equal(localDispatches.length, 0)

  assert.equal(broadcastedControls.length, 2)
  assert.equal(broadcastedControls[0].sessionId, 'session-parent')
  assert.equal(broadcastedControls[1].sessionId, 'session-child-live')

  remoteEvents.close()
  remoteControl.close()
  dispose()
})

test('ds-remote-router: seedHostSessionStates 绑定已有子代理并推送初始运行态，且不覆盖更新的实时事件', async () => {
  const received = []
  const gateway = {
    remoteEventClients: new Map([
      ['tab-1', { id: 'tab-1', answers: true, signal: new AbortController().signal, queue: { push: (f) => received.push(f) } }],
    ]),
    dispatchRpc: async () => ({ ok: true, value: 'local' }),
  }
  const remoteEvents = createPushStream()
  const remoteGateway = {
    dispatch: async (endpoint) => ({ ok: true, value: endpoint }),
    open: async (endpoint) => (endpoint === '$events' ? remoteEvents : createPushStream()),
  }
  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: (hostId) => (hostId === 'mbp' ? remoteGateway : undefined),
  })
  const dispose = router.install(gateway)
  router.replaceHostSessions('mbp', ['session-p'])
  assert.equal(router.bindSession('mbp', 'session-p'), undefined)
  router.attachHostEvents('mbp')

  // 实时事件先到了 p -> false
  remoteEvents.push({ type: 'ready', clientId: 'rc-seed', host: {} })
  remoteEvents.push({ type: 'emit', event: 'api-session/status', args: ['session-p', false] })
  await new Promise((r) => setTimeout(r, 20))
  const countAfterLive = received.length

  // 较晚返回的 session/list 快照里 p 还是 true（过时），child 是 true（新发现）
  router.seedHostSessionStates('mbp', [
    { sessionId: 'session-p', running: true },
    { sessionId: 'session-c', origin: 'subagent', parentSessionId: 'session-p', running: true },
  ])

  const seededFrames = received.slice(countAfterLive)
  assert.deepEqual(seededFrames, [
    { type: 'emit', event: 'api-session/status', args: ['session-c', true] },
  ])
  // session-c 已被自动绑定到 mbp
  const res = await gateway.dispatchRpc('subagents/interruptByUser', { args: { childSessionId: 'session-c' } })
  assert.equal(res.value, 'subagents/interruptByUser')

  remoteEvents.close()
  dispose()
})

test('ds-remote-router: seedHostSessionStates 不对大量空闲会话广播冗余 status 帧，仅推送 running:true 及 true->false 跳变', async () => {
  const received = []
  const gateway = {
    remoteEventClients: new Map([
      ['tab-1', { id: 'tab-1', answers: true, signal: new AbortController().signal, queue: { push: (f) => received.push(f) } }],
    ]),
  }
  const remoteGateway = { open: async () => createPushStream() }
  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: (hostId) => (hostId === 'mbp' ? remoteGateway : undefined),
  })
  const dispose = router.install(gateway)
  const ids = Array.from({ length: 200 }, (_, i) => `session-idle-${i}`)
  ids.push('session-busy-1')
  router.replaceHostSessions('mbp', ids)

  const seeds = ids.map((sessionId) => ({ sessionId, running: sessionId === 'session-busy-1' }))
  router.seedHostSessionStates('mbp', seeds)

  // 200 个空闲会话不得产生任何广播帧，仅 1 个 running:true 会话推送 1 帧
  assert.deepEqual(received, [
    { type: 'emit', event: 'api-session/status', args: ['session-busy-1', true] },
  ])
  assert.equal(router.getCachedSessionRunning('mbp', 'session-busy-1'), true)
  assert.equal(router.getCachedSessionRunning('mbp', 'session-idle-0'), false)

  // 后续 seed 若 session-busy-1 变为 false，则仅针对该 true->false 跳变推送 1 帧
  router.seedHostSessionStates('mbp', [{ sessionId: 'session-busy-1', running: false }, { sessionId: 'session-idle-0', running: false }])
  assert.deepEqual(received, [
    { type: 'emit', event: 'api-session/status', args: ['session-busy-1', true] },
    { type: 'emit', event: 'api-session/status', args: ['session-busy-1', false] },
  ])
  dispose()
})

test('ds-remote-router: session/follow 收到 snapshot 后重放运行中子代理与主会话状态（避免被 UiSession.reconcileStatus 提前清除）', async () => {
  const received = []
  const gateway = {
    remoteEventClients: new Map([
      ['tab-1', { id: 'tab-1', answers: true, signal: new AbortController().signal, queue: { push: (f) => received.push(f) } }],
    ]),
    openWireStream: async () => createPushStream(),
  }
  const remoteGateway = {
    open: async (endpoint) => {
      if (endpoint === 'session/follow') {
        return (async function* () {
          yield {
            type: 'snapshot',
            projections: {
              asOfSeq: 10,
              values: { subagentCatalog: [{ id: 'child-t05', mode: 'continuable' }] },
            },
          }
        })()
      }
      return createPushStream()
    },
  }
  const router = createSessionScopedTypertRouter({
    isFullRemoteMode: () => false,
    resolveHostGateway: (hostId) => (hostId === 'imac' ? remoteGateway : undefined),
  })
  const dispose = router.install(gateway)
  router.replaceHostSessions('imac', ['session-parent-1', 'child-t05'])
  router.seedHostSessionStates('imac', [
    { sessionId: 'session-parent-1', running: false },
    { sessionId: 'child-t05', origin: 'subagent', parentSessionId: 'session-parent-1', running: true },
  ])
  assert.equal(router.bindSession('imac', 'session-parent-1'), undefined)

  // 清空 bind/seed 阶段的早期帧，验证 session/follow 产出 snapshot 之后会再次补发子代理 running:true
  received.length = 0
  const stream = await gateway.openWireStream(
    'session/follow',
    { args: { request: { address: { kind: 'session', sessionId: 'session-parent-1' } } } },
    undefined,
    undefined,
    new AbortController().signal,
  )
  for await (const _ of stream) { /* consume snapshot */ }
  await new Promise((r) => setTimeout(r, 20))

  assert.ok(
    received.some((f) => f.type === 'emit' && f.event === 'api-session/status' && f.args[0] === 'child-t05' && f.args[1] === true),
    'snapshot 产出后必须重放运行中子代理的 api-session/status(true)',
  )
  dispose()
})
