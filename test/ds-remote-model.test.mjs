import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createRemoteSessionProjector,
  createRemoteViewStore,
  doesRemoteSessionNeedInput,
  filterRemoteProjects,
  filterRemoteWorkspaces,
  isRemoteSessionRunning,
  loadPinnedRemoteHosts,
  parseRemoteSessionRecords,
  pinRemoteHost,
  savePinnedRemoteHosts,
  togglePinnedHostCollapsed,
  togglePinnedHostNonHarness,
  unpinRemoteHost,
  visibleRemoteSessions,
} from '../lib/ds-remote-model.js'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  }
}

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


