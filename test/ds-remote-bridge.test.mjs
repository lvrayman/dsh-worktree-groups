import assert from 'node:assert/strict'
import test from 'node:test'

import { createDsRemoteHostManager, generateOperationId, isDsRemotePluginAvailable } from '../lib/ds-remote-bridge.js'

function mockCtx(client) {
  return {
    get(name) {
      if (name === 'dshRemoteClient') return client
      return undefined
    },
  }
}

test('ds-remote-bridge: dshRemoteClient 缺席时优雅降级返回 REMOTE_PLUGIN_UNAVAILABLE', async () => {
  const manager = createDsRemoteHostManager(mockCtx(undefined))
  const hostsRes = await manager.listHosts()
  assert.equal(hostsRes.ok, false)
  assert.equal(hostsRes.available, false)
  assert.equal(hostsRes.code, 'REMOTE_PLUGIN_UNAVAILABLE')
  assert.deepEqual(hostsRes.hosts, [])
  assert.equal(hostsRes.globalMode, 'local')

  const connRes = await manager.connectHost('host-1')
  assert.equal(connRes.ok, false)
  assert.equal(connRes.code, 'REMOTE_PLUGIN_UNAVAILABLE')
})

test('ds-remote-bridge: 未登录错误归一化为 REMOTE_NOT_SIGNED_IN', async () => {
  const client = {
    status: () => ({ mode: 'local', connected: false }),
    devices: async () => {
      throw new Error('Sign in through the local Remote panel first')
    },
  }
  const manager = createDsRemoteHostManager(mockCtx(client))
  const res = await manager.listHosts()
  assert.equal(res.ok, false)
  assert.equal(res.available, true)
  assert.equal(res.code, 'REMOTE_NOT_SIGNED_IN')
})

test('ds-remote-bridge: listHosts + connectHost + disconnectHost 状态机与缓存', async () => {
  let discoverCalls = 0
  const client = {
    status: () => ({ mode: 'local', connected: false }),
    devices: async () => [
      { deviceId: 'host-mbp14', name: 'MBP14', platform: 'darwin', online: true },
      { deviceId: 'host-linux', name: 'LinuxBox', platform: 'linux', online: false },
    ],
    discoverToolWorkspaces: async (hostId) => {
      discoverCalls += 1
      assert.equal(hostId, 'host-mbp14')
      return {
        workspaces: [
          { backend: 'harness', workspaceId: 'ws-1', path: '/Users/dev/app', title: 'app' },
          { backend: 'codex', workspaceId: 'cx-1', path: '/Users/dev/cx', title: 'cx' },
        ],
        unavailable: [],
      }
    },
  }
  const manager = createDsRemoteHostManager(mockCtx(client))

  const listed = await manager.listHosts()
  assert.equal(listed.ok, true)
  assert.equal(listed.available, true)
  assert.equal(listed.globalMode, 'local')
  assert.equal(listed.hosts.length, 2)
  assert.equal(listed.hosts[0].hostId, 'host-mbp14')
  assert.equal(listed.hosts[0].name, 'MBP14')

  const connected = await manager.connectHost('host-mbp14')
  assert.equal(connected.ok, true)
  assert.equal(connected.state.phase, 'connected')
  assert.equal(connected.state.workspaces.length, 2)
  assert.equal(discoverCalls, 1)

  const disconnected = manager.disconnectHost('host-mbp14')
  assert.equal(disconnected.ok, true)
  assert.equal(disconnected.state.phase, 'disconnected')
})

test('ds-remote-bridge: 会话列表/读取/新建/发送/中断/预设转发并生成合法 operationId', async () => {
  const calls = []
  const client = {
    status: () => ({ mode: 'local', connected: false }),
    runSessionTool: async (op, args) => {
      calls.push({ op, args })
      if (op === 'remote_list_sessions') {
        return {
          hostId: args.hostId,
          backend: args.backend,
          workspaceId: args.workspaceId,
          sessions: [{ sessionId: 's-1', title: 'Fix bug', updatedAt: 1000, running: false }],
          nextOffset: null,
        }
      }
      if (op === 'remote_read_session') {
        return {
          hostId: args.hostId,
          backend: args.backend,
          workspaceId: args.workspaceId,
          sessionId: args.sessionId,
          status: 'idle',
          agentPreset: 'default',
          records: [{ type: 'event', event: { seq: 1, type: 'user_message', content: 'hi' } }],
          hasMore: false,
          nextCursor: null,
        }
      }
      if (op === 'remote_create_session') {
        return { status: 'accepted', sessionId: 's-new', operationId: args.operationId }
      }
      if (op === 'remote_send_message') {
        return { status: 'accepted', operationId: args.operationId }
      }
      if (op === 'remote_interrupt_session') {
        return { status: 'accepted', operationId: args.operationId }
      }
      if (op === 'remote_list_presets') {
        return { presets: [{ id: 'default', name: 'Default' }] }
      }
      if (op === 'remote_select_preset') {
        return { status: 'accepted', operationId: args.operationId }
      }
      throw new Error(`unexpected op: ${op}`)
    },
    setMode: async (mode, hostId) => {
      calls.push({ op: 'setMode', mode, hostId })
      return { mode, connected: true, target: { deviceId: hostId } }
    },
  }

  const manager = createDsRemoteHostManager(mockCtx(client))

  const opId = generateOperationId()
  assert.match(opId, /^[A-Za-z0-9_-]{16,128}$/)

  const sessions = await manager.listSessions({ hostId: 'h1', backend: 'harness', workspaceId: 'ws1' })
  assert.equal(sessions.ok, true)
  assert.equal(sessions.sessions.length, 1)

  const read = await manager.readSession({ hostId: 'h1', backend: 'harness', workspaceId: 'ws1', sessionId: 's-1' })
  assert.equal(read.ok, true)
  assert.equal(read.sessionId, 's-1')
  assert.equal(read.records.length, 1)

  const created = await manager.createSession({ hostId: 'h1', backend: 'acp', workspaceId: 'ws1', preset: 'default' })
  assert.equal(created.ok, true)
  assert.equal(created.sessionId, 's-new')

  const sent = await manager.sendMessage({ hostId: 'h1', backend: 'harness', workspaceId: 'ws1', sessionId: 's-new', message: 'hello' })
  assert.equal(sent.ok, true)

  const interrupted = await manager.interruptSession({ hostId: 'h1', backend: 'harness', workspaceId: 'ws1', sessionId: 's-new' })
  assert.equal(interrupted.ok, true)

  const presets = await manager.listPresets({ hostId: 'h1', workspaceId: 'ws1' })
  assert.equal(presets.ok, true)
  assert.equal(presets.presets.length, 1)

  const selected = await manager.selectPreset({ hostId: 'h1', workspaceId: 'ws1', sessionId: 's-new', preset: 'default' })
  assert.equal(selected.ok, true)

  const switched = await manager.switchFullRemote('h1')
  assert.equal(switched.ok, true)

  const createCall = calls.find((c) => c.op === 'remote_create_session')
  assert.match(createCall.args.operationId, /^[A-Za-z0-9_-]{16,128}$/)
})

test('ds-remote-bridge: connectHost 优先走 Tier 1 获取远端 worktree 三级树', async () => {
  const tier1Projects = [
    {
      kind: 'git',
      projectKey: '/Users/mbp/repo/.git',
      name: 'repo',
      repoPath: '/Users/mbp/repo',
      worktrees: [
        {
          path: '/Users/mbp/repo',
          branch: 'main',
          isMain: true,
          workspaceId: 'ws-main',
          sessions: [{ sessionId: 's-1', title: 'Main chat', updatedAt: 100 }],
        },
        {
          path: '/Users/mbp/repo-feat',
          branch: 'feat/x',
          isMain: false,
          workspaceId: undefined,
          sessions: [],
        },
      ],
      historySessions: [],
    },
  ]
  const client = {
    status: () => ({ mode: 'local', connected: false }),
    discoverToolWorkspaces: async () => ({
      workspaces: [
        { backend: 'harness', workspaceId: 'ws-main', path: '/Users/mbp/repo', title: 'repo' },
        { backend: 'codex', workspaceId: 'cx-1', path: '/Users/mbp/cx', title: 'cx' },
      ],
      unavailable: [],
    }),
    withToolRemote: async (_hostId, signal, fn) =>
      fn(
        {
          features: { remoteGateway: true, pluginRoute: true },
          client: {
            rpc: async (method, payload) => {
              if (method === 'plugin.route.call' && payload?.route === 'dsh-worktree-groups') {
                return {
                  status: 200,
                  json: {
                    ok: true,
                    projects: tier1Projects,
                    ungrouped: [],
                    workspaceByPath: { '/Users/mbp/repo': 'ws-main' },
                    archivedSessionIds: [],
                  },
                }
              }
              throw new Error(`unexpected rpc: ${method}`)
            },
          },
        },
        signal,
      ),
  }

  const manager = createDsRemoteHostManager(mockCtx(client))
  const res = await manager.connectHost('host-mbp14')
  assert.equal(res.ok, true)
  assert.equal(res.state.treeMode, 'tier1')
  assert.equal(res.state.projects.length, 1)
  assert.equal(res.state.projects[0].worktrees.length, 2)
  assert.equal(res.state.workspaceByPath['/Users/mbp/repo'], 'ws-main')
  assert.equal(res.state.workspaces.length, 2)
})

test('ds-remote-bridge: Tier 1 不可用时回退 Tier 2 网关建树，并支持 openWorkspace 懒注册远端 worktree', async () => {
  let gatewayInvoked = false
  const client = {
    status: () => ({ mode: 'local', connected: false }),
    discoverToolWorkspaces: async () => ({
      workspaces: [{ backend: 'harness', workspaceId: 'ws-main', path: '/Users/mbp/repo', title: 'repo' }],
      unavailable: [],
    }),
    withToolRemote: async (_hostId, signal, fn) =>
      fn(
        {
          features: { remoteGateway: true, pluginRoute: true },
          client: {
            rpc: async (method, payload) => {
              if (method === 'plugin.route.call') {
                return { status: 404, json: { ok: false, error: 'not found' } }
              }
              if (method === 'harness.remote.call' && payload?.endpoint === 'workspace/create') {
                return { ok: true, value: { workspace: { workspaceId: 'ws-new-wt' } } }
              }
              if (method === 'harness.remote.call') {
                gatewayInvoked = true
                return { ok: true, value: { sessions: [] } }
              }
              throw new Error(`unexpected rpc: ${method}`)
            },
          },
        },
        signal,
      ),
  }

  const manager = createDsRemoteHostManager(mockCtx(client), {
    buildGatewayTree: async (gateway, targetKey, workspaces) => {
      assert.equal(targetKey, 'ds-remote:host-mbp14')
      assert.equal(workspaces.length, 1)
      await gateway.invoke({ namespace: 'session', method: 'list', args: {} })
      return {
        projects: [
          {
            kind: 'git',
            projectKey: '/Users/mbp/repo/.git',
            name: 'repo',
            repoPath: '/Users/mbp/repo',
            worktrees: [
              { path: '/Users/mbp/repo', branch: 'main', isMain: true, workspaceId: 'ws-main', sessions: [] },
            ],
            historySessions: [],
          },
        ],
        ungrouped: [],
        workspaceByPath: { '/Users/mbp/repo': 'ws-main' },
        archivedSessionIds: [],
      }
    },
  })

  const res = await manager.connectHost('host-mbp14')
  assert.equal(res.ok, true)
  assert.equal(gatewayInvoked, true)
  assert.equal(res.state.treeMode, 'tier2')
  assert.equal(res.state.projects.length, 1)

  const opened = await manager.openWorkspace({ hostId: 'host-mbp14', path: '/Users/mbp/repo-feat' })
  assert.equal(opened.ok, true)
  assert.equal(opened.workspaceId, 'ws-new-wt')
})

test('overlapping connects to the same host share the pending connection', async () => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const signals = []
  const manager = createDsRemoteHostManager(mockCtx({
    connection: { async connect(hostId, signal) {
      assert.equal(hostId, 'host-a')
      signals.push(signal)
      started.resolve()
      await release.promise
      signal.throwIfAborted()
      return { client: { async rpc() {
        return { status: 200, json: { ok: true, projects: [], workspaceByPath: { '/repo': 'ws' } } }
      } } }
    } },
  }))

  const first = manager.connectHost('host-a')
  await started.promise
  const second = manager.connectHost(' host-a ')
  release.resolve()
  const results = await Promise.all([first, second])
  assert.deepEqual(results.map(({ ok }) => ok), [true, true])
  assert.deepEqual(results[0], results[1])
  assert.equal(results[0].state.phase, 'connected')
  assert.equal(signals.length, 1)
  assert.equal(signals[0].aborted, false)
})

test('ds-remote-bridge: 单一持久化后台连接复用不重复握手，显式绑定后走原生 typertGateway 路由', async () => {
  let connectCalls = 0
  let closedCalls = 0
  const remoteDispatches = []
  const localDispatches = []

  const hostTypertGateway = {
    openWireStream: async () => (async function* () {})(),
    dispatchRpc: async (endpoint) => {
      localDispatches.push(endpoint)
      return { ok: true, value: { source: 'local' } }
    },
  }

  const client = {
    identity: { deviceId: 'local-client' },
    status: () => ({ mode: 'local', connected: false }),
    connection: {
      connect: async () => {
        connectCalls += 1
        return {
          features: { remoteGateway: true, pluginRoute: true },
          client: {
            rpc: async (method, payload) => {
              if (method === 'plugin.route.call' && payload?.route === 'dsh-worktree-groups') {
                return {
                  status: 200,
                  json: {
                    ok: true,
                    projects: [
                      {
                        key: '/mbp/repo/.git',
                        isGit: true,
                        title: 'repo',
                        mainPath: '/mbp/repo',
                        worktrees: [
                          {
                            path: '/mbp/repo',
                            branch: 'develop',
                            isMain: true,
                            exists: true,
                            workspaceId: 'ws-mbp-1',
                            title: 'develop',
                            sessions: [
                              {
                                sessionId: 'sess-remote-1',
                                title: 'Remote chat',
                                updatedAt: 100,
                                lastActivityAt: 100,
                                running: false,
                                blank: false,
                              },
                            ],
                          },
                        ],
                        history: [],
                        flatSessions: [],
                      },
                    ],
                    ungrouped: [],
                    workspaceByPath: { '/mbp/repo': 'ws-mbp-1' },
                    archivedSessionIds: [],
                  },
                }
              }
              throw new Error(`unexpected rpc: ${method}`)
            },
            close: async () => {
              closedCalls += 1
            },
            onClose: () => () => undefined,
          },
        }
      },
    },
    remoteTypertGateway: () => ({
      dispatch: async (endpoint) => {
        remoteDispatches.push(endpoint)
        return { ok: true, value: { source: 'remote-mbp14' } }
      },
      open: async () => (async function* () {})(),
      invoke: async () => ({ source: 'remote-mbp14' }),
    }),
  }

  const ctx = {
    get(name) {
      if (name === 'dshRemoteClient') return client
      if (name === 'typertGateway') return hostTypertGateway
      return undefined
    },
  }

  const manager = createDsRemoteHostManager(ctx)
  const r1 = await manager.connectHost('host-mbp14')
  const r2 = await manager.connectHost('host-mbp14')
  assert.equal(r1.ok, true)
  assert.equal(r2.ok, true)
  assert.equal(connectCalls, 1, '二次刷新必须复用同一持久化连接，不得触发重复连接')

  const prompt = () => hostTypertGateway.dispatchRpc('session/prompt', {
    args: { request: { address: { sessionId: 'sess-remote-1' } } },
  })
  assert.equal((await prompt()).value.source, 'local')
  assert.deepEqual(remoteDispatches, [])
  const bound = await manager.bindSession({ hostId: 'host-mbp14', sessionId: 'sess-remote-1' })
  assert.equal(bound.nativeRouting, true)
  const routed = await prompt()
  assert.equal(routed.value.source, 'remote-mbp14')
  assert.equal(remoteDispatches.length, 1)

  manager.disconnectHost('host-mbp14')
  assert.equal(closedCalls, 1)

  const afterDisconnect = await prompt()
  assert.equal(afterDisconnect.ok, false)
  assert.match(afterDisconnect.error.message, /断开/)
  assert.deepEqual(localDispatches, ['session/prompt'])
})

test('ds-remote-bridge: ctx.get("typertGateway") 返回 undefined 时可经 dshRemoteClient.gatewaySwitch.runtime 兜底挂载路由器', async () => {
  const hostTypertGateway = {
    openWireStream: async () => (async function* () {})(),
    dispatchRpc: async () => ({ ok: true, value: { source: 'local' } }),
  }
  const client = {
    identity: { deviceId: 'local-client' },
    status: () => ({ mode: 'local', connected: false }),
    gatewaySwitch: { runtime: hostTypertGateway },
    connection: {
      connect: async () => ({
        features: { remoteGateway: true, pluginRoute: false },
        client: {
          rpc: async () => ({ ok: true, value: {} }),
          close: async () => undefined,
          onClose: () => () => undefined,
        },
      }),
    },
    remoteTypertGateway: () => ({
      dispatch: async (endpoint) => ({ ok: true, value: endpoint === 'session/list'
        ? { items: [{ id: 'sess-fallback-1' }] }
        : { source: 'remote-via-switch-runtime' } }),
      open: async () => (async function* () {})(),
      invoke: async () => ({ source: 'remote-via-switch-runtime' }),
    }),
  }
  // 模拟 Cordis 子 fiber 严格模式下 ctx.get('typertGateway') 返回 undefined
  const ctx = {
    get(name) {
      if (name === 'dshRemoteClient') return client
      return undefined
    },
  }
  const manager = createDsRemoteHostManager(ctx)
  await manager.connectHost('host-mbp14')
  const bound = await manager.bindSession({ hostId: 'host-mbp14', sessionId: 'sess-fallback-1' })
  assert.equal(bound.ok, true)
  assert.equal(bound.routerReady, true)
  assert.equal(bound.hasLiveGateway, true)
  assert.equal(bound.nativeRouting, true)

  const res = await hostTypertGateway.dispatchRpc('session/prompt', {
    args: { request: { address: { sessionId: 'sess-fallback-1' } } },
  })
  assert.equal(res.value.source, 'remote-via-switch-runtime')
})

test('ds-remote-bridge: 已连接主机刷新时保持 connected 态，且刷新失败不破坏存活的持久化连接', async () => {
  let rpcCount = 0
  let releaseSecondRpc
  const secondRpcStarted = new Promise((resolve) => {
    releaseSecondRpc = resolve
  })
  let failSecondRpc = false
  const hostTypertGateway = {
    openWireStream: async () => (async function* () {})(),
    dispatchRpc: async () => ({ ok: true, value: { source: 'local' } }),
  }
  const client = {
    identity: { deviceId: 'local-client' },
    status: () => ({ mode: 'local', connected: false }),
    connection: {
      connect: async () => ({
        features: { remoteGateway: true, pluginRoute: true },
        client: {
          rpc: async (method) => {
            if (method === 'plugin.route.call') {
              rpcCount += 1
              if (rpcCount === 2) {
                releaseSecondRpc()
                await new Promise((r) => setTimeout(r, 20))
                if (failSecondRpc) throw new Error('transient refresh error')
              }
              return {
                status: 200,
                json: { ok: true, projects: [], ungrouped: [], workspaceByPath: { '/mbp/repo': 'ws-1' }, archivedSessionIds: [] },
              }
            }
            throw new Error('unexpected rpc')
          },
          close: async () => undefined,
          onClose: () => () => undefined,
        },
      }),
    },
    remoteTypertGateway: () => ({
      dispatch: async (endpoint) => {
        if (endpoint === 'session/create') {
          return { ok: true, value: { session: { sessionId: 'session-created-1' } } }
        }
        return { ok: true, value: { source: 'remote' } }
      },
      open: async () => (async function* () {})(),
      invoke: async () => ({}),
    }),
  }

  const ctx = {
    get(name) {
      if (name === 'dshRemoteClient') return client
      if (name === 'typertGateway') return hostTypertGateway
      return undefined
    },
  }

  const manager = createDsRemoteHostManager(ctx)
  const first = await manager.connectHost('host-1')
  assert.equal(first.ok, true)
  assert.equal(first.state.phase, 'connected')

  // 刷新进行中时，主机状态应保持 connected 而非降级为 connecting
  const refreshPromise = manager.connectHost('host-1')
  await secondRpcStarted
  const duringRefresh = await manager.listHosts()
  assert.equal(duringRefresh.states['host-1'].phase, 'connected')
  const second = await refreshPromise
  assert.equal(second.ok, true)
  assert.equal(second.state.phase, 'connected')

  // 新建会话后直接绑定并路由到远端
  const created = await manager.createSession({ hostId: 'host-1', backend: 'harness', workspaceId: 'ws-1' })
  assert.equal(created.ok, true)
  assert.equal(created.sessionId, 'session-created-1')
  assert.equal(created.nativeRouting, true)
  const routed = await hostTypertGateway.dispatchRpc('session/page', {
    args: { request: { sessionId: 'session-created-1' } },
  })
  assert.equal(routed.value.source, 'remote')
})

test('ds-remote-bridge: 已连接主机 listPresets 优先走持久化 liveGateway 的 agentPresets/list', async () => {
  const dispatched = []
  const client = {
    identity: { deviceId: 'local-client' },
    status: () => ({ mode: 'local', connected: false }),
    connection: {
      connect: async () => ({
        features: { remoteGateway: true, pluginRoute: true },
        client: {
          rpc: async () => ({
            status: 200,
            json: { ok: true, projects: [], ungrouped: [], workspaceByPath: {}, archivedSessionIds: [] },
          }),
          close: async () => undefined,
          onClose: () => () => undefined,
        },
      }),
    },
    remoteTypertGateway: () => ({
      dispatch: async (endpoint, payload) => {
        dispatched.push({ endpoint, payload })
        if (endpoint === 'agentPresets/list') {
          return {
            ok: true,
            value: { presets: [{ id: 'default', name: 'Default', isDefault: true }, { id: 'ai-dispatcher', name: 'Dispatcher' }] },
          }
        }
        return { ok: true, value: {} }
      },
      open: async () => (async function* () {})(),
      invoke: async () => ({}),
    }),
  }

  const manager = createDsRemoteHostManager({ get: (name) => (name === 'dshRemoteClient' ? client : undefined) })
  await manager.connectHost('host-presets')
  const res = await manager.listPresets({ hostId: 'host-presets' })
  assert.equal(res.ok, true)
  assert.equal(Array.isArray(res.presets), true)
  assert.equal(res.presets.length, 2)
  assert.equal(res.presets[1].id, 'ai-dispatcher')
  assert.equal(dispatched.some((d) => d.endpoint === 'agentPresets/list'), true)
})




test('Tier 1 preserves the RemoteClient receiver and returns the whole host tree', async () => {
  class RemoteClient {
    tree = {
      ok: true,
      projects: [{ key: 'ws:one', flatSessions: [] }],
      ungrouped: [],
      workspaceByPath: { '/one': 'one' },
      archivedSessionIds: ['hidden'],
      archivedProjects: [{ projectKey: 'archived', path: '/archived' }],
      pinnedSessionIds: ['pinned'],
    }
    async rpc(method) {
      assert.equal(method, 'plugin.route.call')
      return { status: 200, json: this.tree }
    }
  }
  const manager = createDsRemoteHostManager(mockCtx({
    connection: { connect: async () => ({ client: new RemoteClient() }) },
  }), { buildGatewayTree: async () => ({ projects: [], ungrouped: [], workspaceByPath: {}, archivedSessionIds: [] }) })
  const { state } = await manager.connectHost('remote')
  assert.equal(state.treeMode, 'tier1')
  assert.deepEqual(state.projects, [{ key: 'ws:one', flatSessions: [] }])
  assert.deepEqual(state.archivedProjects, [{ projectKey: 'archived', path: '/archived' }])
  assert.deepEqual(state.pinnedSessionIds, ['pinned'])
})


test('sidebar shares the host connection when another remote consumer opens the same peer', async () => {
  let leases = 0, closes = 0, onReplaced
  const shared = { client: {
    rpc: async () => ({ status: 200, json: { ok: true, projects: [], workspaceByPath: { '/work': 'ws' } } }),
    close: async () => { closes++ },
  } }
  const manager = createDsRemoteHostManager(mockCtx({
    connection: { connect: async () => ({ client: {
      onClose(fn) { onReplaced = fn; return () => {} },
      async rpc() { onReplaced(); throw new Error('CONNECTION_REPLACED') },
    } }) },
    async acquirePeerRemote(host, signal, options) {
      assert.equal(host, 'peer')
      assert.deepEqual(options, { foreground: false, leaseKind: 'tool' })
      leases++
      return shared
    },
    releaseToolLease(remote) { assert.equal(remote, shared); leases-- },
  }))
  const result = await manager.connectHost('peer')
  assert.equal(result.ok, true, result.message)
  assert.equal(result.state.workspaceByPath['/work'], 'ws')
  await manager.connectHost('peer')
  assert.equal(leases, 1)
  manager.disconnectHost('peer')
  assert.equal(leases, 0)
  assert.equal(closes, 0)
})

test('initial tree retries a dropped link once and releases both leases', async () => {
  let attempts = 0, releases = 0
  const manager = createDsRemoteHostManager(mockCtx({
    async acquirePeerRemote() {
      const first = ++attempts === 1
      let drop
      return { client: {
        onClose(fn) { drop = fn; return () => {} },
        async rpc() {
          if (first) drop()
          return { status: 200, json: { ok: true, projects: [], workspaceByPath: { '/work': 'ws' } } }
        },
      } }
    },
    releaseToolLease() { releases++ },
  }))
  const result = await manager.connectHost('peer')
  assert.equal(result.ok, true, result.message)
  assert.equal(result.state.workspaceByPath['/work'], 'ws')
  assert.equal(attempts, 2)
  assert.equal(releases, 1)
  manager.disconnectHost('peer')
  assert.equal(releases, 2)
})

test('repeated close stops after one retry and reports a dropped remote link', async () => {
  let attempts = 0
  const manager = createDsRemoteHostManager(mockCtx({
    async acquirePeerRemote() {
      if (++attempts > 2) throw new Error('unexpected third attempt')
      let drop
      return { client: {
        onClose(fn) { drop = fn; return () => {} },
        async rpc() { drop() },
      } }
    },
    releaseToolLease() {},
  }))
  const result = await manager.connectHost('peer')
  assert.equal(result.ok, false)
  assert.equal(attempts, 2)
  assert.match(result.message, /远端连接已断开/)
})

test('pending lease arriving after explicit disconnect is returned without retry', async () => {
  let resolveLease, attempts = 0, releases = 0
  const manager = createDsRemoteHostManager(mockCtx({
    acquirePeerRemote() {
      attempts++
      return new Promise(resolve => { resolveLease = resolve })
    },
    releaseToolLease() { releases++ },
  }))
  const pending = manager.connectHost('peer')
  manager.disconnectHost('peer')
  resolveLease({ client: {} })
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.state.phase, 'disconnected')
  assert.equal(attempts, 1)
  assert.equal(releases, 1)
})

test('initial tree uses the native gateway after plugin tree closes the channel, including refresh', async () => {
  let probes = 0, dials = 0
  const manager = createDsRemoteHostManager(mockCtx({
    async acquirePeerRemote() {
      dials++
      let drop
      return { client: {
        onClose(fn) { drop = fn; return () => {} },
        async rpc(method) { if (method === 'plugin.route.call') { probes++; drop() } },
      } }
    },
    releaseToolLease() {},
  }), {
    buildGatewayTree: async () => ({ projects: [], ungrouped: [], workspaceByPath: { '/work': 'ws' }, archivedSessionIds: [] }),
  })
  for (let i = 0; i < 2; i++) {
    const result = await manager.connectHost('peer')
    assert.equal(result.ok, true, result.message)
    assert.equal(result.state.treeMode, 'tier2')
    assert.equal(result.state.workspaceByPath['/work'], 'ws')
  }
  assert.equal(probes, 1)
  assert.equal(dials, 2)
})

test('failed tree refresh retains the last snapshot of a live connection', async () => {
  let fail = false
  const manager = createDsRemoteHostManager(mockCtx({
    connection: { connect: async () => ({ client: {
      async rpc() {
        if (fail) throw new Error('transient tree failure')
        return { status: 200, json: { ok: true, projects: [], workspaceByPath: { '/repo': 'ws' }, pinnedSessionIds: ['pinned'] } }
      },
    } }) },
  }))
  assert.equal((await manager.connectHost('remote')).ok, true)
  fail = true
  const result = await manager.connectHost('remote')
  assert.equal(result.ok, false)
  assert.equal(result.state.connected, true)
  assert.equal(result.state.tier, 1)
  assert.deepEqual(result.state.pinnedSessionIds, ['pinned'])
  assert.deepEqual(result.state.workspaceByPath, { '/repo': 'ws' })
})

test('bridge lists hosts registered by ds-harness-remote 0.6.11', async () => {
  const client = { devices: async () => [{ deviceId: 'remote', name: 'Remote', online: true }] }
  const ctx = { get: name => name === 'dsHarnessRemoteClient' ? client : undefined }
  const result = await createDsRemoteHostManager(ctx).listHosts()
  assert.equal(result.ok, true, result.code)
  assert.equal(result.hosts[0].hostId, 'remote')
})

test('bridge resolves client from ctx.root when entry context has no registration', async () => {
  const client = { status: () => ({ mode: 'local' }), devices: async () => [{ deviceId: 'root-host', name: 'Root Host', online: true }] }
  const ctx = { get: name => name === 'dshRemote' ? {} : undefined, root: { get: name => name === 'dshRemoteClient' ? client : undefined } }
  const result = await createDsRemoteHostManager(ctx).listHosts()
  assert.equal(result.ok, true)
  assert.equal(result.hosts[0].hostId, 'root-host')
})

test('bridge keeps the section available while dsHarnessRemote waits for its client', async () => {
  const ctx = { get: name => name === 'dsHarnessRemote' ? {} : undefined }
  const result = await createDsRemoteHostManager(ctx).listHosts()
  assert.equal(result.code, 'REMOTE_CLIENT_UNAVAILABLE')
})

test('bridge distinguishes missing client and missing capability', async () => {
  const installedOnly = { get: name => name === 'dshRemote' ? {} : undefined }
  const clientMissing = await createDsRemoteHostManager(installedOnly).listHosts()
  assert.equal(clientMissing.code, 'REMOTE_CLIENT_UNAVAILABLE')
  const noDevices = { get: name => name === 'dshRemoteClient' ? {} : undefined }
  const capabilityMissing = await createDsRemoteHostManager(noDevices).listHosts()
  assert.equal(capabilityMissing.code, 'REMOTE_CAPABILITY_UNAVAILABLE')
  const missingSetMode = await createDsRemoteHostManager({ get: name => name === 'dshRemoteClient' ? {} : undefined }).switchFullRemote('host')
  assert.equal(missingSetMode.code, 'REMOTE_CAPABILITY_UNAVAILABLE')
})

test('bridge reports a missing plugin only when both host services are absent', async () => {
  const result = await createDsRemoteHostManager({ get: () => undefined }).listHosts()
  assert.equal(result.code, 'REMOTE_PLUGIN_UNAVAILABLE')
})

test('bridge safely handles non-object contexts and a throwing or self-referential root', async () => {
  for (const ctx of [null, undefined, 7, 'context']) {
    const result = await createDsRemoteHostManager(ctx).listHosts()
    assert.equal(result.code, 'REMOTE_PLUGIN_UNAVAILABLE')
  }
  const throwingRoot = { get: () => undefined }
  Object.defineProperty(throwingRoot, 'root', { get() { throw new Error('root getter failed') } })
  assert.equal((await createDsRemoteHostManager(throwingRoot).listHosts()).code, 'REMOTE_PLUGIN_UNAVAILABLE')
  const selfRoot = { get: () => undefined }
  selfRoot.root = selfRoot
  assert.equal((await createDsRemoteHostManager(selfRoot).listHosts()).code, 'REMOTE_PLUGIN_UNAVAILABLE')
})

test('ds-remote-bridge: bindSession 返回远端 session/state 的权威 running 并通过 session/list 种子化子代理状态', async () => {
  const pushedFrames = []
  const broadcastedControls = []
  const localGateway = {
    remoteEventClients: new Map([
      ['tab-1', { id: 'tab-1', answers: true, signal: new AbortController().signal, queue: { push: (f) => pushedFrames.push(f) } }],
    ]),
    dispatchRpc: async () => ({ ok: true, value: 'local' }),
    openWireStream: async () => (async function* () {})(),
  }

  let controlPush
  const remoteControlStream = {
    [Symbol.asyncIterator]() {
      const q = []
      let wake
      controlPush = (v) => { q.push(v); wake?.(); wake = undefined }
      return {
        async next() {
          while (q.length === 0) await new Promise((r) => { wake = r })
          return { value: q.shift(), done: false }
        },
      }
    },
  }

  const liveGateway = {
    dispatch: async (endpoint, payload) => {
      if (endpoint === 'session/state') {
        return { ok: true, value: { cursor: 10, active: true, running: true, queue: [], pendingInput: [] } }
      }
      if (endpoint === 'session/list') {
        return {
          ok: true,
          value: {
            items: [
              { sessionId: 'sess-p1', running: true, blank: false },
              { sessionId: 'sess-sub-1', origin: 'subagent', parentSessionId: 'sess-p1', running: true, blank: false },
            ],
          },
        }
      }
      return { ok: true, value: { endpoint, payload } }
    },
    open: async (endpoint) => (endpoint === 'session/control' ? remoteControlStream : (async function* () {})()),
  }

  const remoteClient = {
    status: () => ({ mode: 'local' }),
    devices: async () => [{ deviceId: 'host-mac', name: 'Mac', online: true }],
    connection: {
      connect: async () => ({
        features: { remoteGateway: true, pluginRoute: true },
        client: {
          rpc: async () => ({
            status: 200,
            json: {
              ok: true,
              projects: [{
                key: 'p1', title: 'Repo', isGit: false, worktrees: [], history: [],
                flatSessions: [{ sessionId: 'sess-p1', title: 'Task', running: false, blank: false, updatedAt: 100 }],
              }],
              ungrouped: [],
              workspaceByPath: { '/repo': 'ws-1' },
              archivedSessionIds: [],
            },
          }),
          onClose: () => () => undefined,
        },
      }),
    },
    remoteTypertGateway: () => liveGateway,
  }

  const ctx = {
    get: (name) => {
      if (name === 'dshRemoteClient') return remoteClient
      if (name === 'typertGateway') return localGateway
      if (name === 'sessionController') {
        return { controlState: { streams: new Set([{}]), broadcast: (f) => broadcastedControls.push(f) } }
      }
      if (name === 'sessions') return { get: (id) => (id === 'local-only' ? {} : undefined) }
      return undefined
    },
  }

  const manager = createDsRemoteHostManager(ctx)
  assert.equal((await manager.connectHost('host-mac')).ok, true)
  const bound = await manager.bindSession({ hostId: 'host-mac', sessionId: 'sess-p1' })
  assert.equal(bound.ok, true)
  assert.equal(bound.nativeRouting, true)

  await new Promise((r) => setTimeout(r, 25))
  assert.ok(pushedFrames.some((f) => f.type === 'emit' && f.event === 'api-session/status' && f.args[0] === 'sess-p1' && f.args[1] === true))
  assert.ok(pushedFrames.some((f) => f.type === 'emit' && f.event === 'api-session/status' && f.args[0] === 'sess-sub-1' && f.args[1] === true))
  const boundCached = await manager.bindSession({ hostId: 'host-mac', sessionId: 'sess-p1' })
  assert.equal(boundCached.running, true)

  // 子代理停止指令应路由至远端网关
  const stopSub = await localGateway.dispatchRpc('subagents/interruptByUser', { args: { childSessionId: 'sess-sub-1' } })
  assert.equal(stopSub.ok, true)
  assert.equal(stopSub.value.endpoint, 'subagents/interruptByUser')

  // 预打开的 session/control 应经由 sessionController.controlState.broadcast 收到远端增量
  controlPush?.({ type: 'projection', sessionId: 'sess-p1', seq: 2, changes: [{ key: 'title', val: 'Renamed' }] })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(broadcastedControls.length, 1)
  assert.equal(broadcastedControls[0].sessionId, 'sess-p1')

  await manager.disconnectHost('host-mac')
})

test('ds-remote-bridge: bindSession 不阻塞等待远端 session/state，且同一连接只做一次 session/list 种子化', async () => {
  const pushedFrames = []
  let listCalls = 0
  let releaseState
  const statePending = new Promise((resolve) => { releaseState = resolve })
  const localGateway = {
    remoteEventClients: new Map([
      ['tab-1', { id: 'tab-1', answers: true, signal: new AbortController().signal, queue: { push: (f) => pushedFrames.push(f) } }],
    ]),
    dispatchRpc: async () => ({ ok: true, value: 'local' }),
    openWireStream: async () => (async function* () {})(),
  }
  const liveGateway = {
    dispatch: async (endpoint) => {
      if (endpoint === 'session/state') {
        await statePending
        return { ok: true, value: { cursor: 1, active: true, running: true, queue: [], pendingInput: [] } }
      }
      if (endpoint === 'session/list') {
        listCalls += 1
        return {
          ok: true,
          value: {
            items: [
              ...Array.from({ length: 100 }, (_, i) => ({ sessionId: `sess-idle-${i}`, running: false, blank: false })),
              { sessionId: 'sess-p1', running: true, blank: false },
              { sessionId: 'sess-p2', running: false, blank: false },
            ],
          },
        }
      }
      return { ok: true, value: { endpoint } }
    },
    open: async () => (async function* () {})(),
  }
  const remoteClient = {
    status: () => ({ mode: 'local' }),
    devices: async () => [{ deviceId: 'host-fast', name: 'Fast', online: true }],
    connection: {
      connect: async () => ({
        features: { remoteGateway: true, pluginRoute: true },
        client: {
          rpc: async () => ({
            status: 200,
            json: {
              ok: true,
              projects: [{
                key: 'p1', title: 'Repo', isGit: false, worktrees: [], history: [],
                flatSessions: [
                  { sessionId: 'sess-p1', title: 'Task 1', running: false, blank: false, updatedAt: 100 },
                  { sessionId: 'sess-p2', title: 'Task 2', running: false, blank: false, updatedAt: 90 },
                ],
              }],
              ungrouped: [],
              workspaceByPath: { '/repo': 'ws-1' },
              archivedSessionIds: [],
            },
          }),
          onClose: () => () => undefined,
        },
      }),
    },
    remoteTypertGateway: () => liveGateway,
  }
  const manager = createDsRemoteHostManager({
    get: (name) => (name === 'dshRemoteClient' ? remoteClient : name === 'typertGateway' ? localGateway : undefined),
  })
  assert.equal((await manager.connectHost('host-fast')).ok, true)

  // session/state 仍挂起时，bindSession 必须立即返回（不阻塞切换会话！）
  const bound1 = await Promise.race([
    manager.bindSession({ hostId: 'host-fast', sessionId: 'sess-p1' }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('bindSession blocked on session/state')), 80)),
  ])
  assert.equal(bound1.ok, true)
  assert.equal(bound1.nativeRouting, true)

  // 再次切换其他远端会话不得重复拉取 session/list
  const bound2 = await manager.bindSession({ hostId: 'host-fast', sessionId: 'sess-p2' })
  assert.equal(bound2.ok, true)

  releaseState()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(listCalls, 1, '同一持久连接只应执行一次 session/list 种子化')
  // 空闲会话不得产生事件风暴
  const idleEmits = pushedFrames.filter((f) => f.event === 'api-session/status' && String(f.args?.[0]).startsWith('sess-idle-'))
  assert.equal(idleEmits.length, 0)
  // 正在运行的会话必须收到 running:true 通知
  assert.ok(pushedFrames.some((f) => f.event === 'api-session/status' && f.args[0] === 'sess-p1' && f.args[1] === true))
  // 再次绑定已缓存的运行中会话可直接同步带出 running:true
  const bound1Again = await manager.bindSession({ hostId: 'host-fast', sessionId: 'sess-p1' })
  assert.equal(bound1Again.running, true)

  await manager.disconnectHost('host-fast')
})

test('ds-remote-bridge: connectHost 后立即从树快照种子化运行态，进行中会话首次 bindSession 即可同步返回 running:true', async () => {
  const localGateway = {
    remoteEventClients: new Map(),
    dispatchRpc: async () => ({ ok: true, value: 'local' }),
    openWireStream: async () => (async function* () {})(),
  }
  const liveGateway = {
    dispatch: async () => ({ ok: true, value: {} }),
    open: async () => (async function* () {})(),
  }
  const remoteClient = {
    status: () => ({ mode: 'local' }),
    devices: async () => [{ deviceId: 'host-imac', name: 'iMac', online: true }],
    connection: {
      connect: async () => ({
        features: { remoteGateway: true, pluginRoute: false },
        client: { rpc: async () => ({ status: 404 }), onClose: () => () => undefined },
      }),
    },
    remoteTypertGateway: () => liveGateway,
  }
  const manager = createDsRemoteHostManager(
    { get: (name) => (name === 'dshRemoteClient' ? remoteClient : name === 'typertGateway' ? localGateway : undefined) },
    {
      buildGatewayTree: async () => ({
        projects: [{
          key: '/repo/.git', title: 'ESIotKit', isGit: true, mainPath: '/repo', history: [], flatSessions: [],
          worktrees: [{
            path: '/repo/wt', branch: 'feature/one-anker', isMain: false, exists: true, workspaceId: 'ws-1', title: 'ESIotKit',
            sessions: [
              { sessionId: 'sess-root-run', title: '正在生成的主会话', running: true, blank: false, updatedAt: 200, lastActivityAt: 200 },
              { sessionId: 'sess-parent', title: '父会话', running: false, blank: false, updatedAt: 100, lastActivityAt: 200 },
              { sessionId: 'child-run', title: 'T-05', running: true, blank: false, updatedAt: 200, lastActivityAt: 200, origin: 'subagent', parentSessionId: 'sess-parent' },
            ],
          }],
        }],
        ungrouped: [],
        workspaceByPath: { '/repo/wt': 'ws-1' },
        archivedSessionIds: [],
      }),
    },
  )

  assert.equal((await manager.connectHost('host-imac')).ok, true)
  // 无需等待任何额外 RPC，首次 bindSession 就应直接返回 running:true
  const boundRoot = await manager.bindSession({ hostId: 'host-imac', sessionId: 'sess-root-run' })
  assert.equal(boundRoot.ok, true)
  assert.equal(boundRoot.running, true)
  assert.equal(manager.router.getCachedSessionRunning('host-imac', 'child-run'), true)

  await manager.disconnectHost('host-imac')
})

test('2026-12-08/AC4 ds-remote-bridge: 重命名远端 Git 项目主工作区后乐观同步刷新 st.projects[*].title', async () => {
  const rpcCalls = []
  const liveGateway = {
    dispatch: async (method, params) => {
      rpcCalls.push({ method, params })
      if (method === 'workspace/rename') return { ok: true, value: { workspace: { workspaceId: params.workspaceId, title: params.title } } }
      return { ok: true, value: {} }
    },
    open: async () => (async function* () {})(),
  }
  const remoteClient = {
    status: () => ({ mode: 'local' }),
    devices: async () => [{ deviceId: 'host-imac', name: 'iMac', online: true }],
    connection: {
      connect: async () => ({
        features: { remoteGateway: true, pluginRoute: false },
        client: { rpc: async () => ({ status: 404 }), onClose: () => () => undefined },
      }),
    },
    remoteTypertGateway: () => liveGateway,
  }
  const manager = createDsRemoteHostManager(
    { get: (name) => (name === 'dshRemoteClient' ? remoteClient : undefined) },
    {
      buildGatewayTree: async () => ({
        projects: [{
          key: '/repo/OneThing/.git', title: 'OneThing', isGit: true, mainPath: '/repo/OneThing', history: [], flatSessions: [],
          worktrees: [
            { path: '/repo/OneThing', branch: 'develop', isMain: true, exists: true, workspaceId: 'ws-main', title: 'develop', sessions: [] },
            { path: '/repo/OneThing-feat', branch: 'feat', isMain: false, exists: true, workspaceId: 'ws-feat', title: 'feat', sessions: [] },
          ],
        }],
        ungrouped: [],
        workspaceByPath: { '/repo/OneThing': 'ws-main', '/repo/OneThing-feat': 'ws-feat' },
        archivedSessionIds: [],
      }),
    },
  )

  assert.equal((await manager.connectHost('host-imac')).ok, true)
  const res = await manager.performAction('workspaceRename', { hostId: 'host-imac', workspaceId: 'ws-main', title: '新项目名' })
  assert.equal(res.ok, true)
  assert.ok(rpcCalls.some(c => c.method === 'workspace/rename' && c.params?.args?.request?.workspaceId === 'ws-main' && c.params?.args?.request?.title === '新项目名'))
  const listed = await manager.listHosts()
  assert.equal(listed.states['host-imac'].projects[0].title, '新项目名', '乐观更新必须同步刷新远端 Git 项目的顶层标题')

  await manager.disconnectHost('host-imac')
})

test('2026-12-08/AC3 ds-remote-bridge: isDsRemotePluginAvailable 与服务缺失判定同源', () => {
  assert.equal(isDsRemotePluginAvailable({ get: () => undefined }), false)
  assert.equal(isDsRemotePluginAvailable(null), false)
  assert.equal(
    isDsRemotePluginAvailable({ get: (name) => (name === 'dshRemoteClient' ? { status: () => ({ mode: 'local' }) } : undefined) }),
    true,
  )
  assert.equal(
    isDsRemotePluginAvailable({ get: (name) => (name === 'dshRemote' ? { connections: {} } : undefined) }),
    true,
  )
  assert.equal(
    isDsRemotePluginAvailable({
      get: () => undefined,
      root: { get: (name) => (name === 'dshRemote' ? { connections: {} } : undefined) },
    }),
    true,
  )
})
