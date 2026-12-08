import assert from 'node:assert/strict'
import test from 'node:test'
import { createT, en } from '../lib/locales.js'

import {
  applyRemoteLiveSessions,
  createRemoteSessionProjector,
  createRemoteViewStore,
  DEFAULT_NEW_REMOTE_SESSION_TITLE,
  doesRemoteSessionNeedInput,
  filterRemoteProjects,
  filterRemoteWorkspaces,
  findRemoteHostForSession,
  insertOptimisticRemoteSession,
  isRemoteSessionRunning,
  loadPinnedRemoteHosts,
  parseRemoteSessionRecords,
  pinRemoteHost,
  remoteSessionNeedsSync,
  remoteSessionRunning,
  resolveRemoteSessionDisplayTitle,
  savePinnedRemoteHosts,
  togglePinnedHostCollapsed,
  togglePinnedHostNonHarness,
  unpinRemoteHost,
  visibleRemoteSessions,
} from '../lib/ds-remote-model.js'

test('remote menu exposes host-scoped actions by row, backend and negotiated tier', async () => {
  const { buildRemoteMenuItems } = await import('../lib/ds-remote-model.js')
  const actions = Object.fromEntries(['workspaceRename', 'workspaceArchive', 'worktreeBranches', 'worktreeCreate', 'worktreeRemove', 'sessionPin', 'sessionRename', 'sessionFork', 'sessionArchive', 'sessionCreate', 'acpSessionCreate'].map(key => [key, true]))
  const ids = (kind, target, connected = true, tier = 1) =>
    buildRemoteMenuItems({ hostId: 'mbp', kind, backend: 'harness', ...target }, { connected, tier, actions }, key => key).map(item => item.id)
  assert.deepEqual(ids('host', { canSwitch: true }), ['disconnect', 'refresh', 'toggleBackends', 'switchFull', 'unpinHost'])
  assert.deepEqual(ids('host', { canSwitch: true }, false), ['connect', 'toggleBackends', 'switchFull', 'unpinHost'])
  assert.deepEqual(ids('project', { projectKey: 'git', path: '/repo' }), ['copyPath', 'worktreeCreate', 'workspaceArchive'])
  assert.deepEqual(ids('project', { projectKey: 'git', path: '/repo', workspaceId: 'ws-main' }), ['copyPath', 'worktreeCreate', 'workspaceRename', 'workspaceArchive'])
  assert.deepEqual(ids('project', { projectKey: 'git', path: '/repo', workspaceId: 'ws-main' }, true, 2), ['copyPath', 'workspaceRename'])
  assert.deepEqual(ids('project', { projectKey: 'git', path: '/repo' }, true, 2), ['copyPath'])
  assert.deepEqual(ids('worktree', { workspaceId: 'ws', path: '/repo/wt' }), ['sessionCreate', 'copyPath', 'workspaceRename', 'worktreeRemove'])
  assert.deepEqual(ids('worktree', { workspaceId: 'ws', path: '/repo', isMain: true }), ['sessionCreate', 'copyPath', 'workspaceRename'])
  assert.deepEqual(ids('worktree', { path: '/repo/wt' }), ['sessionCreate', 'copyPath'])
  assert.deepEqual(ids('workspace', { workspaceId: 'ws', path: '/ws', projectKey: 'ws:ws' }), ['sessionCreate', 'copyPath', 'workspaceRename', 'workspaceArchive'])
  assert.deepEqual(ids('workspace', { backend: 'acp', workspaceId: 'ws', path: '/ws' }), ['sessionCreate', 'copyPath'])
  assert.deepEqual(ids('workspace', { backend: 'codex', workspaceId: 'ws', path: '/ws' }), ['copyPath'])
  assert.deepEqual(ids('session', { sessionId: 's' }), ['sessionPin', 'sessionRename', 'sessionFork', 'copySessionId', 'sessionArchive'])
  assert.deepEqual(ids('session', { sessionId: 's', pinned: true })[0], 'sessionUnpin')
  assert.deepEqual(ids('session', { sessionId: 's', backend: 'acp' }), ['copySessionId'])
  assert.deepEqual(ids('session', { sessionId: 's' }, false), ['copySessionId'])
  assert.deepEqual(buildRemoteMenuItems({ kind: 'project', hostId: 'mbp', projectKey: 'git', path: '/repo' }, { connected: true, tier: 1, actions: { worktreeCreate: true } }, key => key).map(item => item.id), ['copyPath'])
})

test('T-34 remote session menu uses the native Chinese labels', async () => {
  const { buildRemoteMenuItems } = await import('../lib/ds-remote-model.js')
  const target = { hostId: 'mbp', kind: 'session', backend: 'harness', sessionId: 's', title: 'Conversation' }
  const actions = { sessionRename: true, sessionFork: true, sessionArchive: true }
  const labels = t => Object.fromEntries(buildRemoteMenuItems(target, { connected: true, tier: 1, actions }, t)
    .filter(({ id }) => Object.hasOwn(actions, id)).map(({ id, label }) => [id, label]))
  assert.deepEqual(labels(createT()), {
    sessionRename: '重命名', sessionFork: '分叉会话', sessionArchive: '归档会话',
  })
  assert.deepEqual(labels(createT(en)), {
    sessionRename: 'Rename session', sessionFork: 'Fork session', sessionArchive: 'Archive',
  })
})

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  }
}

test('remote UI persistence isolates hosts and backends and survives invalid storage', async () => {
  const { createRemoteUiStorage, REMOTE_UI_KEY } = await import('../lib/ds-remote-model.js')
  const storage = createMemoryStorage()
  storage.setItem(REMOTE_UI_KEY, JSON.stringify({ version: 1, hosts: {
    a: { connectionIntent: 'disconnect', collapsed: true, backends: {
      harness: { nodes: { same: { collapsed: true, expandLevel: -1 } } },
      acp: { nodes: { same: { collapsed: false, expandLevel: 2 } } },
    } },
    b: { connectionIntent: 'connect', backends: { harness: { nodes: { same: { expandLevel: 3 } } } } },
    invalid: [],
  } }))
  const store = createRemoteUiStorage(storage)
  assert.deepEqual(store.read(), { version: 1, hosts: {
    a: { connectionIntent: 'disconnect', collapsed: true, backends: {
      harness: { nodes: { same: { collapsed: true } } },
      acp: { nodes: { same: { collapsed: false, expandLevel: 2 } } },
    } },
    b: { connectionIntent: 'connect', backends: { harness: { nodes: { same: { expandLevel: 3 } } } } },
  } })
  store.updateHost('c', () => ({ connectionIntent: 'disconnect' }))
  assert.equal(createRemoteUiStorage(storage).read().hosts.c.connectionIntent, 'disconnect')
  storage.setItem(REMOTE_UI_KEY, '{broken')
  assert.deepEqual(createRemoteUiStorage(storage).read().hosts, {})
  storage.setItem(REMOTE_UI_KEY, JSON.stringify({version: 2, hosts: {a: {collapsed: false}}}))
  assert.deepEqual(createRemoteUiStorage(storage).read().hosts, {})
  const unavailable = createRemoteUiStorage({ getItem() { throw Error('denied') }, setItem() { throw Error('quota') } })
  unavailable.updateHost('a', () => ({ connectionIntent: 'disconnect' }))
  assert.equal(unavailable.read().hosts.a.connectionIntent, 'disconnect')
})

test('remote tree projects explicit session states and sorts before pagination', () => {
  const row = (sessionId, updatedAt, extra = {}) => ({ sessionId, updatedAt, running: false, blank: false, ...extra })
  const projects = [{ key: 'repo', isGit: true, title: 'Repo', worktrees: [
    { path: '/repo', sessions: [row('newest', 50), row('running', 20, { running: true }),
      row('old-pinned', 10, { completed: true }), row('running-later', 30, { running: true, pendingInteraction: 'approval' }),
      row('tie', 50), row('missing-time', undefined), row('second-pin', 40, { pinned: true, runningSubagents: 2 })] },
    { path: '/repo/wt', sessions: [row('child', 60, { parentSessionId: 'session-running', origin: 'subagent', running: true }),
      row('grandchild', 70, { parentSessionId: 'child', origin: 'subagent', running: true }), row('idle-child', 80, { parentSessionId: 'running', origin: 'subagent' })] },
  ], history: [], flatSessions: [] }]
  const rows = filterRemoteProjects(projects, '', [], undefined, { pinnedSessionIds: ['session-old-pinned'] })[0].worktrees[0].sessions
  assert.deepEqual(visibleRemoteSessions(rows, 0).visible.map(s => s.sessionId), ['second-pin', 'old-pinned', 'running-later', 'running', 'newest'])
  assert.deepEqual(rows.slice(5).map(s => s.sessionId), ['tie', 'missing-time'])
  assert.equal(rows[3].runningSubagents, 2)
  assert.equal(rows[0].runningSubagents, 2)
  assert.equal(rows[1].pinned, true)
  assert.equal(rows[1].completed, true)
  assert.equal(rows[2].pendingInteraction, 'approval')
  assert.equal(rows[3].completed, undefined)
  const separateHost = filterRemoteProjects([{ ...projects[0], worktrees: [projects[0].worktrees[0]] }], '')[0]
  assert.equal(separateHost.worktrees[0].sessions.find(s => s.sessionId === 'running').runningSubagents, undefined)
})

test('ds-remote-model: 固定远程主机持久化增删改与容错', () => {
  const storage = createMemoryStorage()
  assert.deepEqual(loadPinnedRemoteHosts(storage), [])

  let list = pinRemoteHost([], { hostId: 'h1', name: 'MBP14', platform: 'darwin' })
  assert.equal(list.length, 1)
  assert.equal(list[0].collapsed, true)
  assert.equal(list[0].includeNonHarness, false)

  // 重复固定更新元信息而不重复新增
  list = pinRemoteHost(list, { hostId: 'h1', name: 'MBP14-New', platform: 'darwin' })
  assert.equal(list.length, 1)
  assert.equal(list[0].name, 'MBP14-New')

  list = togglePinnedHostCollapsed(list, 'h1')
  assert.equal(list[0].collapsed, false)

  list = togglePinnedHostNonHarness(list, 'h1')
  assert.equal(list[0].includeNonHarness, true)

  savePinnedRemoteHosts(storage, list)
  const reloaded = loadPinnedRemoteHosts(storage)
  assert.deepEqual(reloaded, list)

  list = unpinRemoteHost(list, 'h1')
  assert.equal(list.length, 0)

  // 坏 JSON 容错
  storage.setItem('dsh-worktree-groups:ds-remote-hosts:v1', '{bad json')
  assert.deepEqual(loadPinnedRemoteHosts(storage), [])
})

test('ds-remote-model: 工作区按后端与搜索词过滤', () => {
  const workspaces = [
    { backend: 'harness', workspaceId: 'w1', path: '/Users/dev/alpha', title: 'alpha' },
    { backend: 'codex', workspaceId: 'w2', path: '/Users/dev/beta', title: 'beta' },
    { backend: 'claude', workspaceId: 'w3', path: '/Users/dev/gamma', title: 'gamma' },
  ]
  const sessionsByKey = {
    'harness:w1': [{ sessionId: 's1', title: 'Fix login bug', updatedAt: 100 }],
    'codex:w2': [{ sessionId: 's2', title: 'Refactor parser', updatedAt: 200 }],
  }

  // 默认只保留 harness
  const defaultFiltered = filterRemoteWorkspaces(workspaces, false, '', sessionsByKey)
  assert.deepEqual(
    defaultFiltered.map((w) => w.workspaceId),
    ['w1'],
  )

  // 开启非 harness 后全部可见
  const allFiltered = filterRemoteWorkspaces(workspaces, true, '', sessionsByKey)
  assert.equal(allFiltered.length, 3)

  // 搜索命中会话标题
  const bySession = filterRemoteWorkspaces(workspaces, true, 'parser', sessionsByKey)
  assert.deepEqual(
    bySession.map((w) => w.workspaceId),
    ['w2'],
  )

  // 搜索命中工作区名
  const byWorkspace = filterRemoteWorkspaces(workspaces, true, 'GAMMA', sessionsByKey)
  assert.deepEqual(
    byWorkspace.map((w) => w.workspaceId),
    ['w3'],
  )
})

test('ds-remote-model: 渐进式展开遵循 5 / +5 / +10 规律', () => {
  const sessions = Array.from({ length: 22 }, (_, i) => ({
    sessionId: `s-${i}`,
    title: `Session ${i}`,
    updatedAt: 1000 - i,
  }))
  const step0 = visibleRemoteSessions(sessions, 0)
  assert.equal(step0.visible.length, 5)
  assert.equal(step0.hiddenCount, 17)
  assert.equal(step0.nextBatchCount, 5)

  const step1 = visibleRemoteSessions(sessions, 1)
  assert.equal(step1.visible.length, 10)
  assert.equal(step1.hiddenCount, 12)
  assert.equal(step1.nextBatchCount, 10)

  const step2 = visibleRemoteSessions(sessions, 2)
  assert.equal(step2.visible.length, 20)
  assert.equal(step2.hiddenCount, 2)
  assert.equal(step2.nextBatchCount, 2)

  const step3 = visibleRemoteSessions(sessions, 3)
  assert.equal(step3.visible.length, 22)
  assert.equal(step3.hiddenCount, 0)
  assert.equal(step3.expandedAll, true)
})

test('ds-remote-model: 解析远端会话历史记录、运行态与审批等待态', () => {
  const records = [
    {
      type: 'event',
      event: { seq: 1, type: 'user_message', content: '请帮我修一下测试' },
    },
    {
      type: 'event',
      event: {
        seq: 2,
        type: 'assistant_message',
        parts: [{ type: 'text', text: '好的，我先看一下报错。' }],
      },
    },
    {
      type: 'event',
      event: { seq: 3, type: 'tool_call', name: 'bash', input: { command: 'npm test' } },
    },
    {
      type: 'event',
      event: { seq: 4, type: 'approval_request', message: '允许执行 rm -rf 吗？' },
    },
  ]

  const parsed = parseRemoteSessionRecords(records)
  assert.equal(parsed.length, 4)
  assert.equal(parsed[0].role, 'user')
  assert.equal(parsed[0].text, '请帮我修一下测试')
  assert.equal(parsed[1].role, 'assistant')
  assert.equal(parsed[1].text, '好的，我先看一下报错。')
  assert.equal(parsed[2].role, 'tool')
  assert.equal(parsed[2].toolName, 'bash')

  assert.equal(isRemoteSessionRunning('running'), true)
  assert.equal(isRemoteSessionRunning({ state: 'running' }), true)
  assert.equal(isRemoteSessionRunning('idle'), false)

  assert.equal(doesRemoteSessionNeedInput('needs_user_input', []), true)
  assert.equal(doesRemoteSessionNeedInput({ state: 'needs_user_input' }, []), true)
  assert.equal(doesRemoteSessionNeedInput('idle', records), false)
  assert.equal(doesRemoteSessionNeedInput('running', records), true)
})

test('ds-remote-model: RemoteViewStore 订阅与状态切换', () => {
  const store = createRemoteViewStore()
  let notified = 0
  const unsub = store.subscribe(() => {
    notified += 1
  })
  assert.equal(store.getActive(), null)

  store.setActive({
    hostId: 'h1',
    hostName: 'MBP14',
    backend: 'harness',
    workspaceId: 'w1',
    workspaceTitle: 'app',
    workspacePath: '/Users/dev/app',
    sessionId: 's1',
    sessionTitle: 'Fix bug',
  })
  assert.equal(notified, 1)
  assert.equal(store.getActive()?.sessionId, 's1')

  store.setActive(null)
  assert.equal(notified, 2)
  assert.equal(store.getActive(), null)
  unsub()
})

test('ds-remote-model: filterRemoteProjects 支持按项目/worktree/会话过滤并剔除归档与子代理会话', () => {
  const projects = [
    {
      key: '/Users/mbp/app/.git',
      isGit: true,
      title: 'app',
      mainPath: '/Users/mbp/app',
      worktrees: [
        {
          path: '/Users/mbp/app',
          branch: 'main',
          isMain: true,
          exists: true,
          workspaceId: 'ws-main',
          title: 'main',
          sessions: [
            { sessionId: 's-1', title: 'Fix auth', updatedAt: 200, lastActivityAt: 200, running: false, blank: false },
            { sessionId: 's-arch', title: 'Old', updatedAt: 100, lastActivityAt: 100, running: false, blank: false },
            { sessionId: 's-sub', title: 'Sub', updatedAt: 150, lastActivityAt: 150, running: false, blank: false, parentSessionId: 's-1', origin: 'subagent' },
            { sessionId: 's-blank', title: '', updatedAt: 180, lastActivityAt: 180, running: false, blank: true },
          ],
        },
        {
          path: '/Users/mbp/app-ohos',
          branch: 'feature/ohos',
          isMain: false,
          exists: true,
          workspaceId: 'ws-ohos',
          title: 'feature/ohos',
          sessions: [
            { sessionId: 's-2', title: 'Harmony build', updatedAt: 300, lastActivityAt: 300, running: true, blank: false },
          ],
        },
      ],
      history: [
        { sessionId: 's-hist', title: 'Closed wt chat', updatedAt: 50, lastActivityAt: 50, running: false, blank: false },
      ],
      flatSessions: [],
    },
  ]

  const all = filterRemoteProjects(projects, '', ['s-arch'])
  assert.equal(all.length, 1)
  assert.deepEqual(
    all[0].worktrees[0].sessions.map((s) => s.sessionId),
    ['s-1'],
  )
  assert.equal(all[0].history.length, 1)

  const matched = filterRemoteProjects(projects, 'ohos', ['s-arch'])
  assert.equal(matched.length, 1)
  assert.equal(matched[0].worktrees.length, 1)
  assert.equal(matched[0].worktrees[0].branch, 'feature/ohos')
  assert.equal(matched[0].history.length, 0)

  const miss = filterRemoteProjects(projects, 'not-exist', ['s-arch'])
  assert.equal(miss.length, 0)
})

test('opening without a timestamp does not invent activity', () => {
  let state = { ids: [], byId: {} }
  const svc = { list: { getSnapshot: () => state, set: next => { state = next } } }
  const projector = createRemoteSessionProjector()
  projector.prepareForNativeOpen(svc, 'old', { title: 'Old' })
  assert.equal(state.byId.old.updatedAt, undefined)
  projector.dispose()
})

test('opening and live projection retain ordering and trusted timestamps', async () => {
  const { sortRemoteSessions } = await import('../lib/ds-remote-model.js')
  let state = { ids: [], byId: {} }
  const scopes = new Map([['old', { retention: { retainedBy: { mainView: 1 } } }]])
  const svc = { scopes, list: { getSnapshot: () => state, set: next => { state = next } }, projectList() { state = { ids: [], byId: {} } } }
  const projector = createRemoteSessionProjector()
  const rows = [{ sessionId: 'old', updatedAt: 10, lastActivityAt: 12, running: false }, { sessionId: 'new', updatedAt: 20, running: false }]
  projector.prepareForNativeOpen(svc, 'old', { updatedAt: 10 })
  const patched = applyRemoteLiveSessions([], rows, state.byId).ungrouped
  assert.equal(patched[0].updatedAt, 10)
  assert.equal(patched[0].lastActivityAt, 12)
  assert.deepEqual(sortRemoteSessions(patched).map(r => r.sessionId), ['new', 'old'])
  state.byId.old.updatedAt = 30
  projector.prepareForNativeOpen(svc, 'old', { updatedAt: 10 })
  svc.projectList()
  assert.equal(state.byId.old.updatedAt, 30)
  projector.dispose()
})

for (const [initial, next] of [[false, true], [true, false]]) {
  test('reopening without scope synchronizes running ' + initial + ' → ' + next, () => {
    let state = { ids: [], byId: {} }
    const svc = { scopes: new Map(), list: { getSnapshot: () => state, set: value => { state = value } } }
    const projector = createRemoteSessionProjector()
    projector.prepareForNativeOpen(svc, 'remote', { running: initial, updatedAt: 10 })
    projector.prepareForNativeOpen(svc, 'remote', { running: next, updatedAt: 20 })
    assert.equal(state.byId.remote.running, next)
    assert.equal(state.byId.remote.updatedAt, 20)
    assert.equal(applyRemoteLiveSessions([], [{ sessionId: 'remote', running: next }], state.byId).ungrouped[0].running, next)
    const row = state.byId.remote
    projector.prepareForNativeOpen(svc, 'remote', { running: next, updatedAt: 20 })
    assert.equal(state.byId.remote, row)
    projector.dispose()
  })
}

test('reopening honors the live scope over stale running input', () => {
  let state = { ids: [], byId: {} }
  const scopes = new Map()
  const svc = { scopes, list: { getSnapshot: () => state, set: value => { state = value } } }
  const projector = createRemoteSessionProjector()
  projector.prepareForNativeOpen(svc, 'remote', { running: false })
  scopes.set('remote', { session: { getSnapshot: () => ({ running: true, blank: false }) } })
  projector.prepareForNativeOpen(svc, 'remote', { running: false })
  assert.equal(state.byId.remote.running, true)
  assert.equal(applyRemoteLiveSessions([], [{ sessionId: 'remote', running: true }], state.byId).ungrouped[0].running, true)
  projector.dispose()
})

for (const initial of [false, true]) {
  test('remote refresh wins over a projection without a scope: ' + initial, () => {
    let state = { ids: [], byId: {} }
    const svc = { scopes: new Map(), list: { getSnapshot: () => state, set: value => { state = value } } }
    const projector = createRemoteSessionProjector()
    try {
      projector.prepareForNativeOpen(svc, 'remote', { running: initial })
      assert.equal(state.byId.remote.runningAuthoritative, false)
      assert.equal(applyRemoteLiveSessions([], [{ sessionId: 'remote', running: !initial }], state.byId).ungrouped[0].running, !initial)
    } finally { projector.dispose() }
  })
}

test('scope readiness changes authority even when running is unchanged', () => {
  let state = { ids: [], byId: {} }
  let running = false
  const scopes = new Map()
  const svc = { scopes, list: { getSnapshot: () => state, set: value => { state = value } }, projectList() {} }
  const projector = createRemoteSessionProjector()
  try {
    projector.prepareForNativeOpen(svc, 'remote', { running: false })
    scopes.set('remote', { session: { getSnapshot: () => ({ running, blank: false }) } })
    svc.projectList()
    assert.equal(state.byId.remote.runningAuthoritative, true)
    assert.equal(applyRemoteLiveSessions([], [{ sessionId: 'remote', running: true }], state.byId).ungrouped[0].running, false)
    running = true
    svc.projectList()
    assert.equal(applyRemoteLiveSessions([], [{ sessionId: 'remote', running: false }], state.byId).ungrouped[0].running, true)
    scopes.get('remote').session.getSnapshot = () => undefined
    projector.prepareForNativeOpen(svc, 'remote', { running: true })
    assert.equal(state.byId.remote.runningAuthoritative, false)
  } finally { projector.dispose() }
})

test('live timestamps merge only finite values and never go backwards', () => {
  const rows = [{ sessionId: 'missing', running: false }, { sessionId: 'old', updatedAt: 20, lastActivityAt: 25, running: false }]
  let result = applyRemoteLiveSessions([], rows, { missing: { updatedAt: 10 }, old: { updatedAt: NaN, running: true } }).ungrouped
  assert.equal(result[0].updatedAt, 10)
  assert.equal(result[1].updatedAt, 20)
  assert.equal(result[1].lastActivityAt, 25)
  result = applyRemoteLiveSessions([], result, { old: { updatedAt: 15 } }).ungrouped
  assert.equal(result[1].updatedAt, 20)
  assert.equal(result[1].lastActivityAt, 25)
})

test('live time combinations retain finite maximum or preserve invalid tree values', () => {
  const values = [0, -1, NaN, Infinity, -Infinity, undefined]
  for (const tree of values) for (const live of values) {
    const rows = [{ sessionId: 'x', updatedAt: tree, lastActivityAt: tree, running: false }]
    const row = applyRemoteLiveSessions([], rows, { x: { updatedAt: live } }).ungrouped[0]
    const expected = Number.isFinite(live) ? (Number.isFinite(tree) ? Math.max(tree, live) : live) : tree
    assert.ok(Object.is(row.updatedAt, expected), 'tree=' + String(tree) + ' live=' + String(live))
  }
})

test('unchanged NaN timestamps retain identity when live timestamp is invalid', () => {
  const rows = [{ sessionId: 'nan', updatedAt: NaN, lastActivityAt: NaN, running: false }]
  const result = applyRemoteLiveSessions([], rows, { nan: { updatedAt: NaN } })
  assert.equal(result.ungrouped, rows)
})

test('ds-remote-model: RemoteSessionProjector 仅注入 byId 不污染 ids，并在 projectList 重建时保留已 retain 的远端会话', () => {
  let state = {
    ids: ['local-1'],
    byId: {
      'local-1': { id: 'local-1', displayTitle: 'Local 1', retainedBy: { mainView: 1 }, blank: false },
    },
    phase: 'ready',
    projectionsBySession: {},
  }
  const scopes = new Map()
  const blankCalls = []
  const sessionSvc = {
    list: {
      getSnapshot: () => state,
      set: (next) => {
        state = next
      },
    },
    manager: {
      get: (id) => ({
        handleBlank: (b) => blankCalls.push([id, b]),
        getSnapshot: () => ({ running: false, blank: false }),
      }),
      projectionValues: () => undefined,
    },
    scopes,
    retentionSnapshot: (id) => scopes.get(id)?.retention ?? { retainedBy: {} },
    projectList() {
      state = {
        ids: ['local-1'],
        byId: {
          'local-1': { id: 'local-1', displayTitle: 'Local 1', retainedBy: {}, blank: false },
        },
        phase: 'ready',
        projectionsBySession: {},
      }
    },
  }

  const projector = createRemoteSessionProjector()
  projector.prepareForNativeOpen(sessionSvc, 'session-remote-1', {
    title: '飞书表格填写子域名样式',
    cwd: '/Users/anker/Documents/Project/Mega/ESIotKit',
    updatedAt: 12345,
  })

  // 1. 不污染本地 ids，仅注入 byId
  assert.deepEqual(state.ids, ['local-1'])
  assert.equal(state.byId['session-remote-1']?.displayTitle, '飞书表格填写子域名样式')
  assert.equal(state.byId['session-remote-1']?.cwd, '/Users/anker/Documents/Project/Mega/ESIotKit')
  assert.equal(state.byId['session-remote-1']?.blank, false)
  assert.deepEqual(blankCalls, [['session-remote-1', false]])

  // 2. 模拟 mainView retain 后，即使宿主触发 projectList() 重建列表，远端会话仍保留在 byId 中（供 publishMain 找到）
  scopes.set('session-remote-1', {
    retention: { retainedBy: { mainView: 1 } },
    session: { getSnapshot: () => ({ running: true, blank: false }) },
  })
  sessionSvc.projectList()
  assert.deepEqual(state.ids, ['local-1'])
  assert.equal(state.byId['session-remote-1']?.retainedBy?.mainView, 1)
  assert.equal(state.byId['session-remote-1']?.running, true)

  // 3. 切回本地会话并释放远端 scope 后，projectList() 不再保留该远端会话
  scopes.delete('session-remote-1')
  sessionSvc.projectList()
  assert.equal(state.byId['session-remote-1'], undefined)

  // 4. dispose 恢复原始 projectList
  projector.dispose()
})

test('ds-remote-model: attachModelDirectories 为远端会话替换按 hostId 隔离的远端模型目录，不影响本地会话', async () => {
  const localCatalog = { id: 'local-catalog' }
  const capturedCatalogs = new Map()
  const modelDirs = {
    catalog: localCatalog,
    directoryFor(sessionId) {
      capturedCatalogs.set(sessionId, this.catalog)
      return { sessionId, catalog: this.catalog }
    },
  }
  const origDirFor = modelDirs.directoryFor
  const fetchedHosts = []
  const projector = createRemoteSessionProjector()
  projector.attachModelDirectories(modelDirs, async (hostId) => {
    fetchedHosts.push(hostId)
    return {
      groups: [
        {
          id: 'remote-provider',
          models: [{ id: 'remote-model-1', reasoning: { defaultEffort: 'high' } }],
        },
      ],
    }
  })

  // 注册远端会话
  projector.prepareForNativeOpen({}, 'session-remote-2', { hostId: 'host-mbp14', title: 'Remote' })

  // 1. 本地会话仍使用本地 catalog
  modelDirs.directoryFor('session-local-1')
  assert.equal(capturedCatalogs.get('session-local-1'), localCatalog)

  // 2. 远端会话使用远端 catalog，且调用结束后 modelDirs.catalog 自动恢复为 localCatalog
  const remoteDir = modelDirs.directoryFor('session-remote-2')
  assert.notEqual(remoteDir.catalog, localCatalog)
  assert.equal(modelDirs.catalog, localCatalog)

  // 3. 远端 catalog 加载后可解析 groups 与 reasoningFor
  const value = await remoteDir.catalog.load()
  assert.equal(value.groups[0].id, 'remote-provider')
  assert.deepEqual(remoteDir.catalog.reasoningFor({ provider: 'remote-provider', model: 'remote-model-1' }), {
    defaultEffort: 'high',
  })
  assert.equal(remoteDir.catalog.store.getSnapshot().status, 'ready')
  assert.deepEqual(fetchedHosts, ['host-mbp14'])

  // 4. dispose 恢复原始 directoryFor
  projector.dispose()
  assert.equal(modelDirs.directoryFor, origDirFor)
})

test('ds-remote-model: filterRemoteProjects 保留当前激活的新建 blank 会话并隐藏其他空白会话', () => {
  const projects = [
    {
      key: '/repo/.git',
      isGit: true,
      title: 'ESIotKit',
      mainPath: '/repo',
      worktrees: [
        {
          path: '/repo',
          branch: 'develop',
          isMain: true,
          exists: true,
          workspaceId: 'ws-1',
          title: 'develop',
          sessions: [
            { sessionId: 'session-active-blank', updatedAt: 300, lastActivityAt: 300, running: false, blank: true },
            { sessionId: 'session-other-blank', updatedAt: 250, lastActivityAt: 250, running: false, blank: true },
            { sessionId: 'session-normal', updatedAt: 200, lastActivityAt: 200, running: false, blank: false, title: 'Normal' },
          ],
        },
      ],
      history: [],
      flatSessions: [],
    },
  ]

  const filtered = filterRemoteProjects(projects, '', [], 'session-active-blank')
  assert.deepEqual(
    filtered[0].worktrees[0].sessions.map((s) => s.sessionId),
    ['session-active-blank', 'session-normal'],
  )

  // 无前缀的 bare id 也应匹配
  const filteredBare = filterRemoteProjects(projects, '', [], 'active-blank')
  assert.deepEqual(
    filteredBare[0].worktrees[0].sessions.map((s) => s.sessionId),
    ['session-active-blank', 'session-normal'],
  )
})

test('ds-remote-model: insertOptimisticRemoteSession 立即将新建会话插入对应 worktree 或非 git 项目顶部且不重复', () => {
  const projects = [
    {
      key: '/repo/.git',
      isGit: true,
      title: 'ESIotKit',
      mainPath: '/repo',
      worktrees: [
        {
          path: '/repo',
          branch: 'develop',
          isMain: true,
          exists: true,
          workspaceId: 'ws-1',
          title: 'develop',
          sessions: [{ sessionId: 'session-old', updatedAt: 100, lastActivityAt: 100, running: false, blank: false, title: 'Old' }],
        },
      ],
      history: [],
      flatSessions: [],
    },
    {
      key: 'ws:ws-flat',
      isGit: false,
      title: 'AnyWork',
      mainPath: '/flat',
      worktrees: [],
      history: [],
      flatSessions: [],
    },
  ]

  const updated = insertOptimisticRemoteSession(projects, {
    workspaceId: 'ws-1',
    path: '/repo',
    sessionId: 'session-new-1',
    title: '新远端会话',
    now: 500,
  })
  assert.deepEqual(
    updated[0].worktrees[0].sessions.map((s) => s.sessionId),
    ['session-new-1', 'session-old'],
  )
  assert.equal(updated[0].worktrees[0].sessions[0].blank, true)

  const unknown = insertOptimisticRemoteSession(projects, { workspaceId: 'ws-1', path: '/repo', sessionId: 'reused' })
  assert.equal(unknown[0].worktrees[0].sessions[0].updatedAt, undefined)
  assert.equal(unknown[0].worktrees[0].sessions[0].lastActivityAt, undefined)

  // 重复插入同一 sessionId 不重复追加
  const deduped = insertOptimisticRemoteSession(updated, {
    workspaceId: 'ws-1',
    path: '/repo',
    sessionId: 'session-new-1',
    title: '新远端会话',
    now: 600,
  })
  assert.equal(deduped[0].worktrees[0].sessions.length, 2)

  // 非 git 项目写入 flatSessions
  const flatUpdated = insertOptimisticRemoteSession(updated, {
    workspaceId: 'ws-flat',
    path: '/flat',
    sessionId: 'session-flat-1',
    title: '新远端会话',
    now: 700,
  })
  assert.deepEqual(
    flatUpdated[1].flatSessions.map((s) => s.sessionId),
    ['session-flat-1'],
  )
})

test('ds-remote-model: prepareForNativeOpen 透传 blank:true 支持新建空白远端会话选预设，且随快照转非空白', () => {
  let state = {
    ids: ['local-1'],
    byId: { 'local-1': { id: 'local-1', retainedBy: {}, blank: false } },
    phase: 'ready',
    projectionsBySession: {},
  }
  const scopes = new Map()
  const blankCalls = []
  let snapBlank = true
  const sessionSvc = {
    list: {
      getSnapshot: () => state,
      set: (next) => { state = next },
    },
    manager: {
      get: (id) => ({
        handleBlank: (b) => blankCalls.push([id, b]),
        getSnapshot: () => ({ running: false, blank: snapBlank }),
      }),
      projectionValues: () => ({ agentPreset: 'default' }),
    },
    scopes,
    retentionSnapshot: (id) => scopes.get(id)?.retention ?? { retainedBy: {} },
    projectList() {
      state = {
        ids: ['local-1'],
        byId: { 'local-1': { id: 'local-1', retainedBy: {}, blank: false } },
        phase: 'ready',
        projectionsBySession: {},
      }
    },
  }

  const projector = createRemoteSessionProjector()
  projector.prepareForNativeOpen(sessionSvc, 'session-new-remote', {
    hostId: 'host-mbp14',
    blank: true,
    title: '新远端会话',
    cwd: '/repo',
  })

  assert.deepEqual(blankCalls, [['session-new-remote', true]])
  assert.equal(state.byId['session-new-remote']?.blank, true)

  // 首轮发消息后快照 blank 变为 false，projectList 应同步更新为 false
  scopes.set('session-new-remote', {
    retention: { retainedBy: { mainView: 1 } },
    session: { getSnapshot: () => ({ running: false, blank: snapBlank }) },
  })
  snapBlank = false
  sessionSvc.projectList()
  assert.equal(state.byId['session-new-remote']?.blank, false)

  projector.dispose()
})

test('ds-remote-model: attachAgentPresets 在远端主视图会话激活时返回远端预设列表，本地会话透传本地列表', async () => {
  let state = {
    ids: ['local-1'],
    byId: {
      'local-1': { id: 'local-1', retainedBy: { mainView: 1 }, blank: true },
    },
  }
  const sessionSvc = {
    list: {
      getSnapshot: () => state,
      set: (next) => { state = next },
    },
    scopes: new Map(),
  }
  const localPresets = { ok: true, value: { presets: [{ id: 'local-default', isDefault: true }] } }
  const origList = async () => localPresets
  const remoteSvc = {
    agentPresets: { list: origList },
  }
  const fetchedHosts = []

  const projector = createRemoteSessionProjector()
  projector.attachAgentPresets(remoteSvc, sessionSvc, async (hostId) => {
    fetchedHosts.push(hostId)
    return { presets: [{ id: 'remote-coder', name: 'Remote Coder', isDefault: true }] }
  })

  // 1. 当前主视图为本地会话时，走本地 list
  const localRes = await remoteSvc.agentPresets.list()
  assert.deepEqual(localRes, localPresets)
  assert.deepEqual(fetchedHosts, [])

  // 2. 打开远端会话并进入 mainView 后，走远端主机预设列表
  projector.prepareForNativeOpen(sessionSvc, 'session-remote-preset', {
    hostId: 'host-mbp14',
    blank: true,
  })
  state = {
    ...state,
    byId: {
      'local-1': { id: 'local-1', retainedBy: {}, blank: false },
      'session-remote-preset': { id: 'session-remote-preset', retainedBy: { mainView: 1 }, blank: true },
    },
  }
  const remoteRes = await remoteSvc.agentPresets.list()
  assert.equal(remoteRes.ok, true)
  assert.equal(remoteRes.value.presets[0].id, 'remote-coder')
  assert.deepEqual(fetchedHosts, ['host-mbp14'])

  // 3. dispose 恢复原始 list
  projector.dispose()
  assert.equal(remoteSvc.agentPresets.list, origList)
})

test('ds-remote-model: attachAgentPresets 兼容 DSH RemoteNamespace 的 getter-only list 属性且不抛 TypeError', async () => {
  let state = {
    ids: ['local-1'],
    byId: {
      'session-remote-getter': { id: 'session-remote-getter', retainedBy: { mainView: 1 }, blank: true },
    },
  }
  const sessionSvc = {
    list: { getSnapshot: () => state, set: (next) => { state = next } },
    scopes: new Map(),
  }
  const localPresets = { ok: true, value: { presets: [{ id: 'local-only' }] } }
  const ap = {}
  Object.defineProperty(ap, 'list', {
    configurable: true,
    enumerable: true,
    get() {
      return async () => localPresets
    },
  })
  const remoteSvc = { agentPresets: ap }

  const projector = createRemoteSessionProjector()
  projector.prepareForNativeOpen(sessionSvc, 'session-remote-getter', {
    hostId: 'host-mbp14',
    blank: true,
  })
  // 不得抛出 "Cannot set property list of #<Object> which has only a getter"
  projector.attachAgentPresets(remoteSvc, sessionSvc, async () => ({
    presets: [{ id: 'remote-ptc', isDefault: true }],
  }))

  const remoteRes = await remoteSvc.agentPresets.list()
  assert.equal(remoteRes.ok, true)
  assert.equal(remoteRes.value.presets[0].id, 'remote-ptc')

  // 切回本地会话后走原 getter
  state = { ids: ['local-1'], byId: { 'local-1': { id: 'local-1', retainedBy: { mainView: 1 }, blank: true } } }
  const localRes = await remoteSvc.agentPresets.list()
  assert.deepEqual(localRes, localPresets)

  // dispose 恢复原 getter 描述符
  projector.dispose()
  const desc = Object.getOwnPropertyDescriptor(ap, 'list')
  assert.equal(typeof desc?.get, 'function')
  assert.deepEqual(await remoteSvc.agentPresets.list(), localPresets)
})

test('ds-remote-model: attachWorkspaces 为激活的远端会话投影虚拟工作区到 workspaces.model，释放后自动清除', () => {
  const localItem = { workspaceId: 'ws-local', path: '/local/repo', title: 'local-repo', sessionIds: ['local-1'] }
  const scopes = new Map()
  let invalidated = 0
  const model = {
    items: [localItem],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    state: 'ready',
    phase: 'ready',
    error: null,
    buildSnapshot() {
      return {
        items: this.items,
        archivedSessionIds: this.archivedSessionIds,
        pinnedSessionIds: this.pinnedSessionIds,
        state: this.state,
        phase: this.phase,
        error: this.error,
      }
    },
    invalidate() {
      invalidated += 1
    },
  }
  const workspacesSvc = { model, list: model }
  const sessionSvc = {
    list: { getSnapshot: () => ({ ids: ['local-1'], byId: {} }), set: () => {} },
    scopes,
  }

  const projector = createRemoteSessionProjector()
  projector.attachWorkspaces(workspacesSvc)

  // 未打开远端会话时只有本地工作区
  assert.deepEqual(model.buildSnapshot().items.map((w) => w.workspaceId), ['ws-local'])

  // 打开远端空白会话后，workspaces.model 快照包含虚拟远端工作区（供 ConversationContent 匹配 chipTitle 并解除 inert）
  projector.prepareForNativeOpen(sessionSvc, 'session-remote-ws-1', {
    hostId: 'host-mbp14',
    workspaceId: 'ws-remote-1',
    workspaceTitle: 'ESIotKit · develop',
    cwd: '/Users/anker/Documents/Project/Mega/ESIotKit',
    blank: true,
  })
  assert.ok(invalidated >= 1)
  scopes.set('session-remote-ws-1', { retention: { retainedBy: { mainView: 1 } } })
  const snapWithRemote = model.buildSnapshot()
  const remoteWs = snapWithRemote.items.find((w) => w.sessionIds.includes('session-remote-ws-1'))
  assert.ok(remoteWs)
  assert.equal(remoteWs.workspaceId, 'ws-remote-1')
  assert.equal(remoteWs.title, 'ESIotKit · develop')
  assert.equal(remoteWs.path, '/Users/anker/Documents/Project/Mega/ESIotKit')

  // 切回本地并释放远端 scope 后，虚拟远端工作区自动消失
  scopes.delete('session-remote-ws-1')
  const snapAfter = model.buildSnapshot()
  assert.deepEqual(snapAfter.items.map((w) => w.workspaceId), ['ws-local'])

  projector.dispose()
})

test('ds-remote-model: attachConnectionPresets 通过 connection.rpc.call 拦截 agentPresets/list 并按远端主机返回预设', async () => {
  let state = {
    ids: ['local-1'],
    byId: {
      'session-remote-rpc': { id: 'session-remote-rpc', retainedBy: { mainView: 1 }, blank: true },
    },
  }
  const sessionSvc = {
    list: { getSnapshot: () => state, set: (next) => { state = next } },
    scopes: new Map([['session-remote-rpc', { retention: { retainedBy: { mainView: 1 } } }]]),
  }
  const localCalls = []
  const origCall = async (path, endpoint, payload) => {
    localCalls.push({ path, endpoint, payload })
    return { ok: true, value: { presets: [{ id: 'local-default' }] } }
  }
  const connectionSvc = { rpc: { call: origCall } }

  const projector = createRemoteSessionProjector()
  projector.prepareForNativeOpen(sessionSvc, 'session-remote-rpc', {
    hostId: 'host-mbp14',
    blank: true,
  })
  projector.attachConnectionPresets(connectionSvc, sessionSvc, async (hostId) => ({
    presets: [{ id: 'dispatcher', name: '调度模式', isDefault: false }, { id: 'ptc', isDefault: true }],
  }))

  // 1. 远端会话激活时，agentPresets/list 返回远端预设
  const remoteRes = await connectionSvc.rpc.call('/api', 'agentPresets/list', { args: {} })
  assert.equal(remoteRes.ok, true)
  assert.equal(remoteRes.value.presets[0].id, 'dispatcher')
  assert.equal(localCalls.length, 0)

  // 2. 其他 endpoint 正常透传
  await connectionSvc.rpc.call('/api', 'commands/list', { args: {} })
  assert.equal(localCalls.length, 1)

  // 3. 切回本地会话后，agentPresets/list 透传本地
  state = { ids: ['local-1'], byId: { 'local-1': { id: 'local-1', retainedBy: { mainView: 1 }, blank: true } } }
  sessionSvc.scopes.clear()
  const localRes = await connectionSvc.rpc.call('/api', 'agentPresets/list', { args: {} })
  assert.equal(localRes.value.presets[0].id, 'local-default')
  assert.equal(localCalls.length, 2)

  // 4. dispose 恢复原始 call
  projector.dispose()
  assert.equal(connectionSvc.rpc.call, origCall)
})

test('ds-remote-model: resolveRemoteSessionDisplayTitle 空白未命名会话显示新远端会话而非裸 sessionId', () => {
  assert.equal(
    resolveRemoteSessionDisplayTitle({ sessionId: 'session-1234', blank: true }),
    DEFAULT_NEW_REMOTE_SESSION_TITLE,
  )
  assert.equal(
    resolveRemoteSessionDisplayTitle({ sessionId: 'session-1234', blank: true, title: '   ' }),
    DEFAULT_NEW_REMOTE_SESSION_TITLE,
  )
  assert.equal(
    resolveRemoteSessionDisplayTitle({ sessionId: 'session-1234', blank: false, title: '远端已改名会话' }),
    '远端已改名会话',
  )
  assert.equal(
    resolveRemoteSessionDisplayTitle({ sessionId: 'session-1234', blank: false }),
    'session-1234',
  )
})

test('ds-remote-model: applyRemoteLiveSessions 同步远端标题与 blank:false 后切走不消失且不回退', () => {
  const projects = [
    {
      key: '/repo/.git',
      isGit: true,
      title: 'ESIotKit',
      mainPath: '/repo',
      worktrees: [
        {
          path: '/repo',
          branch: 'develop',
          isMain: true,
          exists: true,
          workspaceId: 'ws-1',
          title: 'develop',
          sessions: [
            { sessionId: 'session-new-1', updatedAt: 100, lastActivityAt: 100, running: false, blank: true },
            { sessionId: 'session-old-1', updatedAt: 90, lastActivityAt: 90, running: false, blank: false, title: '旧会话' },
          ],
        },
      ],
      history: [],
      flatSessions: [],
    },
  ]

  // 1. 无变化时返回原引用
  const noop = applyRemoteLiveSessions(projects, [], undefined)
  assert.equal(noop.projects, projects)

  // 2. 实时快照到达：blank 变为 false、标题同步为远端名称、running 变更
  const patched = applyRemoteLiveSessions(projects, [], {
    'session-new-1': {
      id: 'session-new-1',
      blank: false,
      running: true,
      title: '修复蓝牙重连问题',
      updatedAt: 250,
    },
  })
  assert.notEqual(patched.projects, projects)
  const row = patched.projects[0].worktrees[0].sessions[0]
  assert.equal(row.blank, false)
  assert.equal(row.running, true)
  assert.equal(row.title, '修复蓝牙重连问题')
  assert.equal(row.updatedAt, 250)

  // 3. 切到其他会话后，刚才新建并开始过的会话不会因为残留 blank:true 而消失
  const visibleAfterSwitch = filterRemoteProjects(patched.projects, '', [], 'session-other-local')
  assert.deepEqual(
    visibleAfterSwitch[0].worktrees[0].sessions.map((s) => ({ id: s.sessionId, title: s.title })),
    [
      { id: 'session-new-1', title: '修复蓝牙重连问题' },
      { id: 'session-old-1', title: '旧会话' },
    ],
  )

  // 4. 占位标题 '新远端会话' 不得覆盖已有正式标题，且非 blank 会话不得倒退为 blank:true
  const guarded = applyRemoteLiveSessions(patched.projects, [], {
    'session-new-1': {
      id: 'session-new-1',
      blank: true,
      running: false,
      title: DEFAULT_NEW_REMOTE_SESSION_TITLE,
      updatedAt: 120,
    },
  })
  const guardedRow = guarded.projects[0].worktrees[0].sessions[0]
  assert.equal(guardedRow.blank, false)
  assert.equal(guardedRow.title, '修复蓝牙重连问题')
  assert.equal(guardedRow.running, false)
  assert.equal(guardedRow.updatedAt, 250)
})

test('ds-remote-model: RemoteSessionProjector 空白占位标题不污染 byId.title 且同步回写远端新标题与 blank:false', () => {
  let state = { ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }
  let currentSnap = { running: false, blank: true }
  let currentProj = undefined
  const scopes = new Map()
  const sessionSvc = {
    list: { getSnapshot: () => state, set: (next) => { state = next } },
    manager: {
      get: () => ({ handleBlank() {}, getSnapshot: () => currentSnap }),
      projectionValues: () => currentProj,
    },
    scopes,
    retentionSnapshot: (id) => scopes.get(id)?.retention ?? { retainedBy: {} },
    projectList() {
      state = { ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }
    },
  }

  const projector = createRemoteSessionProjector()
  projector.prepareForNativeOpen(sessionSvc, 'session-r-new', {
    hostId: 'host-1',
    blank: true,
    title: DEFAULT_NEW_REMOTE_SESSION_TITLE,
  })
  // 空白阶段：displayTitle 为占位文案，但 title 不应被占位文案污染
  assert.equal(state.byId['session-r-new']?.displayTitle, DEFAULT_NEW_REMOTE_SESSION_TITLE)
  assert.equal(state.byId['session-r-new']?.title, undefined)
  assert.equal(state.byId['session-r-new']?.blank, true)

  // 远端会话开始并产生正式标题
  scopes.set('session-r-new', {
    retention: { retainedBy: { mainView: 1 } },
    session: { getSnapshot: () => currentSnap },
  })
  currentSnap = { running: true, blank: false }
  currentProj = { title: '远端自动生成标题' }
  sessionSvc.projectList()
  assert.equal(state.byId['session-r-new']?.blank, false)
  assert.equal(state.byId['session-r-new']?.running, true)
  assert.equal(state.byId['session-r-new']?.title, '远端自动生成标题')
  assert.equal(state.byId['session-r-new']?.displayTitle, '远端自动生成标题')

  // 即使后续 projectionValues 暂不可用，已回写的 meta 也不应倒退回 blank:true 或丢失标题
  currentSnap = { running: false }
  currentProj = undefined
  sessionSvc.projectList()
  assert.equal(state.byId['session-r-new']?.blank, false)
  assert.equal(state.byId['session-r-new']?.title, '远端自动生成标题')

  projector.dispose()
})

test('ds-remote-model: findRemoteHostForSession 与 remoteSessionNeedsSync 精确定位主机并判定同步时机', () => {
  const runtimeByHost = {
    'host-a': {
      phase: 'connected',
      projects: [
        {
          key: '/repo/.git',
          isGit: true,
          title: 'Repo',
          mainPath: '/repo',
          worktrees: [
            {
              path: '/repo',
              branch: 'main',
              isMain: true,
              exists: true,
              title: 'main',
              sessions: [
                { sessionId: 'session-blank-1', updatedAt: 100, running: false, blank: true },
                { sessionId: 'session-done-1', updatedAt: 90, running: false, blank: false, title: '已完成会话' },
                { sessionId: 'session-run-1', updatedAt: 95, running: true, blank: false, title: '运行中会话' },
              ],
            },
          ],
          history: [],
          flatSessions: [],
        },
      ],
      ungrouped: [],
    },
  }

  assert.equal(findRemoteHostForSession(runtimeByHost, 'session-blank-1'), 'host-a')
  assert.equal(findRemoteHostForSession(runtimeByHost, 'blank-1'), 'host-a')
  assert.equal(findRemoteHostForSession(runtimeByHost, 'session-local-x'), undefined)

  assert.equal(remoteSessionNeedsSync(runtimeByHost['host-a'], 'session-blank-1'), true)
  assert.equal(remoteSessionNeedsSync(runtimeByHost['host-a'], 'session-run-1'), true)
  assert.equal(remoteSessionNeedsSync(runtimeByHost['host-a'], 'session-done-1'), false)
})

test('ds-remote-model: attachModelDirectories 在远端 directory.select 成功后即时同步本地 modelSelection 投影', async () => {
  const applied = []
  let currentProj = { lastUsed: null, next: null }
  let currentSeq = 0
  const projections = {
    get: (key) => (key === 'modelSelection' ? currentProj : undefined),
    seqOf: (key) => (key === 'modelSelection' ? currentSeq : undefined),
    apply: (key, val, seq) => {
      applied.push({ key, val, seq })
      if (key === 'modelSelection') {
        currentProj = val
        currentSeq = seq
      }
    },
  }

  let selectResult = { ok: true, value: undefined }
  let syncCalls = 0
  const remoteDir = {
    async select() {
      return selectResult
    },
    syncInputs() {
      syncCalls += 1
    },
  }
  const localDir = {
    async select() {
      return { ok: true, value: undefined }
    },
    syncInputs() {},
  }

  const scopes = new Map([
    ['session-remote-ms', { retention: { retainedBy: { mainView: 1 } }, session: { projections } }],
  ])
  const sessionSvc = {
    list: { getSnapshot: () => ({ ids: [], byId: {} }), set: () => {} },
    scopes,
  }
  const modelDirs = {
    catalog: { id: 'local' },
    directoryFor(sessionId) {
      return sessionId === 'session-remote-ms' ? remoteDir : localDir
    },
  }

  const projector = createRemoteSessionProjector()
  projector.attachModelDirectories(modelDirs, async () => ({ groups: [] }))
  projector.prepareForNativeOpen(sessionSvc, 'session-remote-ms', {
    hostId: 'host-mbp',
    blank: true,
  })

  // 1. 远端 select 成功时，立即写入 modelSelection 投影并触发 syncInputs
  const dir = modelDirs.directoryFor('session-remote-ms')
  const okRes = await dir.select({ provider: 'magpie-responses', model: 'group/smart', reasoningEffort: 'high' })
  assert.equal(okRes.ok, true)
  assert.equal(applied.length, 1)
  assert.equal(applied[0].key, 'modelSelection')
  assert.deepEqual(applied[0].val, {
    lastUsed: null,
    next: { provider: 'magpie-responses', model: 'group/smart', reasoningEffort: 'high' },
  })
  assert.equal(syncCalls, 1)

  // 2. 远端 select 失败时，不得污染投影
  selectResult = { ok: false, error: { code: 'session/model-unavailable', message: 'nope' } }
  const errRes = await dir.select({ provider: 'bad', model: 'bad' })
  assert.equal(errRes.ok, false)
  assert.equal(applied.length, 1)

  // 3. 本地会话的 directory.select 不被拦截
  const lDir = modelDirs.directoryFor('session-local-1')
  assert.equal(lDir, localDir)

  projector.dispose()
})

test('only subagents are hidden or counted in an ancestor capsule', () => {
  const row = (sessionId, extra = {}) => ({ sessionId, running: true, blank: false, ...extra })
  const source = [{ key: 'ws:any', isGit: false, title: 'AnyWork', history: [], worktrees: [], flatSessions: [
    row('parent'),
    row('fork', { origin: 'fork', parentSessionId: 'parent' }),
    row('legacy', { parentSessionId: 'parent' }),
    row('child', { origin: 'subagent', parentSessionId: 'session-parent' }),
    row('grandchild', { origin: 'subagent', parentSessionId: 'child' }),
    row('fork-child', { origin: 'subagent', parentSessionId: 'fork' }),
  ] }]
  const [project] = filterRemoteProjects(source, '')
  assert.deepEqual(project.flatSessions.map(({ sessionId, runningSubagents }) => [sessionId, runningSubagents]), [
    ['parent', 2], ['fork', 1], ['legacy', undefined],
  ])
})

test('ds-remote-model: remoteSessionRunning 与 remoteSessionNeedsSync 将运行中的子代理视为工作中', () => {
  assert.equal(remoteSessionRunning({ sessionId: 's1', running: false, runningSubagents: 1 }), true)
  assert.equal(remoteSessionRunning({ sessionId: 's2', running: false, runningSubagents: 0 }), false)
  assert.equal(remoteSessionRunning({ sessionId: 's3', running: false }), false)
  assert.equal(remoteSessionRunning({ sessionId: 's4', running: true }), true)

  const hostState = {
    phase: 'connected',
    projects: [],
    ungrouped: [
      { sessionId: 'session-sub-only', title: '有子代理在跑', blank: false, running: false, runningSubagents: 1, updatedAt: 100 },
    ],
  }
  assert.equal(remoteSessionNeedsSync(hostState, 'session-sub-only'), true)
})

test('ds-remote-model: prepareForNativeOpen 首次打开运行中远端会话时调用 inst.handleRunning，但不覆盖已打开活作用域', () => {
  const runningCalls = []
  let instRunning = false
  const scopes = new Map()
  let state = { ids: [], byId: {} }
  const inst = {
    handleBlank() {},
    handleRunning(v) {
      runningCalls.push(v)
      instRunning = v
    },
    getSnapshot: () => ({ running: instRunning, blank: false }),
  }
  const sessionSvc = {
    scopes,
    list: { getSnapshot: () => state, set: (next) => { state = next } },
    manager: { get: () => inst },
  }

  const projector = createRemoteSessionProjector()
  // 1. 首次打开（不在 scopes 中）且远端正在运行 → 立即同步 handleRunning(true)
  projector.prepareForNativeOpen(sessionSvc, 'session-r-run', { hostId: 'mbp', running: true, blank: false })
  assert.deepEqual(runningCalls, [true])
  assert.equal(instRunning, true)

  // 2. 已进入活作用域（scopes.has 为 true）→ 再次 prepareForNativeOpen 传入过期 false 不得覆盖活实例
  scopes.set('session-r-run', { session: inst })
  projector.prepareForNativeOpen(sessionSvc, 'session-r-run', { hostId: 'mbp', running: false, blank: false })
  assert.deepEqual(runningCalls, [true])
  assert.equal(instRunning, true)

  projector.dispose()
})

test('ds-remote-model: applyRemoteLiveSessions 结合 liveStatus 与 liveProjectionsBySession 实时同步主会话与子代理运行态', () => {
  const projects = [
    {
      key: '/repo/.git',
      isGit: true,
      title: 'Repo',
      mainPath: '/repo',
      worktrees: [
        {
          path: '/repo',
          branch: 'feature/one-anker',
          isMain: false,
          exists: true,
          title: 'feature/one-anker',
          sessions: [
            { sessionId: 'session-p1', title: '为 security 适配 iosSimulator', updatedAt: 100, running: false, runningSubagents: 1, blank: false },
            { sessionId: 'session-p2', title: '未打开的远端会话', updatedAt: 90, running: false, blank: false },
          ],
        },
      ],
      history: [],
      flatSessions: [],
    },
  ]

  // 场景 1：父会话自身 running:false（已打开、runningAuthoritative:true），但仍有 1 个运行中子代理
  // 侧栏父行不得被覆写为 running:false！
  const liveById = {
    'session-p1': { id: 'session-p1', running: false, runningAuthoritative: true, blank: false, updatedAt: 100 },
  }
  const liveStatus = new Map([
    ['session-p1', { running: false, completionUnread: false }],
    ['session-sub-1', { running: true }],
    ['session-p2', { running: true }],
  ])
  const liveProjections = {
    'session-p1': { values: { subagentCatalog: [{ id: 'session-sub-1', mode: 'continuable' }] } },
  }

  const patched = applyRemoteLiveSessions(projects, [], liveById, liveStatus, liveProjections)
  const [p1, p2] = patched.projects[0].worktrees[0].sessions
  assert.equal(p1.running, true, '父会话空闲但子代理仍在工作时，父行 running 必须保持 true')
  assert.equal(p1.runningSubagents, 1)
  assert.equal(p2.running, true, '未打开的远端会话也应通过 liveStatus 实时变更为 running:true')

  // 场景 2：子代理结束工作（session-sub-1 -> false），父行随之恢复 idle 且清除 runningSubagents
  const finishedStatus = new Map([
    ['session-p1', { running: false, completionUnread: true }],
    ['session-sub-1', { running: false }],
    ['session-p2', { running: false, pendingInteraction: { kind: 'approval' } }],
  ])
  const afterDone = applyRemoteLiveSessions(patched.projects, [], liveById, finishedStatus, liveProjections)
  const [p1Done, p2Done] = afterDone.projects[0].worktrees[0].sessions
  assert.equal(p1Done.running, false)
  assert.equal(p1Done.runningSubagents, undefined)
  assert.equal(p1Done.completed, true)
  assert.equal(p2Done.running, false)
  assert.equal(p2Done.pendingInteraction, 'approval')
})

test('ds-remote-model: applyRemoteLiveSessions 在大量远端与无关本地会话下保持 O(N) 且原引用不变', () => {
  const remoteSessions = Array.from({ length: 300 }, (_, i) => ({
    sessionId: `remote-s-${i}`,
    title: `Task ${i}`,
    updatedAt: 1000 + i,
    lastActivityAt: 1000 + i,
    running: false,
    blank: false,
  }))
  const projects = [{
    key: '/repo/.git',
    isGit: true,
    title: 'Repo',
    mainPath: '/repo',
    worktrees: [{ path: '/repo', branch: 'main', isMain: true, exists: true, title: 'main', sessions: remoteSessions }],
    history: [],
    flatSessions: [],
  }]
  const localById = Object.fromEntries(
    Array.from({ length: 400 }, (_, i) => [`local-${i}`, { id: `local-${i}`, running: false, blank: false, updatedAt: i }]),
  )
  const localStatus = new Map(Array.from({ length: 400 }, (_, i) => [`local-${i}`, { running: false }]))
  const localProjections = Object.fromEntries(
    Array.from({ length: 100 }, (_, i) => [`local-${i}`, { values: { title: `Local ${i}` } }]),
  )

  const t0 = performance.now()
  const res = applyRemoteLiveSessions(projects, [], localById, localStatus, localProjections)
  const elapsed = performance.now() - t0

  assert.equal(res.projects, projects, '无相关变更时必须保留原引用')
  assert.ok(elapsed < 50, `applyRemoteLiveSessions 耗时应远低于 50ms，实测 ${elapsed.toFixed(2)}ms`)
})

test('ds-remote-model: Tier2 中未打开子代理的默认 liveById(running:false) 不得覆盖树中运行中的子代理', () => {
  const projects = [{
    key: '/repo/.git',
    isGit: true,
    title: 'ESIotKit',
    mainPath: '/repo',
    worktrees: [{
      path: '/repo/wt',
      branch: 'feature/one-anker',
      isMain: false,
      exists: true,
      title: 'ESIotKit',
      sessions: [
        { sessionId: 'child-t05', title: 'T-05', updatedAt: 200, lastActivityAt: 200, running: true, blank: false, origin: 'subagent', parentSessionId: 'session-parent-1' },
        { sessionId: 'session-parent-1', title: '为 security 适配 iosSimulatorArm64', updatedAt: 100, lastActivityAt: 200, running: false, blank: false },
      ],
    }],
    history: [],
    flatSessions: [],
  }]

  // 宿主 ClientSessions.projectList() 为 subagentCatalog 中未打开的子代理生成的默认条目：running: false 且无 runningAuthoritative
  const liveById = {
    'session-parent-1': { id: 'session-parent-1', hostId: 'imac', running: false, runningAuthoritative: true, blank: false, updatedAt: 100 },
    'child-t05': { id: 'child-t05', origin: 'subagent', parentId: 'session-parent-1', running: false, blank: false, retainedBy: {} },
  }
  const liveStatus = new Map([['session-parent-1', { running: false }]])
  const liveProjections = {
    'session-parent-1': { values: { subagentCatalog: [{ id: 'child-t05', mode: 'continuable' }] } },
  }

  const patched = applyRemoteLiveSessions(projects, [], liveById, liveStatus, liveProjections)
  const childAfter = patched.projects[0].worktrees[0].sessions.find((s) => s.sessionId === 'child-t05')
  assert.equal(childAfter?.running, true, '未打开子代理的默认 running:false 不得覆写远端运行态')

  const filtered = filterRemoteProjects(patched.projects, '')
  const parentVisible = filtered[0].worktrees[0].sessions.find((s) => s.sessionId === 'session-parent-1')
  assert.equal(parentVisible?.runningSubagents, 1)
  assert.equal(remoteSessionRunning(parentVisible), true)
})

test('2026-12-06/AC1-AC3 collectRemoteRecentSessions: 连接态收录、断开/完整Remote排除、过滤归档/子代理/非当前空白、按 includeNonHarness 门控已加载非 Harness', async () => {
  const { collectRemoteRecentSessions, remoteRecentSnapshotsEqual } = await import('../lib/ds-remote-model.js')

  const hosts = [
    {
      hostId: 'mbp',
      hostName: 'MBP m3pro',
      includeNonHarness: false,
      phase: 'connected',
      treeMode: 'tier1',
      workspaces: [
        { backend: 'harness', workspaceId: 'ws-main', title: 'RepoA', path: '/remote/repo-a' },
        { backend: 'acp', workspaceId: 'acp-1', title: 'ACP App', path: '/remote/acp' },
      ],
      workspaceByPath: { '/remote/repo-a': 'ws-main' },
      archivedSessionIds: ['session-arch-1'],
      pinnedSessionIds: ['s-pin'],
      projects: [
        {
          key: 'git:/remote/repo-a',
          isGit: true,
          title: 'RepoA',
          mainPath: '/remote/repo-a',
          worktrees: [
            {
              path: '/remote/repo-a',
              branch: 'main',
              isMain: true,
              exists: true,
              workspaceId: 'ws-main',
              title: 'main',
              sessions: [
                { sessionId: 's-pin', title: '置顶会话', updatedAt: 100, lastActivityAt: 120, running: false, blank: false },
                { sessionId: 's-parent', title: '父会话', updatedAt: 200, lastActivityAt: 350, running: false, blank: false },
                { sessionId: 's-sub', title: '子代理', updatedAt: 350, lastActivityAt: 350, running: true, blank: false, origin: 'subagent', parentSessionId: 's-parent' },
                { sessionId: 'arch-1', title: '已归档会话', updatedAt: 999, lastActivityAt: 999, running: false, blank: false },
                { sessionId: 's-blank-hidden', title: '', updatedAt: 500, lastActivityAt: 500, running: false, blank: true },
                { sessionId: 's-blank-active', title: '', updatedAt: 400, lastActivityAt: 400, running: false, blank: true },
              ],
            },
          ],
          history: [
            { sessionId: 's-hist', title: '历史分支会话', updatedAt: 150, lastActivityAt: 150, running: false, blank: false },
          ],
          flatSessions: [],
        },
      ],
      ungrouped: [
        { sessionId: 's-ug', title: '未分组远程会话', updatedAt: 180, lastActivityAt: 180, running: false, blank: false },
      ],
    },
    {
      hostId: 'linux',
      hostName: 'Linux Box',
      includeNonHarness: true,
      phase: 'connected',
      treeMode: 'flat',
      workspaces: [
        { backend: 'harness', workspaceId: 'h-1', title: 'FlatHarness', path: '/srv/h' },
        { backend: 'acp', workspaceId: 'a-1', title: 'FlatACP', path: '/srv/a' },
        { backend: 'codex', workspaceId: 'c-unloaded', title: 'UnloadedCodex', path: '/srv/c' },
      ],
    },
    {
      hostId: 'offline-host',
      hostName: 'Offline',
      includeNonHarness: true,
      phase: 'disconnected',
      treeMode: 'tier1',
      workspaces: [],
      projects: [
        {
          key: 'ws:off',
          isGit: false,
          title: 'OffProj',
          mainPath: '/off',
          worktrees: [],
          history: [],
          flatSessions: [{ sessionId: 's-off', title: '离线会话', updatedAt: 9999, lastActivityAt: 9999, running: false, blank: false }],
        },
      ],
      ungrouped: [],
    },
  ]

  const wsSessions = {
    'mbp|acp:acp-1': [{ sessionId: 'acp-hidden', title: '不应显示', updatedAt: 800 }],
    'linux|harness:h-1': [{ sessionId: 's-flat-h', title: 'Flat Harness', updatedAt: 260, running: true }],
    'linux|acp:a-1': [{ sessionId: 's-flat-a', title: 'Flat ACP', updatedAt: 270 }],
  }

  const collected = collectRemoteRecentSessions({
    hosts,
    wsSessions,
    activeRemoteHostId: 'mbp',
    activeSessionId: 's-blank-active',
    activeInlineSession: {
      hostId: 'linux',
      hostName: 'Linux Box',
      backend: 'acp',
      workspaceId: 'a-1',
      workspaceTitle: 'FlatACP',
      workspacePath: '/srv/a',
      sessionId: 's-flat-a',
      sessionTitle: 'Flat ACP',
    },
    fullRemoteMode: false,
    fallbackNewSessionTitle: '新会话',
  })

  const ids = collected.map((item) => `${item.hostId}:${item.backend}:${item.sessionId}`).sort()
  assert.deepEqual(ids, [
    'linux:acp:s-flat-a',
    'linux:harness:s-flat-h',
    'mbp:harness:s-blank-active',
    'mbp:harness:s-hist',
    'mbp:harness:s-parent',
    'mbp:harness:s-pin',
    'mbp:harness:s-ug',
  ])

  const parent = collected.find((x) => x.sessionId === 's-parent')
  assert.equal(parent?.running, true, '有运行中子代理的远程父会话在 Recent 中应呈运行态')
  assert.equal(parent?.subagentCount, 1)
  assert.equal(parent?.lastActivityAt, 350)
  assert.equal(parent?.hostName, 'MBP m3pro')
  assert.equal(parent?.workspaceTitle, 'RepoA')

  const pinned = collected.find((x) => x.sessionId === 's-pin')
  assert.equal(pinned?.pinned, true)

  const blankActive = collected.find((x) => x.sessionId === 's-blank-active')
  assert.equal(blankActive?.isCurrent, true)
  assert.equal(blankActive?.title, '新会话')

  const inlineActive = collected.find((x) => x.sessionId === 's-flat-a')
  assert.equal(inlineActive?.isCurrent, true)

  // fullRemoteMode 时不再重复输出远程会话
  const inFullRemote = collectRemoteRecentSessions({
    hosts,
    wsSessions,
    activeRemoteHostId: 'mbp',
    activeSessionId: 's-blank-active',
    fullRemoteMode: true,
    fallbackNewSessionTitle: '新会话',
  })
  assert.deepEqual(inFullRemote, [])

  // remoteRecentSnapshotsEqual 对等值快照返回 true、任一字段变化返回 false
  assert.equal(
    remoteRecentSnapshotsEqual(
      { sessions: collected, activeRemoteHostId: 'mbp', hasInlineActiveSession: true },
      { sessions: collected.map((x) => ({ ...x })), activeRemoteHostId: 'mbp', hasInlineActiveSession: true },
    ),
    true,
  )
  assert.equal(
    remoteRecentSnapshotsEqual(
      { sessions: collected, activeRemoteHostId: 'mbp', hasInlineActiveSession: true },
      { sessions: collected.map((x, idx) => (idx === 0 ? { ...x, running: !x.running } : { ...x })), activeRemoteHostId: 'mbp', hasInlineActiveSession: true },
    ),
    false,
  )
})
