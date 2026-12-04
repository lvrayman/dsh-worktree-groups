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

