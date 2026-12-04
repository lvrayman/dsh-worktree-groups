import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { promisify } from 'node:util'

import { createFileLedger } from '../lib/ledger.js'
import { clearRemoteRepoFactsCache } from '../lib/remote-repo-facts.js'
import {
  buildTreePayload,
  clearScanCache,
  collectSnapshot,
  handleReveal,
  handleWorkspaceOpen,
  handleWorktreeBranches,
  handleWorktreeCreate,
  handleWorktreeRemove,
} from '../lib/routes.js'

const pexec = promisify(execFile)
const tempRoots = []

after(async () => {
  for (const dir of tempRoots) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

beforeEach(() => {
  clearRemoteRepoFactsCache()
  clearScanCache()
})

function makeMockRes() {
  let status = 0
  let rawBody = ''
  const res = {
    writeHead(code) {
      status = code
      return res
    },
    end(chunk = '') {
      rawBody += String(chunk)
      return res
    },
  }
  return {
    res,
    result() {
      return { status, body: rawBody ? JSON.parse(rawBody) : undefined }
    },
  }
}

const REMOTE_A = {
  providerId: 'dsh-ssh-remote',
  hostId: 'ssh:a',
  hostLabel: 'HostA',
  status: 'connected',
  updatedAt: 1733000000000,
}

async function makeTempDir(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

test('2026-12-03/AC1+AC2+AC8 routes › 远程 git 工作区产出 worktree 项目、会话按 cwd 归组、台账 projects 不含远端键', async () => {
  const tmpHome = await makeTempDir('dsh-wtg-v3-ac1-')
  const ledger = createFileLedger(tmpHome)
  const remoteMain = '/remote/host-a/ESIotKit'
  const remoteFeat = '/remote/host-a/ESIotKit-feat'
  const remoteGone = '/remote/host-a/ESIotKit-gone'

  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          list: () => [
            { id: 'ws-r1', path: remoteMain, title: 'ESIotKit', createdAt: '1', updatedAt: '2', remote: REMOTE_A },
          ],
          archivedSessionIds: [],
        }
      }
      if (name === 'sessionPersistence') {
        return {
          list: async () => [
            { header: { id: 's-main', cwd: remoteMain, createdAt: 1000 } },
            { header: { id: 's-feat', cwd: remoteFeat, createdAt: 2000 } },
          ],
        }
      }
      if (name === 'remoteRepoFacts') {
        return {
          name: 'remoteRepoFacts',
          version: '1',
          async facts() {
            return {
              version: 1,
              observedAt: 1000,
              hosts: [
                {
                  hostId: 'ssh:a',
                  state: 'ok',
                  livePaths: [remoteMain],
                  repos: [
                    {
                      commonDir: `${remoteMain}/.git`,
                      mainPath: remoteMain,
                      worktrees: [
                        { path: remoteMain, branch: 'develop', isMain: true, bare: false, exists: true },
                        { path: remoteFeat, branch: 'feature/x', isMain: false, bare: false, exists: true },
                        { path: remoteGone, branch: 'old', isMain: false, bare: false, exists: false },
                      ],
                    },
                  ],
                },
              ],
            }
          },
        }
      }
      return undefined
    },
  }

  const payload = await buildTreePayload(ctx, { ledger, forceLocal: true, now: 10_000 })
  assert.equal(payload.ok, true)
  assert.equal('remoteCapabilities' in payload, false, '只读 provider 不得附带 remoteCapabilities')
  assert.equal(payload.projects.length, 1)
  const proj = payload.projects[0]
  assert.equal(proj.key, `ssh:a|${remoteMain}/.git`)
  assert.equal(proj.isGit, true)
  assert.equal(proj.worktrees.length, 3)
  assert.equal(proj.remote?.hostId, 'ssh:a')
  assert.deepEqual(proj.flatSessions, [])
  assert.equal(payload.ungrouped.length, 0)

  const wtMain = proj.worktrees.find((w) => w.path === remoteMain)
  const wtFeat = proj.worktrees.find((w) => w.path === remoteFeat)
  assert.ok(wtMain && wtFeat)
  assert.equal(wtMain.workspaceId, 'ws-r1')
  assert.deepEqual(wtMain.sessions.map((s) => s.sessionId), ['s-main'])
  assert.equal(wtFeat.workspaceId, undefined)
  assert.deepEqual(wtFeat.sessions.map((s) => s.sessionId), ['s-feat'])

  // AC8: 台账 projects 不含 '|' 键，且远程会话不进 sessions
  const saved = await ledger.read()
  assert.equal(
    Object.keys(saved.projects).some((k) => k.includes('|')),
    false,
    'ledger.projects 不得包含带 | 的远端键',
  )
  assert.equal(Object.keys(saved.sessions).length, 0, 'Phase 1 远程会话不写入 ledger.sessions')
})

test('2026-12-03/AC3 routes › 无 remoteRepoFacts 时纯本地载荷键集合与 0.1.7 一致', async () => {
  const tmpHome = await makeTempDir('dsh-wtg-v3-ac3-')
  const ledger = createFileLedger(tmpHome)
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return { list: () => [], archivedSessionIds: [] }
      }
      if (name === 'sessionPersistence') {
        return { list: async () => [] }
      }
      return undefined
    },
  }
  const payload = await buildTreePayload(ctx, { ledger, forceLocal: true, now: 10_000 })
  assert.deepEqual(Object.keys(payload), [
    'ok',
    'projects',
    'ungrouped',
    'archivedSessionIds',
    'workspaceByPath',
    'archivedProjects',
  ])
})

test('2026-12-03/AC4 routes › 同路径本机 + 远端各自成仓，且远端非主 worktree 不污染 nonMainWorkspacePaths', async () => {
  const root = await makeTempDir('dsh-wtg-v3-ac4-')
  const repoDir = join(root, 'ESIotKit')
  const ledger = createFileLedger(join(root, 'home'))
  await pexec('git', ['init', '-b', 'main', repoDir])
  await pexec('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'])
  await pexec('git', ['-C', repoDir, 'config', 'user.name', 'Test'])
  await pexec('git', ['-C', repoDir, 'commit', '--allow-empty', '-m', 'init'])
  const { stdout: realRepoRaw } = await pexec('git', ['-C', repoDir, 'rev-parse', '--show-toplevel'])
  const realRepo = realRepoRaw.trim()
  const remoteOnlyWt = join(root, 'ESIotKit-remote-only')

  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          list: () => [
            { id: 'ws-local', path: realRepo, title: 'LocalKit', createdAt: '1', updatedAt: '2' },
            { id: 'ws-remote', path: realRepo, title: 'RemoteKit', createdAt: '1', updatedAt: '2', remote: REMOTE_A },
          ],
          archivedSessionIds: [],
        }
      }
      if (name === 'sessionPersistence') {
        return { list: async () => [] }
      }
      if (name === 'remoteRepoFacts') {
        return {
          name: 'remoteRepoFacts',
          version: '1',
          async facts() {
            return {
              version: 1,
              observedAt: 1000,
              hosts: [
                {
                  hostId: 'ssh:a',
                  state: 'ok',
                  livePaths: [realRepo],
                  repos: [
                    {
                      commonDir: `${realRepo}/.git`,
                      mainPath: realRepo,
                      worktrees: [
                        { path: realRepo, branch: 'develop', isMain: true, bare: false, exists: true },
                        { path: remoteOnlyWt, branch: 'feat', isMain: false, bare: false, exists: true },
                      ],
                    },
                  ],
                },
              ],
            }
          },
        }
      }
      return undefined
    },
  }

  const snap = await collectSnapshot(ctx, { ledger, forceLocal: true, now: 10_000 })
  assert.ok(snap.repos[`${realRepo}/.git`], '应存在本机仓')
  assert.ok(snap.repos[`ssh:a|${realRepo}/.git`], '应存在远端仓')
  assert.equal(snap.nonMainWorkspacePaths.has(remoteOnlyWt), false, '远端非主 worktree 不得进入 nonMainWorkspacePaths')
  assert.equal(snap.knownWorktreePaths.has(remoteOnlyWt), false, '远端路径不得进入本机白名单 knownWorktreePaths')

  const payload = await buildTreePayload(ctx, { ledger, forceLocal: true, now: 10_000 })
  assert.equal(payload.projects.length, 2)
  const localP = payload.projects.find((p) => p.key === `${realRepo}/.git`)
  const remoteP = payload.projects.find((p) => p.key === `ssh:a|${realRepo}/.git`)
  assert.ok(localP && remoteP)
  assert.equal('remote' in localP, false)
  assert.equal(remoteP.remote?.hostId, 'ssh:a')
})

test('2026-12-03/AC5+AC9 routes › provider 抛错或非 git 远程工作区均降级平铺且不 sweep', async () => {
  const tmpHome = await makeTempDir('dsh-wtg-v3-ac5-')
  const ledger = createFileLedger(tmpHome)
  const remotePath = '/remote/host-a/Notes'
  let deleteCalls = 0

  const makeCtx = (factsImpl) => ({
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          list: () => [
            { id: 'ws-r-notes', path: remotePath, title: 'Notes', createdAt: '1', updatedAt: '2', remote: REMOTE_A },
          ],
          archivedSessionIds: [],
          delete: async () => {
            deleteCalls += 1
            return true
          },
        }
      }
      if (name === 'sessionPersistence') {
        return {
          list: async () => [{ header: { id: 's-1', cwd: remotePath, createdAt: 1000 } }],
        }
      }
      if (name === 'remoteRepoFacts') {
        return { name: 'remoteRepoFacts', version: '1', facts: factsImpl }
      }
      return undefined
    },
  })

  // AC5: provider reject
  const pErr = await buildTreePayload(
    makeCtx(async () => {
      throw new Error('ssh failure')
    }),
    { ledger, forceLocal: true, now: 10_000 },
  )
  assert.equal(pErr.projects.length, 1)
  assert.equal(pErr.projects[0].isGit, false)
  assert.equal(pErr.projects[0].flatSessions.length, 1)
  assert.equal(deleteCalls, 0)

  // AC9: provider state:'ok' repos:[]
  clearRemoteRepoFactsCache()
  const pNonGit = await buildTreePayload(
    makeCtx(async () => ({
      version: 1,
      observedAt: 20_000,
      hosts: [{ hostId: 'ssh:a', state: 'ok', livePaths: [remotePath], repos: [] }],
    })),
    { ledger, forceLocal: true, now: 20_000 },
  )
  assert.equal(pNonGit.projects.length, 1)
  assert.equal(pNonGit.projects[0].isGit, false)
  assert.equal(pNonGit.projects[0].flatSessions.length, 1)
  assert.equal(deleteCalls, 0)
})

test('2026-12-03/AC6+AC7 routes › 只读 provider 下 5 条写/本机路由全部拒绝远端路径并回 REMOTE_PATH_UNSUPPORTED', async () => {
  const tmpHome = await makeTempDir('dsh-wtg-v3-ac6-')
  const ledger = createFileLedger(tmpHome)
  const remoteMain = '/remote/host-a/Kit'
  const remoteFeat = '/remote/host-a/Kit-feat'
  let deleteCalls = 0
  let createCalls = 0

  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          list: () => [
            { id: 'ws-r-main', path: remoteMain, title: 'Kit', createdAt: '1', updatedAt: '2', remote: REMOTE_A },
            { id: 'ws-r-feat', path: remoteFeat, title: 'Kit-feat', createdAt: '1', updatedAt: '2', remote: REMOTE_A },
          ],
          archivedSessionIds: [],
          delete: async () => {
            deleteCalls += 1
            return true
          },
          create: async () => {
            createCalls += 1
            return { id: 'should-not-create' }
          },
        }
      }
      if (name === 'sessionPersistence') {
        return { list: async () => [] }
      }
      if (name === 'remoteRepoFacts') {
        return {
          name: 'remoteRepoFacts',
          version: '1',
          async facts() {
            return {
              version: 1,
              observedAt: 1000,
              hosts: [
                {
                  hostId: 'ssh:a',
                  state: 'ok',
                  livePaths: [remoteMain, remoteFeat],
                  repos: [
                    {
                      commonDir: `${remoteMain}/.git`,
                      mainPath: remoteMain,
                      worktrees: [
                        { path: remoteMain, branch: 'main', isMain: true, bare: false, exists: true },
                        { path: remoteFeat, branch: 'feat', isMain: false, bare: false, exists: true },
                      ],
                    },
                  ],
                },
              ],
            }
          },
        }
      }
      return undefined
    },
  }

  const opts = { ledger, forceLocal: true, now: 10_000 }

  // 1. /worktree-remove
  const rRemove = makeMockRes()
  await handleWorktreeRemove(ctx, rRemove.res, { path: remoteFeat }, opts)
  assert.equal(rRemove.result().status, 400)
  assert.equal(rRemove.result().body.code, 'REMOTE_PATH_UNSUPPORTED')

  // 2. /worktree-create
  const rCreate = makeMockRes()
  await handleWorktreeCreate(ctx, rCreate.res, { repoPath: remoteMain, branch: 'new-b' }, opts)
  assert.equal(rCreate.result().status, 400)
  assert.equal(rCreate.result().body.code, 'REMOTE_PATH_UNSUPPORTED')

  // 3. /worktree-branches
  const rBranches = makeMockRes()
  await handleWorktreeBranches(ctx, rBranches.res, { repoPath: remoteMain }, opts)
  assert.equal(rBranches.result().status, 400)
  assert.equal(rBranches.result().body.code, 'REMOTE_PATH_UNSUPPORTED')

  // 4. /reveal
  const rReveal = makeMockRes()
  await handleReveal(ctx, rReveal.res, { path: remoteFeat }, opts)
  assert.equal(rReveal.result().status, 400)
  assert.equal(rReveal.result().body.code, 'REMOTE_PATH_UNSUPPORTED')

  // 5. /workspace-open
  const rOpen = makeMockRes()
  await handleWorkspaceOpen(ctx, rOpen.res, { path: remoteFeat }, opts)
  assert.equal(rOpen.result().status, 400)
  assert.equal(rOpen.result().body.code, 'REMOTE_PATH_UNSUPPORTED')

  assert.equal(deleteCalls, 0, '不得调用本机 registry.delete')
  assert.equal(createCalls, 0, '不得调用本机 registry.create')
})

test('2026-12-03/AC11 routes › Phase 2 provider 提供可选写方法时 5 条路由正确按 side 委托转发', async () => {
  const tmpHome = await makeTempDir('dsh-wtg-v3-ac11-')
  const ledger = createFileLedger(tmpHome)
  const remoteMain = '/remote/host-a/Kit'
  const remoteFeat = '/remote/host-a/Kit-feat'
  let localDeleteCalls = 0
  let localCreateCalls = 0
  const calls = []

  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          list: () => [
            { id: 'ws-r-main', path: remoteMain, title: 'Kit', createdAt: '1', updatedAt: '2', remote: REMOTE_A },
          ],
          archivedSessionIds: [],
          delete: async () => {
            localDeleteCalls += 1
            return true
          },
          create: async () => {
            localCreateCalls += 1
            return { id: 'local-should-not-happen' }
          },
        }
      }
      if (name === 'sessionPersistence') {
        return { list: async () => [] }
      }
      if (name === 'remoteRepoFacts') {
        return {
          name: 'remoteRepoFacts',
          version: '1',
          async facts() {
            return {
              version: 1,
              observedAt: 1000,
              hosts: [
                {
                  hostId: 'ssh:a',
                  state: 'ok',
                  livePaths: [remoteMain],
                  repos: [
                    {
                      commonDir: `${remoteMain}/.git`,
                      mainPath: remoteMain,
                      worktrees: [
                        { path: remoteMain, branch: 'main', isMain: true, bare: false, exists: true },
                        { path: remoteFeat, branch: 'feat', isMain: false, bare: false, exists: true },
                      ],
                    },
                  ],
                },
              ],
            }
          },
          async branches(repoPath) {
            calls.push(['branches', repoPath])
            return { ok: true, branches: [{ name: 'main', kind: 'local', isCurrent: true }] }
          },
          async createWorktree(input) {
            calls.push(['createWorktree', input])
            return { ok: true, path: '/remote/host-a/Kit-new' }
          },
          async removeWorktree(input) {
            calls.push(['removeWorktree', input])
            if (!input.force) return { ok: false, needsForce: true, message: 'dirty' }
            return { ok: true }
          },
          async reveal(path) {
            calls.push(['reveal', path])
            return { ok: true }
          },
          async ensureWorkspace(input) {
            calls.push(['ensureWorkspace', input])
            return { ok: true, workspaceId: 'ws-remote-ensured' }
          },
        }
      }
      return undefined
    },
  }

  const opts = { ledger, forceLocal: true, now: 10_000 }

  // TreePayload 应声明 remoteCapabilities
  const payload = await buildTreePayload(ctx, opts)
  assert.deepEqual(payload.remoteCapabilities, {
    branches: true,
    createWorktree: true,
    removeWorktree: true,
    reveal: true,
    ensureWorkspace: true,
  })

  // 1. branches
  const rBranches = makeMockRes()
  await handleWorktreeBranches(ctx, rBranches.res, { repoPath: remoteMain }, opts)
  assert.equal(rBranches.result().status, 200)
  assert.equal(rBranches.result().body.branches[0].name, 'main')

  // 2. createWorktree (+ ensureWorkspace)
  const rCreate = makeMockRes()
  await handleWorktreeCreate(ctx, rCreate.res, { repoPath: remoteMain, branch: 'new-b' }, opts)
  assert.equal(rCreate.result().status, 200)
  assert.equal(rCreate.result().body.path, '/remote/host-a/Kit-new')
  assert.equal(rCreate.result().body.worktreePath, '/remote/host-a/Kit-new', '远端创建响应必须包含 worktreePath 供客户端 onCreated 自动展开')
  assert.equal(rCreate.result().body.workspaceId, 'ws-remote-ensured')

  // 3. removeWorktree (needsForce 透传 + force 成功 + 不碰本机 registry.delete)
  const rRemoveDirty = makeMockRes()
  await handleWorktreeRemove(ctx, rRemoveDirty.res, { path: remoteFeat }, opts)
  assert.equal(rRemoveDirty.result().status, 400)
  assert.equal(rRemoveDirty.result().body.needsForce, true)

  const rRemoveForce = makeMockRes()
  await handleWorktreeRemove(ctx, rRemoveForce.res, { path: remoteFeat, force: true }, opts)
  assert.equal(rRemoveForce.result().status, 200)

  // 4. reveal
  const rReveal = makeMockRes()
  await handleReveal(ctx, rReveal.res, { path: remoteFeat }, opts)
  assert.equal(rReveal.result().status, 200)

  // 5. workspace-open
  const rOpen = makeMockRes()
  await handleWorkspaceOpen(ctx, rOpen.res, { path: remoteFeat }, opts)
  assert.equal(rOpen.result().status, 200)
  assert.equal(rOpen.result().body.workspaceId, 'ws-remote-ensured')

  assert.equal(localDeleteCalls, 0, 'Phase 2 远程移除也不得调用本机 registry.delete')
  assert.equal(localCreateCalls, 0, 'Phase 2 远程打开也不得调用本机 registry.create')
  assert.equal(calls.length, 7)
})
