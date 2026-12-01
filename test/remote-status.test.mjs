/**
 * 2026-12-01 单测：`src/remote-status.ts`（远程工作区实时状态轮询与视觉映射纯逻辑）。
 *
 * 覆盖契约 §4.2.4（hostId→alias、五相→四态、覆盖优先级、连续失败阈值、引用稳定性）
 * 与 §4.3.2 / §4.3.4（四态颜色 token+hex 兜底、四态文案、prefers-reduced-motion）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createT, zh } from '../lib/locales.js'
import {
  REMOTE_FAILURE_THRESHOLD,
  REMOTE_HOSTS_ROUTE,
  REMOTE_POLL_INTERVAL_MS,
  applyRemoteStatusOverlay,
  hasRemoteProjects,
  hostIdToAlias,
  mapRuntimePhaseToStatus,
  parseRemoteHostsResponse,
  remoteStatusColor,
  remoteStatusLabel,
  resolveRemoteStatus,
} from '../lib/remote-status.js'

const t = createT(zh)

test('2026-12-01/RS1 常量与 hostIdToAlias 映射（去 ssh: 前缀）', () => {
  assert.equal(REMOTE_HOSTS_ROUTE, '/api/dsh-ssh-remote/hosts')
  assert.equal(REMOTE_POLL_INTERVAL_MS, 5000)
  assert.equal(REMOTE_FAILURE_THRESHOLD, 3)

  assert.equal(hostIdToAlias('ssh:Mingjin.mac'), 'Mingjin.mac')
  assert.equal(hostIdToAlias('ssh:box-1'), 'box-1')
  assert.equal(hostIdToAlias('plain-host'), 'plain-host')
})

test('2026-12-01/RS2 mapRuntimePhaseToStatus：五相映射到 v1 四态（failed → disconnected，未知 → unknown）', () => {
  assert.equal(mapRuntimePhaseToStatus('connected'), 'connected')
  assert.equal(mapRuntimePhaseToStatus('connecting'), 'connecting')
  assert.equal(mapRuntimePhaseToStatus('disconnected'), 'disconnected')
  assert.equal(mapRuntimePhaseToStatus('failed'), 'disconnected')
  assert.equal(mapRuntimePhaseToStatus('unknown'), 'unknown')
  assert.equal(mapRuntimePhaseToStatus('future-phase'), 'unknown')
  assert.equal(mapRuntimePhaseToStatus(undefined), 'unknown')
})

test('2026-12-01/RS3 parseRemoteHostsResponse：从 /api/dsh-ssh-remote/hosts 提取 alias → status', () => {
  const map = parseRemoteHostsResponse({
    ok: true,
    entry: 'dsh-ssh-remote',
    hosts: [
      { alias: 'Mingjin.mac', runtime: { phase: 'connected', tone: 'success' } },
      { alias: 'anker-remote', runtime: { phase: 'connecting', tone: 'warning' } },
      { alias: 'broken-box', runtime: { phase: 'failed', tone: 'error' } },
      { alias: 'never-tried', runtime: { phase: 'unknown', tone: 'muted' } },
      { alias: '', runtime: { phase: 'connected' } },
      null,
    ],
  })

  assert.equal(map.size, 4)
  assert.equal(map.get('Mingjin.mac'), 'connected')
  assert.equal(map.get('anker-remote'), 'connecting')
  assert.equal(map.get('broken-box'), 'disconnected')
  assert.equal(map.get('never-tried'), 'unknown')

  assert.equal(parseRemoteHostsResponse(null).size, 0)
  assert.equal(parseRemoteHostsResponse({ ok: false, hosts: [] }).size, 0)
})

test('2026-12-01/RS4 resolveRemoteStatus：覆盖优先级（轮询 > 快照 > unknown）与连续失败 ≥3 次回退 unknown', () => {
  const remote = {
    providerId: 'dsh-ssh-remote',
    hostId: 'ssh:Mingjin.mac',
    hostLabel: 'Mingjin.mac',
    status: 'connected',
  }
  const polled = new Map([['Mingjin.mac', 'connecting']])

  // 轮询未曾成功（null）⇒ 回退实体快照
  assert.equal(resolveRemoteStatus(remote, null, 0), 'connected')
  // 轮询最新响应优先于快照
  assert.equal(resolveRemoteStatus(remote, polled, 0), 'connecting')
  // 单次/两次失败仍保留上次轮询值（< 3 周期）
  assert.equal(resolveRemoteStatus(remote, polled, 1), 'connecting')
  assert.equal(resolveRemoteStatus(remote, polled, 2), 'connecting')
  // 连续失败 ≥3 次 ⇒ unknown
  assert.equal(resolveRemoteStatus(remote, polled, 3), 'unknown')
  assert.equal(resolveRemoteStatus(remote, null, 3), 'unknown')
  // 恢复成功后立即回到真实值
  assert.equal(resolveRemoteStatus(remote, new Map([['Mingjin.mac', 'disconnected']]), 0), 'disconnected')
  // 未知扩展状态（minor 兼容 §5.2）⇒ 当 unknown 渲染，不抛错
  assert.equal(resolveRemoteStatus({ ...remote, status: 'reconnecting' }, null, 0), 'unknown')
})

test('2026-12-01/RS5 applyRemoteStatusOverlay：状态未变化时保持原数组与对象引用不变（零无意义重绘）', () => {
  const localProj = { key: '/repo/.git', isGit: true, title: 'Repo', worktrees: [], history: [], flatSessions: [] }
  const remoteProj = {
    key: 'ws:r1',
    isGit: false,
    title: 'ESIotKit',
    worktrees: [],
    history: [],
    flatSessions: [],
    remote: { providerId: 'dsh-ssh-remote', hostId: 'ssh:Mingjin.mac', hostLabel: 'Mingjin.mac', status: 'connected' },
  }
  const projects = [localProj, remoteProj]

  assert.equal(hasRemoteProjects([localProj]), false)
  assert.equal(hasRemoteProjects(projects), true)

  // 状态相同 ⇒ 返回原数组引用
  const same = applyRemoteStatusOverlay(projects, new Map([['Mingjin.mac', 'connected']]), 0)
  assert.equal(same, projects)
  assert.equal(same[1], remoteProj)

  // 状态变化 ⇒ 只替换变更的远程项目，本地项目保持原引用
  const updated = applyRemoteStatusOverlay(projects, new Map([['Mingjin.mac', 'connecting']]), 0)
  assert.notEqual(updated, projects)
  assert.equal(updated[0], localProj)
  assert.notEqual(updated[1], remoteProj)
  assert.equal(updated[1].remote.status, 'connecting')
  assert.equal(updated[1].remote.hostLabel, 'Mingjin.mac')
})

test('2026-12-01/RS6 remoteStatusLabel & remoteStatusColor：四态文案与 token+hex 颜色', () => {
  assert.equal(remoteStatusLabel('connected', 'Mingjin.mac', t), '已连接 · Mingjin.mac')
  assert.equal(remoteStatusLabel('connecting', 'Mingjin.mac', t), '连接中…')
  assert.equal(remoteStatusLabel('disconnected', 'Mingjin.mac', t), '未连接 · 在「SSH 远程主机」面板重连')
  assert.equal(remoteStatusLabel('unknown', 'Mingjin.mac', t), '状态未知')

  assert.equal(remoteStatusColor('connected'), 'var(--dsw-alias-state-success-primary, #22C55E)')
  assert.equal(
    remoteStatusColor('connecting'),
    'var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, #F59E0B))',
  )
  assert.equal(remoteStatusColor('disconnected'), 'var(--dsw-alias-state-error-primary, #EF4444)')
  assert.equal(remoteStatusColor('unknown'), 'var(--dsw-alias-state-idle-primary, #9CA3AF)')
})
