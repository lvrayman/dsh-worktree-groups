import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'

import { buildTreePayload, buildTreePayloadFromRemoteGateway, registerRoutes } from '../lib/routes.js'

const prefix = '/dsh-worktree-groups/ds-remote'

function setupRoutes(services, disposers = []) {
  const routes = new Map()
  registerRoutes({
    get(name) {
      if (name === 'webServer') return { register: ({ path, handler }) => { routes.set(path, handler); return () => routes.delete(path) } }
      return services[name]
    },
    effect(fn) { disposers.push(fn()) },
  })
  return async (endpoint, body, { method = body === undefined ? 'GET' : 'POST', status: expectedStatus = 200 } = {}) => {
    const handler = routes.get(prefix + endpoint)
    assert.ok(handler, 'route must be registered: ' + endpoint)
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    req.method = method
    let status
    let result
    await handler(req, {
      setHeader() {},
      writeHead(value) { status = value },
      end(payload) { result = JSON.parse(payload) },
    })
    assert.equal(status, expectedStatus, JSON.stringify(result))
    return result
  }
}

test('Tier 2 preserves target workspace pins, session origins and explicit status', async () => {
  const path = '/remote/project'
  const result = await buildTreePayloadFromRemoteGateway({
    async stream({ namespace, method }) {
      assert.equal(namespace + '/' + method, 'workspace/follow')
      return (async function* () {
        yield { type: 'baseline', value: {
          items: [{ id: 'ws', path, title: 'Remote' }],
          pinnedSessionIds: ['busy'],
          archivedSessionIds: ['archived'],
        } }
      })()
    },
    async invoke({ namespace, method }) {
      if (namespace === 'directoryPicker') return { entries: [] }
      assert.equal(namespace + '/' + method, 'session/list')
      return { items: [
        { id: 'busy', cwd: path, running: true, pendingInteraction: { kind: 'approval' }, completed: false, runningSubagents: 3 },
        { id: 'child', cwd: path, running: true, parentSessionId: 'busy', origin: 'subagent' },
        { id: 'forked', cwd: path, parentSessionId: 'busy', origin: 'fork' },
        { id: 'ordinary', cwd: path, parentSessionId: 'busy' },
        { id: 'archived', cwd: path },
      ] }
    },
  }, 'fixed-ds-remote-test')
  assert.deepEqual(result.pinnedSessionIds, ['busy'])
  assert.deepEqual(result.archivedSessionIds, ['archived'])
  const busy = result.projects[0].flatSessions.find(({ sessionId }) => sessionId === 'busy')
  assert.equal(busy.running, true)
  assert.equal(busy.pendingInteraction, 'approval')
  assert.equal(busy.completed, false)
  assert.equal(busy.runningSubagents, 3)
  const sessions = new Map(result.projects[0].flatSessions.map((row) => [row.sessionId, row]))
  assert.equal(sessions.get('child').parentSessionId, 'busy')
  assert.equal(sessions.get('child').origin, 'subagent')
  assert.equal(sessions.get('forked').parentSessionId, 'busy')
  assert.equal(sessions.get('forked').origin, 'fork')
  assert.equal(sessions.get('ordinary').parentSessionId, 'busy')
  assert.equal(sessions.get('ordinary').origin, undefined)
})


test('local tree includes explicitly known pins from its workspace registry', async () => {
  const registry = { list: () => [], pinnedSessionIds: ['local-pin', null] }
  const ledger = {
    read: async () => ({ version: 1, projects: {}, sessions: {} }),
    update: async () => {},
  }
  const ctx = { get: (name) => name === 'workspaceRegistry' ? registry : undefined }
  assert.deepEqual((await buildTreePayload(ctx, { ledger })).pinnedSessionIds, ['local-pin'])
  delete registry.pinnedSessionIds
  assert.equal('pinnedSessionIds' in await buildTreePayload(ctx, { ledger }), false)
})


function remoteFixture({ nativeRouting = true, runSessionTool, toolAvailable = true } = {}) {
  const calls = []
  const localCalls = []
  const handles = new Map()
  const gw = {
    async openWireStream(endpoint) {
      if (endpoint === 'session/follow') localCalls.push([endpoint])
      return (async function* () {})()
    },
    async dispatchRpc(...args) {
      localCalls.push(args)
      return { ok: true, value: 'local' }
    },
  }
  const client = {
    devices: async () => ['a', 'b', 'tier2', 'offline'].map((hostId) => ({ hostId, online: hostId !== 'offline' })),
    status: () => ({ mode: 'local' }),
    connection: { connect: async (hostId) => handles.get(hostId) },
    remoteTypertGateway: (remote) => remote.gateway,
    runSessionTool(...args) {
      localCalls.push(args)
      if (runSessionTool) return runSessionTool(...args)
      throw new Error('unexpected tool fallback')
    },
  }
  if (!toolAvailable) delete client.runSessionTool
  for (const hostId of ['a', 'b', 'tier2']) {
    const session = { sessionId: 'shared-session', cwd: '/repo', title: hostId, updatedAt: 42 }
    const tree = {
      ok: true,
      projects: [
        { key: '/repo/.git', title: 'Repo', isGit: true, mainPath: '/repo', flatSessions: [], history: [], worktrees: [
          { path: '/repo', isMain: true, exists: true, workspaceId: 'shared-ws', title: 'Main', sessions: [session] },
          { path: '/feature', isMain: false, exists: true, workspaceId: 'feature-ws', title: 'Feature', sessions: [] },
        ] },
        { key: 'ws:' + hostId, title: hostId, isGit: false, worktrees: [], history: [], flatSessions: [] },
      ],
      ungrouped: [],
      workspaceByPath: { '/repo': 'shared-ws', '/feature': 'feature-ws', ['/only-' + hostId]: hostId },
      archivedProjects: [{ key: 'archived-' + hostId, path: '/archived-' + hostId, isGit: false }],
      archivedSessionIds: [],
      pinnedSessionIds: ['pinned-' + hostId],
    }
    const remote = {
      tree,
      handlers: {},
      features: { pluginRoute: hostId !== 'tier2', remoteGateway: true },
      gateway: {
        async open(endpoint) {
          if (endpoint === 'session/follow') calls.push({ hostId, endpoint })
          return (async function* () {})()
        },
        async dispatch(endpoint, { args }) {
          calls.push({ hostId, endpoint, args })
          const handler = remote.handlers[endpoint]
          assert.equal(typeof handler, 'function', 'unexpected gateway: ' + endpoint)
          return handler(args)
        },
      },
      client: {
        onClose(fn) { remote.close = fn; return () => { delete remote.close } },
        async rpc(method, { body }) {
          assert.equal(method, 'plugin.route.call')
          calls.push({ hostId, endpoint: body.endpoint, args: body.payload })
          const handler = remote.handlers[body.endpoint]
          if (handler) return handler(body.payload)
          assert.equal(body.endpoint, 'tree')
          return { status: 200, json: structuredClone(remote.tree) }
        },
      },
    }
    handles.set(hostId, remote)
  }
  return { request: setupRoutes({ dshRemoteClient: client, typertGateway: nativeRouting === true ? gw : nativeRouting || undefined }), handles, calls, localCalls, gw }
}

test('route disposal releases the sidebar lease without closing the shared peer', async () => {
  const disposers = []
  let releases = 0
  const request = setupRoutes({ dsHarnessRemoteClient: {
    async acquirePeerRemote() { return { client: { rpc: async () => ({ status: 200, json: { ok: true, projects: [] } }) } } },
    releaseToolLease() { releases++ },
  } }, disposers)
  assert.equal((await request('/connect', { hostId: 'peer' })).ok, true)
  assert.equal(releases, 0)
  for (const dispose of disposers) dispose()
  assert.equal(releases, 1)
})

test('disconnect CAS ignores an older connect receipt and preserves unconditional disconnect', async () => {
  const { request } = remoteFixture()
  const hostId = 'a'
  const first = await request('/connect', { hostId })
  const newer = await request('/connect', { hostId })
  assert.equal(first.ok, true)
  assert.equal(newer.ok, true)
  assert.deepEqual(await request('/disconnect', { hostId, expectedConnectionGen: first.connectionGen ?? 1 }), {
    ok: true, ignoredStale: true,
  })
  assert.ok(Number.isSafeInteger(first.connectionGen))
  assert.ok(Number.isSafeInteger(newer.connectionGen) && newer.connectionGen > first.connectionGen)
  assert.equal((await request('/hosts')).hosts.find(host => host.hostId === hostId).connected, true)
  assert.equal((await request('/disconnect', { hostId })).state.phase, 'disconnected')
  assert.deepEqual(await request('/disconnect', { hostId, expectedConnectionGen: newer.connectionGen }), {
    ok: true, ignoredStale: true,
  })
  const reconnected = await request('/connect', { hostId })
  assert.ok(reconnected.connectionGen > newer.connectionGen)
  assert.equal((await request('/disconnect', { hostId, expectedConnectionGen: reconnected.connectionGen })).state.phase, 'disconnected')
})

test('disconnect CAS ignores an older connect receipt during a pending refresh', async () => {
  const { request, handles } = remoteFixture()
  const hostId = 'a'
  const remote = handles.get(hostId)
  const first = await request('/connect', { hostId })
  assert.equal(first.ok, true)
  assert.ok(Number.isSafeInteger(first.connectionGen))

  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  remote.handlers.tree = async () => {
    started.resolve()
    await release.promise
    return { status: 200, json: remote.tree }
  }

  const refreshing = request('/connect', { hostId })
  try {
    assert.equal(await Promise.race([
      started.promise.then(() => 'refreshing'),
      refreshing.then(() => 'returned'),
    ]), 'refreshing')
    assert.deepEqual(await request('/disconnect', { hostId, expectedConnectionGen: first.connectionGen }), {
      ok: true, ignoredStale: true,
    })
  } finally {
    release.resolve()
    await refreshing
  }
  const newer = await refreshing
  assert.equal(newer.ok, true)
  assert.ok(Number.isSafeInteger(newer.connectionGen) && newer.connectionGen > first.connectionGen)
  assert.equal((await request('/hosts')).hosts.find(host => host.hostId === hostId).connected, true)
})

test('Tier 1 publishes the live session header origins through the remote tree', async () => {
  const sessions = { list: () => [
    { header: { id: 'parent', createdAt: 1 }, seq: 1 },
    { header: { id: 'child', createdAt: 2, parentSession: 'parent', origin: 'subagent' }, seq: 1 },
    { header: { id: 'forked', createdAt: 3, parentSession: 'parent', origin: 'fork' }, seq: 1 },
  ] }
  const ledger = { read: async () => ({ version: 1, projects: {}, sessions: {} }), update: async () => {} }
  const tree = await buildTreePayload({ get: (name) => name === 'sessions' ? sessions : undefined }, { ledger })
  const { request, handles } = remoteFixture()
  Object.assign(handles.get('a').tree, tree)
  const response = await request('/connect', { hostId: 'a' })
  assert.equal(response.state.tier, 1)
  const rows = new Map(response.state.ungrouped.map((row) => [row.sessionId, row]))
  assert.equal(rows.get('child').origin, 'subagent')
  assert.equal(rows.get('forked').parentSessionId, 'parent')
  assert.equal(rows.get('forked').origin, 'fork')
  assert.equal(rows.get('parent').origin, undefined)
})


test('refreshing a second host cannot hijack an existing native session binding', async () => {
  const { request, handles, calls, localCalls, gw } = remoteFixture()
  const b = handles.get('b')
  const bSessions = b.tree.projects[0].worktrees[0].sessions
  const duplicate = bSessions.pop()
  for (const hostId of ['a', 'b']) {
    await request('/connect', { hostId })
    handles.get(hostId).handlers['session/read'] = () => ({ ok: true, value: hostId })
  }
  const input = { hostId: 'a', sessionId: 'shared-session', workspaceId: 'shared-ws' }
  assert.equal((await request('/session/bind', input)).nativeRouting, true)
  const read = () => gw.dispatchRpc('session/read', { args: { sessionId: 'session-shared-session' } })
  assert.equal((await read()).value, 'a')

  bSessions.push(duplicate)
  await request('/connect', { hostId: 'b' })
  calls.length = 0
  const conflict = await read()
  assert.equal(conflict.ok, false)
  assert.match(conflict.error.message, /冲突/)
  assert.deepEqual(calls, [])
  assert.deepEqual(localCalls, [])

  await request('/disconnect', { hostId: 'b' })
  assert.equal((await read()).value, 'a')
  assert.deepEqual(calls.map(({ hostId }) => hostId), ['a'])

  await request('/connect', { hostId: 'b' })
  handles.get('a').close()
  calls.length = 0
  const disconnected = await read()
  assert.equal(disconnected.ok, false)
  assert.match(disconnected.error.message, /断开/)
  assert.deepEqual(calls, [])
  assert.deepEqual(localCalls, [])

  const aSessions = handles.get('a').tree.projects[0].worktrees[0].sessions
  const original = aSessions.pop()
  await request('/connect', { hostId: 'a' })
  assert.match((await read()).error.message, /尚未重新确认/)
  aSessions.push(original)
  await request('/connect', { hostId: 'a' })
  assert.match((await read()).error.message, /冲突/)
  await request('/disconnect', { hostId: 'b' })
  assert.equal((await read()).value, 'a')
  assert.deepEqual(localCalls, [])
})


test('native conflict includes claims from a connected Tier 1 host without a gateway', async () => {
  const { request, handles, calls, localCalls, gw } = remoteFixture()
  handles.get('b').gateway = undefined
  await request('/connect', { hostId: 'a' })
  assert.equal((await request('/session/bind', { hostId: 'a', sessionId: 'shared-session' })).nativeRouting, true)
  const b = await request('/connect', { hostId: 'b' })
  assert.equal(b.state.connected, true)
  assert.equal(b.state.tier, 1)
  handles.get('a').handlers['session/read'] = () => ({ ok: true, value: 'a' })
  calls.length = 0
  const result = await gw.dispatchRpc('session/read', { args: { sessionId: 'shared-session' } })
  assert.equal(result.ok, false)
  assert.match(result.error.message, /冲突/)
  assert.deepEqual(calls, [])
  assert.deepEqual(localCalls, [])
})


test('session bind rejects non-members and conflicting members without installing a binding', async () => {
  const { request, handles, calls, localCalls, gw } = remoteFixture()
  for (const hostId of ['a', 'b']) await request('/connect', { hostId })
  handles.get('b').handlers['session/list'] = () => ({ ok: true, value: { items: [] } })

  const nonMember = await request('/session/bind', { hostId: 'b', sessionId: 'missing' })
  assert.equal(nonMember.ok, false)
  assert.equal(nonMember.nativeRouting, false)
  assert.match(nonMember.message, /没有此/)
  assert.equal((await gw.dispatchRpc('session/read', { args: { sessionId: 'missing' } })).value, 'local')
  assert.equal(localCalls.length, 1)
  localCalls.length = 0
  calls.length = 0

  const conflict = await request('/session/bind', { hostId: 'b', sessionId: 'session-shared-session' })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.nativeRouting, false)
  assert.match(conflict.message, /冲突/)
  assert.equal((await gw.dispatchRpc('session/read', { args: { sessionId: 'shared-session' } })).value, 'local')
  assert.deepEqual(calls, [])
  assert.equal(localCalls.length, 1)
})


test('session bind refuses a host that explicitly disables its native gateway', async () => {
  const { request, handles, calls, localCalls } = remoteFixture()
  handles.get('a').features.remoteGateway = false
  await request('/connect', { hostId: 'a' })
  calls.length = 0
  const result = await request('/session/bind', { hostId: 'a', sessionId: 'shared-session' })
  assert.equal(result.ok, false)
  assert.equal(result.nativeRouting, false)
  assert.match(result.message, /不支持原生网关/)
  assert.deepEqual(calls, [])
  assert.deepEqual(localCalls, [])
})


test('hosts exposes persistent connection, tier, capabilities and snapshots per host', async () => {
  const { request, handles } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'tier2' })
  const listed = await request('/hosts')
  const a = listed.hosts.find(({ hostId }) => hostId === 'a')
  assert.equal(a.connected, true)
  assert.equal(a.tier, 1)
  assert.equal(a.bridgeCapabilities.pluginRoute, true)
  assert.deepEqual(a.archivedProjects, handles.get('a').tree.archivedProjects)
  assert.deepEqual(a.pinnedSessionIds, ['pinned-a'])
  assert.equal(listed.states.a.tier, 1)
  const tier2 = listed.hosts.find(({ hostId }) => hostId === 'tier2')
  assert.equal(tier2.connected, true)
  assert.equal(tier2.tier, 2)
  assert.equal(tier2.actions.workspaceArchive, false)
  assert.equal(tier2.actions.sessionPin, true)
  const offline = listed.hosts.find(({ hostId }) => hostId === 'offline')
  assert.equal(offline.connected, false)
  assert.equal(offline.tier, null)
  handles.get('a').close()
  const closed = (await request('/hosts')).hosts.find(({ hostId }) => hostId === 'a')
  assert.equal(closed.connected, false)
  assert.equal(closed.tier, null)
})


test('action capabilities separate Harness writes and ACP creation across connected tiers', async () => {
  const { request, handles, calls } = remoteFixture()
  handles.get('a').features.remoteGateway = false
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'tier2' })
  const { hosts } = await request('/hosts')
  const [tier1, tier2, disconnected] = ['a', 'tier2', 'b'].map((id) => hosts.find(({ hostId }) => hostId === id))
  assert.equal(tier1.tier, 1)
  assert.equal(tier1.actions.workspaceArchive, true)
  assert.equal(tier1.actions.worktreeCreate, true)
  assert.equal(tier1.actions.sessionCreate, false)
  assert.equal(tier1.actions.acpSessionCreate, true)
  assert.equal(tier2.actions.workspaceArchive, false)
  assert.equal(tier2.actions.worktreeCreate, false)
  assert.equal(tier2.actions.sessionCreate, true)
  assert.equal(tier2.actions.acpSessionCreate, true)
  assert.equal(disconnected.connected, false)
  assert.equal(disconnected.actions.workspaceArchive, false)
  assert.equal(disconnected.actions.sessionCreate, false)
  assert.equal(disconnected.actions.acpSessionCreate, true)

  calls.length = 0
  assert.equal((await request('/worktree/create', { hostId: 'tier2', repoPath: '/repo', branch: 'feature' })).ok, false)
  assert.equal((await request('/session/create', { hostId: 'a', workspaceId: 'shared-ws', backend: 'harness' })).ok, false)
  assert.deepEqual(calls, [])

  const withoutTools = remoteFixture({ toolAvailable: false })
  await withoutTools.request('/connect', { hostId: 'a' })
  const a = (await withoutTools.request('/hosts')).hosts.find(({ hostId }) => hostId === 'a')
  assert.equal(a.actions.sessionCreate, true)
  assert.equal(a.actions.acpSessionCreate, false)
})


test('workspace rename uses only the target live gateway and updates its snapshot', async () => {
  const { request, handles, calls, localCalls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  handles.get('b').handlers['workspace/rename'] = ({ request }) => {
    assert.deepEqual(request, { workspaceId: 'shared-ws', title: 'Updated B' })
    return { ok: true }
  }
  calls.length = 0
  assert.deepEqual(await request('/workspace/rename', { hostId: 'b', workspaceId: 'shared-ws', title: 'Updated B' }), { ok: true })
  assert.deepEqual(calls.map(({ hostId, endpoint }) => [hostId, endpoint]), [['b', 'workspace/rename']])
  const { states } = await request('/hosts')
  assert.equal(states.b.projects[0].worktrees[0].title, 'Updated B')
  assert.equal(states.a.projects[0].worktrees[0].title, 'Main')
  for (const body of [
    { hostId: 'b', workspaceId: 'a', title: 'foreign workspace' },
    { hostId: 'offline', workspaceId: 'shared-ws', title: 'disconnected' },
    { hostId: 'missing', workspaceId: 'shared-ws', title: 'unknown host' },
  ]) {
    const failed = await request('/workspace/rename', body)
    assert.equal(failed.ok, false)
    assert.equal(typeof failed.error, 'string')
  }
  assert.equal(calls.length, 1)
  assert.deepEqual(localCalls, [])
  const listed = await request('/hosts')
  assert.equal(listed.hosts.find(({ hostId }) => hostId === 'b').actions.workspaceRename, true)
  assert.ok(listed.supportedRoutes.includes(prefix + '/workspace/rename'))
})


test('workspace archive writes only to target Tier 1 ledger and replaces its snapshot', async () => {
  const { request, handles, calls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  await request('/connect', { hostId: 'tier2' })
  handles.get('a').handlers.tree = (payload) => {
    assert.deepEqual(payload, { archiveProjectKey: '/repo/.git' })
    const tree = handles.get('a').tree
    tree.projects = tree.projects.filter(({ key }) => key !== '/repo/.git')
    tree.archivedProjects.push({ key: '/repo/.git', path: '/repo', isGit: true })
    return { status: 200, json: tree }
  }
  calls.length = 0
  const a = await request('/workspace/archive', { hostId: 'a', projectKey: '/repo/.git' })
  assert.equal(a.ok, true)
  assert.ok(a.archivedProjects.some(({ key }) => key === '/repo/.git'))
  const { states } = await request('/hosts')
  assert.deepEqual(states.a.archivedProjects, a.archivedProjects)
  assert.equal(states.b.projects[0].key, '/repo/.git')
  const foreign = await request('/workspace/archive', { hostId: 'a', projectKey: 'ws:b' })
  assert.equal(foreign.ok, false)
  const unsupported = await request('/workspace/archive', { hostId: 'tier2', projectKey: '/repo/.git' })
  assert.equal(unsupported.ok, false)
  assert.match(unsupported.error, /Tier 1/)
  assert.deepEqual(calls.map(({ hostId, endpoint }) => [hostId, endpoint]), [['a', 'tree']])
})


test('workspace unarchive resolves a key or path in the target archive', async () => {
  const { request, handles, calls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  const a = handles.get('a')
  a.tree.archivedProjects.push({ key: 'second-a', path: '/second-a', isGit: false })
  await request('/connect', { hostId: 'a' })
  a.handlers.tree = (payload) => {
    a.tree.archivedProjects = a.tree.archivedProjects.filter(({ key, path }) =>
      key !== payload.unarchiveProjectKey && path !== payload.unarchivePath)
    return { status: 200, json: a.tree }
  }
  calls.length = 0
  assert.equal((await request('/workspace/unarchive', { hostId: 'a', path: '/archived-b' })).ok, false)
  assert.equal((await request('/workspace/unarchive', { hostId: 'a' })).ok, false)
  assert.equal((await request('/workspace/unarchive', { hostId: 'a', projectKey: 'archived-a', path: '/archived-b' })).ok, false)
  assert.equal((await request('/workspace/unarchive', { hostId: 'a', path: '/archived-a' })).ok, true)
  assert.deepEqual((await request('/workspace/unarchive', { hostId: 'a', projectKey: 'second-a' })).archivedProjects, [])
  const { states } = await request('/hosts')
  assert.deepEqual(states.a.archivedProjects, [])
  assert.equal(states.b.archivedProjects[0].key, 'archived-b')
  assert.deepEqual(calls, [
    { hostId: 'a', endpoint: 'tree', args: { unarchivePath: '/archived-a' } },
    { hostId: 'a', endpoint: 'tree', args: { unarchiveProjectKey: 'second-a' } },
  ])
})


test('worktree branches queries a known git repository on the requested host', async () => {
  const { request, handles, calls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  const branches = [{ name: 'origin/main', kind: 'remote', isCurrent: true }]
  handles.get('b').handlers['worktree-branches'] = () => ({ status: 200, json: { ok: true, branches } })
  calls.length = 0
  assert.equal((await request('/worktree/branches', { hostId: 'b', repoPath: '/only-a' })).ok, false)
  assert.deepEqual(await request('/worktree/branches', { hostId: 'b', repoPath: '/repo' }), { ok: true, branches })
  assert.deepEqual(calls, [{ hostId: 'b', endpoint: 'worktree-branches', args: { repoPath: '/repo' } }])
})


test('worktree create keeps partial success details and silently refreshes only its host', async () => {
  const { request, handles, calls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  const a = handles.get('a')
  a.handlers['worktree-create'] = (payload) => {
    assert.deepEqual(payload, { repoPath: '/repo', branch: 'existing', createBranch: false, targetPath: '/new' })
    a.tree.projects[0].worktrees.push({ path: '/new', isMain: false, exists: true, sessions: [] })
    return { status: 200, json: { ok: true, worktreePath: '/new', workspaceWarning: 'workspace registration failed' } }
  }
  calls.length = 0
  assert.deepEqual(await request('/worktree/create', { hostId: 'a', repoPath: '/repo', branch: 'existing', targetPath: '/new' }),
    { ok: true, worktreePath: '/new', workspaceWarning: 'workspace registration failed' })
  const { states } = await request('/hosts')
  assert.ok(states.a.projects[0].worktrees.some(({ path }) => path === '/new'))
  assert.equal(states.b.projects[0].worktrees.some(({ path }) => path === '/new'), false)
  assert.deepEqual(calls.map(({ hostId, endpoint }) => [hostId, endpoint]), [['a', 'worktree-create'], ['a', 'tree']])
})


test('worktree remove requires an owned registered non-main row and preserves needsForce', async () => {
  const { request, handles, calls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  const b = handles.get('b')
  b.handlers['worktree-remove'] = ({ path, force }) => {
    assert.equal(path, '/feature')
    if (!force) return { status: 400, json: { ok: false, needsForce: true, message: 'dirty worktree' } }
    b.tree.projects[0].worktrees.pop()
    delete b.tree.workspaceByPath[path]
    return { status: 200, json: { ok: true } }
  }
  calls.length = 0
  assert.equal((await request('/worktree/remove', { hostId: 'b', path: '/repo', force: true })).ok, false)
  assert.equal((await request('/worktree/remove', { hostId: 'b', path: '/other', force: true })).ok, false)
  const needsForce = await request('/worktree/remove', { hostId: 'b', path: '/feature' })
  assert.equal(needsForce.needsForce, true)
  assert.equal(needsForce.ok, false)
  assert.equal(needsForce.error, 'dirty worktree')
  assert.deepEqual(await request('/worktree/remove', { hostId: 'b', path: '/feature', force: true }), { ok: true })
  const { states } = await request('/hosts')
  assert.equal(states.b.projects[0].worktrees.length, 1)
  assert.equal(states.a.projects[0].worktrees.length, 2)
  assert.ok(states.b.workspaces.every(({ path }) => path !== '/feature'))
  assert.deepEqual(calls, [
    { hostId: 'b', endpoint: 'worktree-remove', args: { path: '/feature' } },
    { hostId: 'b', endpoint: 'worktree-remove', args: { path: '/feature', force: true } },
    { hostId: 'b', endpoint: 'tree', args: {} },
  ])
})


test('session pin toggles a session on its own persistent host only', async () => {
  const { request, handles, calls, localCalls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  const b = handles.get('b')
  b.handlers['workspace/pinSession'] = () => ({ ok: true })
  b.handlers['workspace/unpinSession'] = () => ({ ok: true })
  calls.length = 0
  const pin = (pinned) => request('/session/pin', { hostId: 'b', sessionId: 'shared-session', pinned })
  assert.equal((await pin('false')).ok, false)
  assert.deepEqual(await pin(true), { ok: true })
  assert.deepEqual((await request('/hosts')).states.b.pinnedSessionIds, ['pinned-b', 'shared-session'])
  assert.deepEqual(await pin(false), { ok: true })
  const { states } = await request('/hosts')
  assert.deepEqual(states.b.pinnedSessionIds, ['pinned-b'])
  assert.deepEqual(states.a.pinnedSessionIds, ['pinned-a'])
  b.close()
  assert.equal((await pin(true)).ok, false)
  assert.deepEqual(calls, ['pinSession', 'unpinSession'].map((method) => ({
    hostId: 'b', endpoint: 'workspace/' + method, args: { request: { sessionId: 'shared-session' } },
  })))
  assert.deepEqual(localCalls, [])
})


test('session rename updates its target title and rejects a session only owned by a different host', async () => {
  const { request, handles, calls } = remoteFixture()
  handles.get('a').tree.ungrouped.push({ sessionId: 'only-a', title: 'private' })
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  handles.get('b').handlers['session/rename'] = () => ({ ok: true })
  handles.get('b').handlers['session/list'] = () => ({ ok: true, value: { items: [] } })
  calls.length = 0
  assert.equal((await request('/session/rename', { hostId: 'b', sessionId: 'only-a', title: 'Invalid' })).ok, false)
  assert.deepEqual(await request('/session/rename', { hostId: 'b', sessionId: 'shared-session', title: 'Updated' }), { ok: true })
  const { states } = await request('/hosts')
  assert.equal(states.a.projects[0].worktrees[0].sessions[0].title, 'a')
  assert.equal(states.b.projects[0].worktrees[0].sessions[0].title, 'Updated')
  assert.deepEqual(calls, [
    { hostId: 'b', endpoint: 'session/list', args: { _request: {} } },
    { hostId: 'b', endpoint: 'session/rename', args: { request: { sessionId: 'shared-session', title: 'Updated' } } },
  ])
})


test('HTTP fork binds both response shapes to the requesting host before returning success', async () => {
  const { request, handles, calls, localCalls, gw } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  handles.get('a').handlers['session/fork'] = () => ({ ok: true, value: { sessionId: 'child-a' } })
  handles.get('a').handlers['session/read'] = () => ({ ok: true, value: 'a' })
  handles.get('b').handlers['session/fork'] = () => ({ ok: true, value: 'child-b' })
  handles.get('b').handlers['session/read'] = () => ({ ok: true, value: 'b' })
  calls.length = 0
  for (const hostId of ['a', 'b']) {
    const sessionId = 'child-' + hostId
    assert.deepEqual(await request('/session/fork', { hostId, sessionId: 'shared-session' }), { ok: true, sessionId, nativeRouting: true })
    const result = await gw.dispatchRpc('session/read', { args: { request: { sessionId } } })
    assert.equal(result.value, hostId)
  }
  assert.deepEqual(calls.filter(({ endpoint }) => endpoint === 'session/fork'), ['a', 'b'].map((hostId) => ({
    hostId, endpoint: 'session/fork', args: { request: { sessionId: 'shared-session' } },
  })))
  assert.deepEqual(localCalls, [])
})


test('HTTP fork keeps a confirmed child off the local gateway after a disconnect', async () => {
  const { request, handles, gw, localCalls } = remoteFixture()
  const a = handles.get('a')
  await request('/connect', { hostId: 'a' })
  a.handlers['session/fork'] = () => {
    a.close()
    return { ok: true, value: 'forked-a' }
  }
  const forked = await request('/session/fork', { hostId: 'a', sessionId: 'shared-session' })
  assert.equal(forked.ok, true)
  assert.equal(forked.sessionId, 'forked-a')
  assert.equal(forked.nativeRouting, false)
  const native = await gw.dispatchRpc('session/read', { args: { sessionId: 'forked-a' } })
  assert.equal(localCalls.length, 0)
  assert.equal(native.ok, false)
  assert.match(native.error.message, /断开/)
})

async function assertReceiptConflictAfterDisconnect({ request, handles, calls, localCalls, gw }, sessionId) {
  await request('/disconnect', { hostId: 'a' })
  handles.get('b').handlers['session/read'] = () => ({ ok: true, value: 'b' })
  const remoteBefore = calls.length
  const localBefore = localCalls.length
  const payload = { args: { sessionId } }
  const rpc = await gw.dispatchRpc('session/read', payload)
  const [stream] = await Promise.allSettled([gw.openWireStream('session/follow', payload)])

  assert.equal(calls.length - remoteBefore, 0, 'no calls to the other remote host')
  assert.equal(localCalls.length - localBefore, 0, 'no calls to the local gateway')
  assert.equal(rpc.ok, false)
  assert.match(rpc.error.message, /冲突/)
  assert.equal(stream.status, 'rejected')
  assert.match(stream.reason.message, /冲突/)
}

test('HTTP fork retains conflicting and unique receipts from a unary-only gateway', async () => {
  const fixture = remoteFixture()
  const { request, handles, gw, localCalls } = fixture
  const a = handles.get('a')
  delete a.gateway.open
  a.tree.projects[0].worktrees[0].sessions[0].sessionId = 'parent-a'
  for (const hostId of ['a', 'b']) await request('/connect', { hostId })
  assert.equal((await request('/session/bind', { hostId: 'b', sessionId: 'shared-session' })).nativeRouting, true)
  const fork = (sessionId) => {
    a.handlers['session/fork'] = () => ({ ok: true, value: { sessionId } })
    return request('/session/fork', { hostId: 'a', sessionId: 'parent-a' })
  }
  const conflicting = await fork('session-shared-session')
  assert.equal(conflicting.ok, true)
  assert.equal(conflicting.nativeRouting, false)
  assert.deepEqual(await fork('unique-child'), {
    ok: true, sessionId: 'unique-child', nativeRouting: false, bindingError: '无法绑定分叉会话的原生路由',
  })
  await assertReceiptConflictAfterDisconnect(fixture, 'session-shared-session')
  assert.match(conflicting.bindingError, /冲突/)
  const unique = await gw.dispatchRpc('session/read', { args: { sessionId: 'unique-child' } })
  assert.deepEqual(localCalls, [])
  assert.equal(unique.ok, false)
  assert.match(unique.error.message, /断开/)
})

test('HTTP fork blocks conflicting routes during a pending tree refresh after source disconnect', async () => {
  const { request, handles, calls, localCalls, gw } = remoteFixture()
  const a = handles.get('a')
  const b = handles.get('b')
  a.tree.projects[0].worktrees[0].sessions[0].sessionId = 'parent-a'
  for (const hostId of ['a', 'b']) await request('/connect', { hostId })
  assert.equal((await request('/session/bind', { hostId: 'b', sessionId: 'shared-session' })).nativeRouting, true)
  b.handlers['session/read'] = () => ({ ok: true, value: 'b' })
  a.handlers['session/fork'] = () => ({ ok: true, value: { sessionId: 'session-shared-session' } })
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  a.handlers.tree = async () => {
    started.resolve()
    await release.promise
    return { status: 200, json: structuredClone(a.tree) }
  }
  const forking = request('/session/fork', { hostId: 'a', sessionId: 'parent-a' })
  await started.promise
  try {
    a.close()
    const payload = { args: { sessionId: 'session-shared-session' } }
    const [rpc, stream] = await Promise.allSettled([
      gw.dispatchRpc('session/read', payload),
      gw.openWireStream('session/follow', payload),
    ])
    assert.deepEqual(calls.filter(({ endpoint }) => endpoint === 'session/read' || endpoint === 'session/follow'), [])
    assert.deepEqual(localCalls, [])
    assert.equal(rpc.status, 'fulfilled')
    assert.equal(rpc.value.ok, false)
    assert.match(rpc.value.error.message, /冲突/)
    assert.equal(stream.status, 'rejected')
    assert.match(stream.reason.message, /冲突/)
  } finally {
    release.resolve()
    await forking
  }
  const forked = await forking
  assert.equal(forked.ok, true)
  assert.equal(forked.nativeRouting, false)
  assert.match(forked.bindingError, /冲突/)
})

for (const action of ['fork', 'create']) {
  test(`HTTP ${action} reports a binding conflict published during its tree refresh`, async () => {
    const { request, handles, calls, localCalls, gw } = remoteFixture()
    const a = handles.get('a')
    const b = handles.get('b')
    const parent = a.tree.projects[0].worktrees[0].sessions[0]
    parent.sessionId = 'parent-a'
    const sessionId = 'child-a'
    for (const hostId of ['a', 'b']) await request('/connect', { hostId })
    a.handlers['session/' + action] = () => ({ ok: true, value: { sessionId } })
    const started = Promise.withResolvers()
    const release = Promise.withResolvers()
    a.handlers.tree = async () => {
      started.resolve()
      await release.promise
      return { status: 200, json: structuredClone(a.tree) }
    }
    const input = action === 'fork'
      ? { hostId: 'a', sessionId: parent.sessionId }
      : { hostId: 'a', workspaceId: 'shared-ws', backend: 'harness', reuseBlank: false }
    const writing = request('/session/' + action, input)
    try {
      assert.equal(await Promise.race([started.promise.then(() => 'refreshing'), writing.then(() => 'returned')]), 'refreshing')
      b.tree.projects[0].worktrees[0].sessions.push({ ...parent, sessionId: 'session-' + sessionId })
      await request('/connect', { hostId: 'b' })
    } finally {
      release.resolve()
    }
    const receipt = await writing
    const payload = { args: { sessionId } }
    const rpc = await gw.dispatchRpc('session/read', payload)
    assert.equal(rpc.ok, false)
    assert.match(rpc.error.message, /冲突/)
    await assert.rejects(gw.openWireStream('session/follow', payload), /冲突/)
    assert.deepEqual(calls.filter(({ endpoint }) => endpoint === 'session/read' || endpoint === 'session/follow'), [])
    assert.deepEqual(localCalls, [])
    assert.equal(receipt.ok, true)
    assert.equal(receipt.sessionId, sessionId)
    assert.equal(receipt.nativeRouting, false)
    assert.equal(receipt.bindingError, rpc.error.message)
  })
}

test('HTTP fork keeps a conflicting receipt closed after the source disconnects', async () => {
  const fixture = remoteFixture()
  const { request, handles, calls, localCalls, gw } = fixture
  handles.get('a').tree.projects[0].worktrees[0].sessions[0].sessionId = 'parent-a'
  for (const hostId of ['a', 'b']) await request('/connect', { hostId })
  assert.equal((await request('/session/bind', { hostId: 'b', sessionId: 'shared-session' })).nativeRouting, true)
  handles.get('a').handlers['session/fork'] = () => ({ ok: true, value: { sessionId: 'session-shared-session' } })
  const forked = await request('/session/fork', { hostId: 'a', sessionId: 'parent-a' })
  assert.equal(forked.ok, true)
  assert.equal(forked.sessionId, 'session-shared-session')
  assert.equal(forked.nativeRouting, false)
  assert.match(forked.bindingError, /冲突/)
  const conflict = await gw.dispatchRpc('session/read', { args: { sessionId: forked.sessionId } })
  assert.equal(conflict.ok, false)
  assert.match(conflict.error.message, /冲突/)
  assert.deepEqual(calls.filter(({ endpoint }) => endpoint === 'session/fork').map(({ hostId }) => hostId), ['a'])
  assert.deepEqual(localCalls, [])
  await assertReceiptConflictAfterDisconnect(fixture, forked.sessionId)
})


test('session archive exposes active errors and writes only after explicit confirmation', async () => {
  const { request, handles, calls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  const a = handles.get('a')
  a.handlers['workspace/archiveSession'] = ({ request }) => {
    assert.equal(request.sessionId, 'shared-session')
    if (!request.stopActivity) return { ok: false, error: { code: 'workspace/session-active', message: 'still running' } }
    return { ok: true }
  }
  calls.length = 0
  const body = { hostId: 'a', sessionId: 'shared-session' }
  assert.deepEqual(await request('/session/archive', body), { ok: false, sessionActive: true, error: 'still running' })
  assert.equal((await request('/hosts')).states.a.projects[0].worktrees[0].sessions.length, 1)
  assert.deepEqual(await request('/session/archive', { ...body, stopActivity: true }), { ok: true })
  const { states } = await request('/hosts')
  assert.deepEqual(states.a.archivedSessionIds, ['shared-session'])
  assert.equal(states.a.projects[0].worktrees[0].sessions.length, 0)
  assert.equal(states.b.projects[0].worktrees[0].sessions.length, 1)
  assert.deepEqual(calls, [
    { hostId: 'a', endpoint: 'workspace/archiveSession', args: { request: { sessionId: 'shared-session' } } },
    { hostId: 'a', endpoint: 'workspace/archiveSession', args: { request: { sessionId: 'shared-session', stopActivity: true } } },
  ])
  a.handlers['workspace/archiveSession'] = () => { throw Object.assign(new Error('new activity'), { code: 'workspace/session-active' }) }
  a.tree.projects[0].worktrees[0].sessions.push({ sessionId: 'other' })
  await request('/connect', { hostId: 'a' })
  assert.deepEqual(await request('/session/archive', { ...body, sessionId: 'other' }), { ok: false, sessionActive: true, error: 'new activity' })
})


test('an archived session rejects binding until an unarchive refresh restores it', async () => {
  const { request, handles } = remoteFixture()
  const a = handles.get('a')
  const rows = a.tree.projects[0].worktrees[0].sessions
  const input = { hostId: 'a', sessionId: 'shared-session' }
  a.handlers['workspace/archiveSession'] = () => {
    a.tree.archivedSessionIds = ['session-shared-session']
    archivedRow = rows.pop()
    return { ok: true }
  }
  let archivedRow
  a.handlers['workspace/unarchiveSession'] = () => {
    a.tree.archivedSessionIds = []
    rows.push(archivedRow)
    return { ok: true }
  }
  await request('/connect', { hostId: 'a' })
  assert.equal((await request('/session/bind', input)).ok, true)
  assert.deepEqual(await request('/session/archive', input), { ok: true })
  const rejected = await request('/session/bind', { ...input, sessionId: 'session-shared-session' })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.nativeRouting, false)
  assert.match(rejected.message, /未归档/)
  assert.deepEqual(await request('/session/unarchive', input), { ok: true })
  assert.equal((await request('/session/bind', input)).ok, true)
})

test('session bind rejects a stale catalog after the session is archived', async () => {
  const { request, handles, calls, gw } = remoteFixture()
  const a = handles.get('a')
  const input = { hostId: 'a', sessionId: 'hidden-session' }
  await request('/connect', { hostId: 'a' })
  const listed = Promise.withResolvers()
  const release = Promise.withResolvers()
  const activeCatalog = { ok: true, value: { items: [{ id: input.sessionId }] } }
  a.handlers['session/list'] = async () => {
    listed.resolve()
    await release.promise
    return activeCatalog
  }
  a.handlers['workspace/archiveSession'] = () => ({ ok: true })
  a.handlers['session/read'] = () => ({ ok: true, value: 'a' })

  const binding = request('/session/bind', input)
  let bound
  try {
    await Promise.race([listed.promise, binding.then(() => assert.fail('bind completed before querying the catalog'))])
    a.handlers['session/list'] = () => activeCatalog
    assert.deepEqual(await request('/session/archive', { ...input, sessionId: 'session-hidden-session' }), { ok: true })
    assert.deepEqual((await request('/hosts')).states.a.archivedSessionIds, ['session-hidden-session'])
  } finally {
    release.resolve()
    bound = await binding
  }

  assert.equal(bound.ok, false)
  assert.equal(bound.nativeRouting, false)
  assert.match(bound.message, /未归档/)
  const native = await gw.dispatchRpc('session/read', { args: { sessionId: input.sessionId } })
  assert.deepEqual(native, { ok: true, value: 'local' })
  assert.equal(calls.filter(({ endpoint }) => endpoint === 'session/read').length, 0)
})

test('session bind stays closed while the unarchive tree refresh is pending', async () => {
  const { request, handles } = remoteFixture()
  const a = handles.get('a')
  const input = { hostId: 'a', sessionId: 'shared-session' }
  await request('/connect', { hostId: 'a' })
  assert.equal((await request('/session/bind', input)).ok, true)
  a.handlers['workspace/archiveSession'] = () => ({ ok: true })
  assert.deepEqual(await request('/session/archive', input), { ok: true })
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  a.handlers['workspace/unarchiveSession'] = () => ({ ok: true })
  a.handlers.tree = async () => {
    started.resolve()
    await release.promise
    return { status: 200, json: structuredClone(a.tree) }
  }
  const unarchive = request('/session/unarchive', input)
  await started.promise
  let during
  try {
    during = await request('/session/bind', input)
  } finally {
    release.resolve()
    assert.deepEqual(await unarchive, { ok: true })
  }
  assert.equal(during.ok, false)
  assert.equal(during.nativeRouting, false)
  assert.match(during.message, /未归档/)
  assert.equal((await request('/session/bind', input)).ok, true)
})

test('session unarchive refreshes the target archive and restores the matching session', async () => {
  const { request, handles, calls } = remoteFixture()
  const a = handles.get('a')
  const b = handles.get('b')
  const restored = a.tree.projects[0].worktrees[0].sessions.pop()
  a.tree.archivedSessionIds = ['session-shared-session']
  b.tree.archivedSessionIds = ['only-b']
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  a.handlers['workspace/unarchiveSession'] = () => {
    a.tree.archivedSessionIds = []
    a.tree.projects[0].worktrees[0].sessions.push(restored)
    return { ok: true }
  }
  calls.length = 0
  assert.equal((await request('/session/unarchive', { hostId: 'a', sessionId: 'only-b' })).ok, false)
  assert.deepEqual(await request('/session/unarchive', { hostId: 'a', sessionId: 'shared-session' }), { ok: true })
  const { states } = await request('/hosts')
  assert.deepEqual(states.a.archivedSessionIds, [])
  assert.equal(states.a.projects[0].worktrees[0].sessions[0].sessionId, 'shared-session')
  assert.deepEqual(states.b.archivedSessionIds, ['only-b'])
  assert.deepEqual(calls, [
    { hostId: 'a', endpoint: 'workspace/unarchiveSession', args: { request: { sessionId: 'shared-session' } } },
    { hostId: 'a', endpoint: 'tree', args: {} },
  ])
})


test('session create requires a persistent connection for Harness and preserves ACP tool creation', async () => {
  const { request, handles, calls, localCalls, gw } = remoteFixture({
    runSessionTool: () => ({ sessionId: 'shared-session' }),
  })
  await request('/connect', { hostId: 'a' })
  handles.get('a').handlers['session/read'] = () => ({ ok: true, value: 'a' })
  assert.equal((await request('/session/bind', { hostId: 'a', sessionId: 'shared-session' })).nativeRouting, true)
  await request('/connect', { hostId: 'b' })
  await request('/disconnect', { hostId: 'b' })
  const body = { hostId: 'b', workspaceId: 'shared-ws' }
  calls.length = 0
  for (const hostId of ['b', 'missing']) {
    const rejected = await request('/session/create', { ...body, hostId, backend: 'harness' })
    assert.equal(rejected.ok, false)
    assert.match(rejected.message, /未建立持久连接/)
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(localCalls, [])

  assert.deepEqual(await request('/session/create', { ...body, backend: 'acp' }), { ok: true, sessionId: 'shared-session' })
  assert.equal(localCalls.length, 1)
  const [[operation, args]] = localCalls
  assert.equal(operation, 'remote_create_session')
  assert.equal(args.backend, 'acp')
  assert.equal(args.hostId, 'b')
  assert.equal((await gw.dispatchRpc('session/read', { args: { sessionId: 'shared-session' } })).value, 'a')
})


test('Harness create keeps the returned ID and a native tombstone when the host disconnects', async () => {
  const { request, handles, gw, localCalls } = remoteFixture()
  const remote = handles.get('a')
  await request('/connect', { hostId: 'a' })
  remote.handlers['session/create'] = () => {
    remote.close()
    return { ok: true, value: { session: { id: 'session-created-on-a' } } }
  }
  const result = await request('/session/create', {
    hostId: 'a', workspaceId: 'shared-ws', backend: 'harness', reuseBlank: false,
  })
  assert.equal(result.ok, true)
  assert.equal(result.sessionId, 'session-created-on-a')
  assert.equal(result.nativeRouting, false)
  assert.match(result.bindingError, /断开/)
  assert.equal(result.uncertainOutcome, undefined)
  for (const endpoint of ['session/read', 'session/prompt']) {
    const native = await gw.dispatchRpc(endpoint, { args: { sessionId: 'created-on-a' } })
    assert.equal(native.ok, false)
    assert.match(native.error.message, /断开/)
  }
  assert.deepEqual(localCalls, [])
})

test('Harness create distinguishes missing and timed-out receipts from business rejection', async () => {
  const { request, handles, calls } = remoteFixture()
  const remote = handles.get('a')
  await request('/connect', { hostId: 'a' })
  const input = { hostId: 'a', workspaceId: 'shared-ws', backend: 'harness', reuseBlank: false }
  const failures = [
    [() => ({ ok: false, error: { code: 'gateway/timeout', message: 'no create reply' } }), true],
    [() => undefined, true],
    [() => { throw Object.assign(new Error('invalid target'), { code: 'gateway/bad-request' }) }, false],
    [() => ({ ok: false, error: { code: 'gateway/forbidden', message: 'permission denied' } }), false],
  ]
  for (const [handler, uncertain] of failures) {
    calls.length = 0
    remote.handlers['session/create'] = handler
    const result = await request('/session/create', input)
    assert.equal(result.ok, false)
    assert.equal(result.uncertainOutcome, uncertain ? true : undefined)
    if (uncertain) {
      assert.equal(typeof result.error, 'string')
      assert.equal(result.error, result.message)
    }
    assert.deepEqual(calls.map(({ endpoint }) => endpoint), uncertain ? ['session/create', 'tree'] : ['session/create'])
  }
})

test('a unary-only target gateway cannot advertise native routing for bind, fork, or create', async () => {
  const { request, handles } = remoteFixture()
  const a = handles.get('a')
  delete a.gateway.open
  a.handlers['session/fork'] = () => ({ ok: true, value: 'child' })
  a.handlers['session/create'] = () => ({ ok: true, value: { sessionId: 'fresh' } })
  await request('/connect', { hostId: 'a' })
  const input = { hostId: 'a', sessionId: 'shared-session' }
  const bound = await request('/session/bind', input)
  const forked = await request('/session/fork', input)
  const created = await request('/session/create', { hostId: 'a', workspaceId: 'shared-ws', backend: 'harness', reuseBlank: false })
  assert.deepEqual([bound.nativeRouting, forked.nativeRouting, created.nativeRouting], [false, false, false])
  assert.deepEqual([bound.ok, forked.ok, created.ok], [true, true, true])
  assert.deepEqual([forked.sessionId, created.sessionId], ['child', 'fresh'])
})

test('native routing requires paired local and remote gateway transports', async (t) => {
  const localCall = async () => assert.fail('must not fall back to the local gateway')
  const input = { hostId: 'a', sessionId: 'shared-session' }
  for (const [name, localGateway, useRemoteInvoke] of [
    ['local dispatch without wire stream', { dispatchRpc: localCall }, false],
    ['local dispatch and invoke with remote invoke only', { dispatchRpc: localCall, openWireStream: localCall, invoke: localCall }, true],
  ]) {
    await t.test(name, async () => {
      const { request, handles } = remoteFixture({ nativeRouting: localGateway })
      const { gateway } = handles.get('a')
      if (useRemoteInvoke) {
        delete gateway.dispatch
        gateway.invoke = async () => assert.fail('bind must only check transport availability')
      }
      await request('/connect', { hostId: 'a' })
      const bound = await request('/session/bind', input)
      assert.equal(bound.ok, true)
      assert.equal(bound.nativeRouting, false)
    })
  }
})

test('session create reports nativeRouting only when the created ID can be routed', async () => {
  const body = { hostId: 'a', workspaceId: 'shared-ws', backend: 'harness', reuseBlank: false }
  const fixture = remoteFixture()
  const { request, handles, calls, gw, localCalls } = fixture
  handles.get('a').tree.projects[0].worktrees[0].sessions[0].sessionId = 'only-a'
  for (const hostId of ['a', 'b']) await request('/connect', { hostId })
  assert.equal((await request('/session/bind', { hostId: 'b', sessionId: 'shared-session' })).nativeRouting, true)
  handles.get('a').handlers['session/create'] = () => ({ ok: true, value: { sessionId: 'session-shared-session' } })
  const conflicted = await request('/session/create', body)
  assert.equal(conflicted.ok, true)
  assert.equal(conflicted.sessionId, 'session-shared-session')
  assert.equal(conflicted.nativeRouting, false)
  assert.match(conflicted.bindingError, /冲突/)
  const conflict = await gw.dispatchRpc('session/read', { args: { sessionId: 'shared-session' } })
  assert.equal(conflict.ok, false)
  assert.match(conflict.error.message, /冲突/)
  assert.deepEqual(calls.filter(({ endpoint }) => endpoint === 'session/create').map(({ hostId }) => hostId), ['a'])
  assert.deepEqual(localCalls, [])

  await assertReceiptConflictAfterDisconnect(fixture, conflicted.sessionId)

  const noDispatch = remoteFixture({ nativeRouting: {} })
  await noDispatch.request('/connect', { hostId: 'a' })
  noDispatch.handles.get('a').handlers['session/create'] = () => ({ ok: true, value: { sessionId: 'fresh' } })
  const created = await noDispatch.request('/session/create', body)
  assert.equal(created.ok, true)
  assert.equal(created.sessionId, 'fresh')
  assert.equal(created.nativeRouting, false)
})


test('session create reuses raw target blanks by current ID or newest update and binds the returned ID', async () => {
  const { request, handles, calls, gw, localCalls } = remoteFixture()
  const a = handles.get('a')
  a.tree.archivedSessionIds = ['session-archived']
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  a.handlers['session/list'] = () => ({ ok: true, value: { items: [
    { sessionId: 'current-blank', workspaceId: 'shared-ws', blank: true, updatedAt: 2 },
    { sessionId: 'latest-blank', cwd: '/repo', blank: true, updatedAt: 4 },
    { sessionId: 'archived', workspaceId: 'shared-ws', blank: true, updatedAt: 9 },
    { sessionId: 'other-workspace', workspaceId: 'feature-ws', cwd: '/repo', blank: true, updatedAt: 12 },
    { sessionId: 'not-blank', workspaceId: 'shared-ws', blank: false, updatedAt: 15 },
  ] } })
  a.handlers['session/create'] = ({ request }) => ({ ok: true, value: { session: { sessionId: request.sessionId ?? 'fresh' } } })
  a.handlers['session/read'] = () => ({ ok: true, value: 'a' })
  calls.length = 0
  const body = { hostId: 'a', workspaceId: 'shared-ws', backend: 'harness' }
  assert.deepEqual(await request('/session/create', { ...body, currentSessionId: 'current-blank', preset: 'preset-a' }),
    { ok: true, sessionId: 'current-blank', nativeRouting: true, reusedBlank: true })
  assert.deepEqual(await request('/session/create', { ...body, currentSessionId: 'only-b' }),
    { ok: true, sessionId: 'latest-blank', nativeRouting: true, reusedBlank: true })
  const readsBeforeDisabled = calls.filter(({ endpoint }) => endpoint === 'session/list').length
  assert.deepEqual(await request('/session/create', { ...body, reuseBlank: false, currentSessionId: 'current-blank' }),
    { ok: true, sessionId: 'fresh', nativeRouting: true, reusedBlank: false })
  assert.equal(calls.filter(({ endpoint }) => endpoint === 'session/list').length, readsBeforeDisabled)
  a.handlers['session/create'] = () => ({ ok: true, value: { sessionId: 'remote-selected' } })
  assert.deepEqual(await request('/session/create', body),
    { ok: true, sessionId: 'remote-selected', nativeRouting: true, reusedBlank: false })
  assert.deepEqual(calls.filter(({ endpoint }) => endpoint === 'session/create').map(({ hostId, args }) => [hostId, args.request]), [
    ['a', { workspaceId: 'shared-ws', sessionId: 'current-blank', agentPreset: 'preset-a' }],
    ['a', { workspaceId: 'shared-ws', sessionId: 'latest-blank' }],
    ['a', { workspaceId: 'shared-ws' }],
    ['a', { workspaceId: 'shared-ws', sessionId: 'latest-blank' }],
  ])
  const read = await gw.dispatchRpc('session/read', { args: { request: { sessionId: 'remote-selected' } } })
  assert.equal(read.value, 'a')
  assert.ok(calls.every(({ hostId }) => hostId === 'a'))
  assert.deepEqual(localCalls, [])
})


test('explicit disconnect clears cached pins only for the disconnected host', async () => {
  const { request } = remoteFixture()
  for (const hostId of ['a', 'b']) {
    assert.deepEqual((await request('/connect', { hostId })).state.pinnedSessionIds, ['pinned-' + hostId])
  }
  const disconnected = await request('/disconnect', { hostId: 'a' })
  const { states } = await request('/hosts')
  assert.equal(disconnected.state.phase, 'disconnected')
  assert.equal('pinnedSessionIds' in disconnected.state, false)
  assert.equal('pinnedSessionIds' in states.a, false)
  assert.deepEqual(states.b.pinnedSessionIds, ['pinned-b'])
})

test('an unexpected close omits stale pins from the errored host state', async () => {
  const { request, handles } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  assert.deepEqual((await request('/hosts')).states.a.pinnedSessionIds, ['pinned-a'])
  handles.get('a').close()

  const { states, hosts } = await request('/hosts')
  assert.equal(states.a.phase, 'error')
  assert.equal(states.a.connected, false)
  assert.equal(Object.hasOwn(states.a, 'pinnedSessionIds'), false)
  assert.equal(Object.hasOwn(hosts.find(({ hostId }) => hostId === 'a'), 'pinnedSessionIds'), false)
  assert.deepEqual(states.b.pinnedSessionIds, ['pinned-b'])
})

test('refresh clears unknown pins and distinguishes an explicit empty set', async () => {
  const { request, handles } = remoteFixture()
  const a = handles.get('a')
  const connect = () => request('/connect', { hostId: 'a' })
  assert.deepEqual((await connect()).state.pinnedSessionIds, ['pinned-a'])

  delete a.tree.pinnedSessionIds
  assert.equal('pinnedSessionIds' in (await connect()).state, false)
  const missing = (await request('/hosts')).hosts.find(({ hostId }) => hostId === 'a')
  assert.equal('pinnedSessionIds' in missing, false)

  a.tree.pinnedSessionIds = []
  assert.deepEqual((await connect()).state.pinnedSessionIds, [])
  const empty = (await request('/hosts')).hosts.find(({ hostId }) => hostId === 'a')
  assert.deepEqual(empty.pinnedSessionIds, [])
})


test('Tier 1 write snapshots corroborate missing pins from their own workspace follow', async () => {
  const { request, handles, calls } = remoteFixture()
  const a = handles.get('a')
  a.gateway.open = async (endpoint) => {
    calls.push({ hostId: 'a', endpoint })
    return (async function* () {
      if (endpoint === 'workspace/follow') {
        yield { type: 'baseline', value: { pinnedSessionIds: ['updated-by-follow'] } }
      }
    })()
  }
  await request('/connect', { hostId: 'a' })
  calls.length = 0
  a.handlers.tree = () => {
    delete a.tree.pinnedSessionIds
    return { status: 200, json: a.tree }
  }
  const result = await request('/workspace/archive', { hostId: 'a', projectKey: '/repo/.git' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.pinnedSessionIds, ['updated-by-follow'])
  assert.deepEqual((await request('/hosts')).states.a.pinnedSessionIds, ['updated-by-follow'])
  assert.deepEqual(calls.map(({ hostId, endpoint }) => [hostId, endpoint]), [['a', 'tree'], ['a', 'workspace/follow']])
})


test('older Tier 1 reads pins from its own workspace follow without rebuilding the tree', async () => {
  const { request, handles, calls } = remoteFixture()
  const a = handles.get('a')
  delete a.tree.pinnedSessionIds
  a.gateway.open = async (endpoint, { args }) => {
    calls.push({ hostId: 'a', endpoint, args })
    return (async function* () {
      yield { type: 'baseline', value: { items: [], pinnedSessionIds: ['from-follow'] } }
    })()
  }
  const result = await request('/connect', { hostId: 'a' })
  assert.equal(result.state.tier, 1)
  assert.deepEqual(result.state.pinnedSessionIds, ['from-follow'])
  assert.equal(result.state.projects[0].key, '/repo/.git')
  assert.deepEqual(calls.filter(({ endpoint }) => endpoint !== '$events' && endpoint !== 'session/control')
    .map(({ hostId, endpoint }) => [hostId, endpoint]), [['a', 'tree'], ['a', 'workspace/follow']])
})


test('lost mutation reply refreshes only its live host and never resends the operation', async () => {
  const { request, handles, calls, localCalls } = remoteFixture()
  const a = handles.get('a')
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  a.handlers['workspace/rename'] = () => {
    a.tree.projects[0].worktrees[0].title = 'Server committed'
    throw new Error('remote reply lost')
  }
  calls.length = 0
  const result = await request('/workspace/rename', { hostId: 'a', workspaceId: 'shared-ws', title: 'Server committed' })
  assert.deepEqual(result, { ok: false, error: 'remote reply lost', uncertainOutcome: true })
  const { states } = await request('/hosts')
  assert.equal(states.a.projects[0].worktrees[0].title, 'Server committed')
  assert.equal(states.b.projects[0].worktrees[0].title, 'Main')
  assert.deepEqual(calls.map(({ hostId, endpoint }) => [hostId, endpoint]), [['a', 'workspace/rename'], ['a', 'tree']])
  assert.deepEqual(localCalls, [])
})


test('Tier 1 write marks a missing receipt uncertain while preserving explicit rejection', async () => {
  const { request, handles, calls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  const input = { hostId: 'a', repoPath: '/repo/.git', branch: 'new' }
  const remote = handles.get('a')
  remote.handlers['worktree-create'] = () => ({ status: 504 })
  calls.length = 0
  const lost = await request('/worktree/create', input)
  assert.equal(lost.ok, false)
  assert.equal(lost.uncertainOutcome, true)
  assert.equal(typeof lost.error, 'string')
  assert.deepEqual(calls.map(({ endpoint }) => endpoint), ['worktree-create', 'tree'])

  calls.length = 0
  remote.handlers['worktree-create'] = () => ({ status: 403, json: { ok: false, error: 'permission denied' } })
  assert.deepEqual(await request('/worktree/create', input), { ok: false, error: 'permission denied' })
  assert.deepEqual(calls.map(({ endpoint }) => endpoint), ['worktree-create'])
})

test('Tier 1 JSON gateway failures preserve write uncertainty and explicit 4xx rejection', async (t) => {
  const { request, handles, calls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  const input = { hostId: 'a', repoPath: '/repo/.git', branch: 'new' }
  for (const [status, uncertain] of [[504, true], [502, true], [503, true], [500, true], [400, false], [403, false], [404, false]]) {
    await t.test(String(status), async () => {
      const error = 'upstream reply ' + status
      handles.get('a').handlers['worktree-create'] = () => ({ status, json: { ok: false, error } })
      calls.length = 0
      assert.deepEqual(await request('/worktree/create', input), {
        ok: false, error, ...(uncertain ? { uncertainOutcome: true } : {}),
      })
      assert.deepEqual(calls.map(({ endpoint }) => endpoint), uncertain ? ['worktree-create', 'tree'] : ['worktree-create'])
    })
  }
})

test('workspace registration and preset gateway writes expose transport uncertainty at their HTTP routes', async () => {
  const { request, handles } = remoteFixture()
  const a = handles.get('a')
  a.gateway.invoke = async ({ method }) => {
    assert.equal(method, 'create')
    throw Object.assign(new Error('workspace response timed out'), { code: 'ETIMEDOUT' })
  }
  a.handlers['agentPresets/select'] = () => ({ ok: false, error: { code: 'gateway/transport-closed', message: 'preset response lost' } })
  await request('/connect', { hostId: 'a' })
  const opened = await request('/workspace-open', { hostId: 'a', path: '/feature' })
  const input = { hostId: 'a', workspaceId: 'shared-ws', sessionId: 'shared-session', preset: 'default' }
  const selected = await request('/session/preset', input)
  assert.deepEqual([opened, selected].map(({ ok, error, uncertainOutcome }) => ({ ok, error, uncertainOutcome })), [
    { ok: false, error: 'workspace response timed out', uncertainOutcome: true },
    { ok: false, error: 'preset response lost', uncertainOutcome: true },
  ])
  a.handlers['agentPresets/select'] = () => ({ ok: false, error: { code: 'gateway/forbidden', message: 'permission denied' } })
  assert.equal((await request('/session/preset', input)).uncertainOutcome, undefined)
})

test('a timed-out branch query never reports an uncertain write or triggers reconciliation', async () => {
  const { request, handles, calls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  handles.get('a').handlers['worktree-branches'] = () => ({ status: 504 })
  calls.length = 0
  const result = await request('/worktree/branches', { hostId: 'a', repoPath: '/repo/.git' })
  assert.equal(result.ok, false)
  assert.equal(result.uncertainOutcome, undefined)
  assert.deepEqual(calls.map(({ endpoint }) => endpoint), ['worktree-branches'])
})

test('raw target catalog authorizes a hidden Harness session on its own host', async () => {
  const { request, handles, calls, localCalls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  await request('/connect', { hostId: 'b' })
  handles.get('a').handlers['session/list'] = () => ({ ok: true, value: { items: [{ id: 'hidden', blank: true }] } })
  handles.get('b').handlers['session/list'] = () => ({ ok: true, value: { items: [] } })
  handles.get('a').handlers['session/rename'] = () => ({ ok: true })
  const rename = (hostId) => request('/session/rename', { hostId, sessionId: 'hidden', title: 'New title' })
  calls.length = 0
  assert.equal((await rename('b')).ok, false)
  assert.deepEqual(await rename('a'), { ok: true })
  assert.deepEqual(calls.map(({ hostId, endpoint }) => [hostId, endpoint]), [
    ['b', 'session/list'], ['a', 'session/list'], ['a', 'session/rename'],
  ])
  assert.deepEqual(localCalls, [])
})


test('workspace unarchive accepts both selectors when each belongs to the target archive', async () => {
  const { request, handles, calls } = remoteFixture()
  const a = handles.get('a')
  a.tree.archivedProjects.push({ key: 'second-a', path: '/second-a' })
  await request('/connect', { hostId: 'a' })
  a.handlers.tree = (payload) => {
    assert.deepEqual(payload, { unarchiveProjectKey: 'archived-a', unarchivePath: '/second-a' })
    a.tree.archivedProjects = []
    return { status: 200, json: a.tree }
  }
  calls.length = 0
  assert.deepEqual((await request('/workspace/unarchive', { hostId: 'a', projectKey: 'archived-a', path: '/second-a' })).archivedProjects, [])
  assert.equal(calls.length, 1)
})


test('a delayed tree refresh cannot overwrite the title from a later successful mutation', async () => {
  const { request, handles } = remoteFixture()
  const a = handles.get('a')
  await request('/connect', { hostId: 'a' })
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  a.handlers.tree = async () => {
    const stale = structuredClone(a.tree)
    started.resolve()
    await release.promise
    return { status: 200, json: stale }
  }
  a.handlers['session/rename'] = () => ({ ok: true })
  const refreshing = request('/connect', { hostId: 'a' })
  await started.promise
  try {
    assert.deepEqual(await request('/session/rename', { hostId: 'a', sessionId: 'shared-session', title: 'New title' }), { ok: true })
  } finally {
    release.resolve()
    await refreshing
  }
  const { states } = await request('/hosts')
  assert.equal(states.a.projects[0].worktrees[0].sessions[0].title, 'New title')
})

test('HTTP fork reports unsuccessful binding when the native gateway is unavailable', async () => {
  const { request, handles, calls, localCalls } = remoteFixture({ nativeRouting: false })
  await request('/connect', { hostId: 'a' })
  handles.get('a').handlers['session/fork'] = () => ({ ok: true, value: { sessionId: 'child-a' } })
  calls.length = 0
  assert.deepEqual(await request('/session/fork', { hostId: 'a', sessionId: 'shared-session' }), {
    ok: true, sessionId: 'child-a', nativeRouting: false, bindingError: '无法绑定分叉会话的原生路由',
  })
  assert.deepEqual(calls.map(({ hostId, endpoint }) => [hostId, endpoint]), [['a', 'session/fork'], ['a', 'tree']])
  assert.deepEqual(localCalls, [])
})


test('invalid dispatch receipts cannot rename a session in the local snapshot', async (t) => {
  const { request, handles } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  const cases = [
    ['missing success marker', { value: { title: 'Attempted' } }, undefined, true],
    ['explicit error', { error: { message: 'rename denied' } }, 'rename denied', undefined],
    ['failed status', { status: 503, message: 'upstream disconnected' }, 'upstream disconnected', true],
    ['success marker with error', { ok: true, error: 'rename rejected' }, 'rename rejected', undefined],
    ['success marker with failed status', { ok: true, status: 403, message: 'rename forbidden' }, 'rename forbidden', undefined],
  ]
  for (const [name, receipt, error, uncertainOutcome] of cases) {
    await t.test(name, async () => {
      handles.get('a').handlers['session/rename'] = () => receipt
      const result = await request('/session/rename', { hostId: 'a', sessionId: 'shared-session', title: 'Attempted' })
      assert.equal(result.ok, false)
      if (error !== undefined) assert.equal(result.error, error)
      assert.equal(result.uncertainOutcome, uncertainOutcome)
      assert.equal((await request('/hosts')).states.a.projects[0].worktrees[0].sessions[0].title, 'a')
    })
  }
})

test('nested gateway rejection leaves the target snapshot unchanged', async () => {
  const { request, handles } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  handles.get('a').handlers['session/rename'] = () => ({ ok: true, value: { ok: false, error: { message: 'rename rejected remotely' } } })
  assert.deepEqual(await request('/session/rename', { hostId: 'a', sessionId: 'shared-session', title: 'Attempted' }),
    { ok: false, error: 'rename rejected remotely' })
  assert.equal((await request('/hosts')).states.a.projects[0].worktrees[0].sessions[0].title, 'a')
})


test('action routes only accept POST even when a GET carries a valid target body', async () => {
  const { request, handles, calls } = remoteFixture()
  await request('/connect', { hostId: 'a' })
  handles.get('a').handlers['session/rename'] = () => ({ ok: true })
  calls.length = 0
  const result = await request('/session/rename', { hostId: 'a', sessionId: 'shared-session', title: 'GET' }, { method: 'GET', status: 405 })
  assert.equal(result.ok, false)
  assert.deepEqual(calls, [])
})
