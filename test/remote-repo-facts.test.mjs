import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import {
  clearRemoteRepoFactsCache,
  detectRemoteRepoCapabilities,
  loadRemoteRepoFacts,
  REMOTE_REPO_FACTS_CACHE_TTL_MS,
  REMOTE_REPO_FACTS_ERROR_TTL_MS,
} from '../lib/remote-repo-facts.js'

function makeRemoteWs(id, hostId, path, status = 'connected') {
  return {
    workspaceId: id,
    path,
    title: id,
    createdAt: '2026-12-03T00:00:00Z',
    updatedAt: '2026-12-03T00:00:00Z',
    remote: {
      providerId: 'dsh-ssh-remote',
      hostId,
      hostLabel: hostId.replace(/^ssh:/, ''),
      status,
    },
  }
}

function makeCtx(service) {
  return {
    get(name) {
      return name === 'remoteRepoFacts' ? service : undefined
    },
  }
}

beforeEach(() => {
  clearRemoteRepoFactsCache()
})

test('2026-12-03/RF1 服务缺失或无远程工作区时返回 undefined', async () => {
  const ws = makeRemoteWs('w1', 'ssh:a', '/remote/repo')
  assert.equal(await loadRemoteRepoFacts(makeCtx(undefined), [ws], 1000), undefined)

  let calls = 0
  const service = {
    name: 'remoteRepoFacts',
    version: '1',
    async facts() {
      calls += 1
      return { version: 1, observedAt: 1000, hosts: [] }
    },
  }
  assert.equal(await loadRemoteRepoFacts(makeCtx(service), [], 1000), undefined)
  assert.equal(calls, 0)
})

test('2026-12-03/RF2 正常返回规范化 facts，单条非法 host/repo/worktree 逐条丢弃不整包失败', async () => {
  const ws = makeRemoteWs('w1', 'ssh:a', '/remote/repo/')
  let receivedQuery
  const service = {
    name: 'remoteRepoFacts',
    version: '1',
    async facts(query) {
      receivedQuery = query
      return {
        version: 1,
        observedAt: 1234,
        hosts: [
          {
            hostId: 'ssh:bad|pipe',
            state: 'ok',
            livePaths: ['/x'],
            repos: [],
          },
          {
            hostId: 'ssh:a',
            state: 'ok',
            livePaths: ['/remote/repo/', 42],
            repos: [
              { commonDir: '', mainPath: '/bad', worktrees: [] },
              {
                commonDir: '/remote/repo/.git/',
                mainPath: '/remote/repo/',
                worktrees: [
                  { path: '/remote/repo/', branch: 'develop', head: 'abc', isMain: true, bare: false, exists: true },
                  { path: '/remote/repo-feat', branch: 'feat', isMain: false, bare: false, exists: false },
                  { path: '', isMain: false, bare: false, exists: true },
                ],
              },
            ],
          },
        ],
      }
    },
  }

  const res = await loadRemoteRepoFacts(makeCtx(service), [ws], 1000)
  assert.ok(res !== undefined)
  assert.equal(res.version, 1)
  assert.deepEqual(receivedQuery.targets, [{ hostId: 'ssh:a', path: '/remote/repo' }])
  assert.equal(res.hosts.length, 1)
  assert.equal(res.hosts[0].hostId, 'ssh:a')
  assert.equal(res.hosts[0].state, 'ok')
  assert.deepEqual(res.hosts[0].livePaths, ['/remote/repo'])
  assert.equal(res.hosts[0].repos.length, 1)
  assert.equal(res.hosts[0].repos[0].commonDir, '/remote/repo/.git')
  assert.equal(res.hosts[0].repos[0].mainPath, '/remote/repo')
  assert.equal(res.hosts[0].repos[0].worktrees.length, 2)
  assert.equal(res.hosts[0].repos[0].worktrees[0].path, '/remote/repo')
  assert.equal(res.hosts[0].repos[0].worktrees[1].exists, false)
})

test('2026-12-03/RF3 缓存键含 remote.status：30s 正缓存命中，status 翻转立即失效', async () => {
  let calls = 0
  const service = {
    name: 'remoteRepoFacts',
    version: '1',
    async facts() {
      calls += 1
      return {
        version: 1,
        observedAt: 1000 + calls,
        hosts: [
          {
            hostId: 'ssh:a',
            state: 'ok',
            livePaths: ['/remote/repo'],
            repos: [],
          },
        ],
      }
    },
  }

  const ctx = makeCtx(service)
  const wsConnected = makeRemoteWs('w1', 'ssh:a', '/remote/repo', 'connected')
  await loadRemoteRepoFacts(ctx, [wsConnected], 10_000)
  assert.equal(calls, 1)

  // TTL 内命中缓存
  await loadRemoteRepoFacts(ctx, [wsConnected], 10_000 + REMOTE_REPO_FACTS_CACHE_TTL_MS - 1)
  assert.equal(calls, 1)

  // remote.status 翻转 ⇒ 立即绕过缓存重新查询
  const wsDisconnected = makeRemoteWs('w1', 'ssh:a', '/remote/repo', 'disconnected')
  await loadRemoteRepoFacts(ctx, [wsDisconnected], 10_000 + 1000)
  assert.equal(calls, 2)

  // TTL 过期后重新查询
  await loadRemoteRepoFacts(ctx, [wsDisconnected], 10_000 + 1000 + REMOTE_REPO_FACTS_CACHE_TTL_MS + 1)
  assert.equal(calls, 3)
})

test('2026-12-03/RF4 provider 抛错或超时：永不 reject，折算为 offline 并仅负缓存 15s', async () => {
  let calls = 0
  const failingService = {
    name: 'remoteRepoFacts',
    version: '1',
    async facts() {
      calls += 1
      throw new Error('ssh boom')
    },
  }
  const ws = makeRemoteWs('w1', 'ssh:a', '/remote/repo')
  const r1 = await loadRemoteRepoFacts(makeCtx(failingService), [ws], 10_000)
  assert.ok(r1 !== undefined)
  assert.equal(r1.hosts.length, 1)
  assert.equal(r1.hosts[0].state, 'offline')
  assert.equal(calls, 1)

  // 15s 内命中负缓存
  await loadRemoteRepoFacts(makeCtx(failingService), [ws], 10_000 + REMOTE_REPO_FACTS_ERROR_TTL_MS - 1)
  assert.equal(calls, 1)

  // 15s 后过期重查
  await loadRemoteRepoFacts(makeCtx(failingService), [ws], 10_000 + REMOTE_REPO_FACTS_ERROR_TTL_MS + 1)
  assert.equal(calls, 2)

  // 超时场景
  clearRemoteRepoFactsCache()
  let aborted = false
  const hangingService = {
    name: 'remoteRepoFacts',
    version: '1',
    facts(_query, signal) {
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          aborted = true
          reject(new Error('aborted'))
        })
      })
    },
  }
  const rTimeout = await loadRemoteRepoFacts(makeCtx(hangingService), [ws], 20_000, undefined, { timeoutMs: 30 })
  assert.ok(rTimeout !== undefined)
  assert.equal(rTimeout.hosts[0].state, 'offline')
  assert.equal(aborted, true)
})

test('2026-12-03/RF5 同主机多路径一次传全并去重；Phase 2 能力探测准确', async () => {
  let received
  const service = {
    name: 'remoteRepoFacts',
    version: '1',
    async facts(query) {
      received = query
      return { version: 1, observedAt: 1000, hosts: [] }
    },
    async branches() { return { ok: true, branches: [] } },
    async createWorktree() { return { ok: true, path: '/r/wt' } },
    async removeWorktree() { return { ok: true } },
    async reveal() { return { ok: true } },
    async ensureWorkspace() { return { ok: true, workspaceId: 'ws-1' } },
  }

  await loadRemoteRepoFacts(
    makeCtx(service),
    [
      makeRemoteWs('w1', 'ssh:a', '/remote/repo'),
      makeRemoteWs('w2', 'ssh:a', '/remote/repo/'),
      makeRemoteWs('w3', 'ssh:a', '/remote/repo-feat'),
    ],
    1000,
  )
  assert.deepEqual(received.targets, [
    { hostId: 'ssh:a', path: '/remote/repo' },
    { hostId: 'ssh:a', path: '/remote/repo-feat' },
  ])

  assert.equal(detectRemoteRepoCapabilities({ name: 'remoteRepoFacts', version: '1', async facts() {} }), undefined)
  assert.deepEqual(detectRemoteRepoCapabilities(service), {
    branches: true,
    createWorktree: true,
    removeWorktree: true,
    reveal: true,
    ensureWorkspace: true,
  })
})
