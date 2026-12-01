/**
 * 远程工作区实时状态轮询与视觉映射（纯逻辑，零 React / DOM / 宿主依赖）。
 *
 * 契约依据：`REMOTE-WORKSPACE-CONTRACT.md` v1 §4.2.4、§4.3.2、§4.3.4、§5.2。
 */

import type { Translate } from './locales.js'
import type { WorkspaceRemoteStatus, WorkspaceRemoteView } from './types.js'

/** `@local/dsh-ssh-remote` 提供的只读主机列表路由。 */
export const REMOTE_HOSTS_ROUTE = '/api/dsh-ssh-remote/hosts'

/** 侧栏可见且页面在前台时的轮询周期（ms）。 */
export const REMOTE_POLL_INTERVAL_MS = 5000

/** 连续轮询失败达到该阈值后，所有远程工作区回退为 `'unknown'`（= 15s）。 */
export const REMOTE_FAILURE_THRESHOLD = 3

/** SSH provider 的 `hostId` 前缀。 */
export const REMOTE_HOST_ID_PREFIX = 'ssh:'

const VALID_STATUSES: ReadonlySet<string> = new Set<WorkspaceRemoteStatus>([
  'connected',
  'connecting',
  'disconnected',
  'unknown',
])

/** 校验一个值是否是合法的 v1 四态。 */
export function isRemoteStatus(value: unknown): value is WorkspaceRemoteStatus {
  return typeof value === 'string' && VALID_STATUSES.has(value)
}

/** 把 `hostId`（如 `'ssh:Mingjin.mac'`）转为 `/hosts` 响应里的 `alias`。 */
export function hostIdToAlias(hostId: string): string {
  return hostId.startsWith(REMOTE_HOST_ID_PREFIX)
    ? hostId.slice(REMOTE_HOST_ID_PREFIX.length)
    : hostId
}

/**
 * 把 `@local/dsh-ssh-remote` 内部的 5 相 `runtime.phase` 映射到 v1 四态。
 *
 * - `failed` 折叠为 `disconnected`；
 * - 任何未知取值（含未来 minor 扩展）收敛为 `unknown`，永不抛错。
 */
export function mapRuntimePhaseToStatus(phase: unknown): WorkspaceRemoteStatus {
  if (phase === 'connected') return 'connected'
  if (phase === 'connecting') return 'connecting'
  if (phase === 'disconnected' || phase === 'failed') return 'disconnected'
  return 'unknown'
}

/**
 * 解析 `GET /api/dsh-ssh-remote/hosts` 的响应体为 `alias → WorkspaceRemoteStatus` 映射表。
 * 形状不符或 `ok !== true` 时返回空表，不抛错。
 */
export function parseRemoteHostsResponse(body: unknown): Map<string, WorkspaceRemoteStatus> {
  const result = new Map<string, WorkspaceRemoteStatus>()
  if (body === null || typeof body !== 'object') return result
  const record = body as Record<string, unknown>
  if (record['ok'] !== true || !Array.isArray(record['hosts'])) return result

  for (const item of record['hosts']) {
    if (item === null || typeof item !== 'object') continue
    const host = item as Record<string, unknown>
    const alias = typeof host['alias'] === 'string' ? host['alias'].trim() : ''
    if (alias === '') continue
    const runtime = host['runtime']
    const phase =
      runtime !== null && typeof runtime === 'object'
        ? (runtime as Record<string, unknown>)['phase']
        : undefined
    result.set(alias, mapRuntimePhaseToStatus(phase))
  }
  return result
}

/**
 * 解析某个远程工作区的最终呈现状态。
 *
 * 优先级（契约 §4.2.4）：
 * 1. 连续轮询失败 `>= REMOTE_FAILURE_THRESHOLD` ⇒ `'unknown'`；
 * 2. 轮询最新响应命中 `alias` ⇒ 轮询值；
 * 3. 实体上的 `remote.status` 快照（合法四态内）⇒ 快照值；
 * 4. 其余（含未来 minor 扩展的未知状态）⇒ `'unknown'`。
 */
export function resolveRemoteStatus(
  remote: WorkspaceRemoteView,
  polledByAlias: ReadonlyMap<string, WorkspaceRemoteStatus> | null,
  consecutiveFailures: number,
): WorkspaceRemoteStatus {
  if (consecutiveFailures >= REMOTE_FAILURE_THRESHOLD) return 'unknown'
  if (polledByAlias !== null) {
    const alias = hostIdToAlias(remote.hostId)
    const polled = polledByAlias.get(alias)
    if (polled !== undefined) return polled
  }
  return isRemoteStatus(remote.status) ? remote.status : 'unknown'
}

/** 判断项目列表里是否至少有一个远程工作区（决定是否启动轮询）。 */
export function hasRemoteProjects(projects: readonly { remote?: WorkspaceRemoteView }[]): boolean {
  for (const project of projects) {
    if (project.remote !== undefined) return true
  }
  return false
}

/**
 * 把轮询得到的实时状态覆盖到 `projects` 列表上（纯函数，引用稳定）。
 *
 * 没有任何项目状态发生变化时**返回原数组引用**，防止 5s 轮询触发无意义的整树重绘。
 */
export function applyRemoteStatusOverlay<T extends { remote?: WorkspaceRemoteView }>(
  projects: readonly T[],
  polledByAlias: ReadonlyMap<string, WorkspaceRemoteStatus> | null,
  consecutiveFailures: number,
): readonly T[] {
  let changed = false
  const next = projects.map((project) => {
    if (project.remote === undefined) return project
    const nextStatus = resolveRemoteStatus(project.remote, polledByAlias, consecutiveFailures)
    if (nextStatus === project.remote.status) return project
    changed = true
    return {
      ...project,
      remote: {
        ...project.remote,
        status: nextStatus,
      },
    }
  })
  return changed ? next : projects
}

/** 四态对应的 tooltip / `aria-label` 文案（方案 A：非交互点，使用 `remote.disconnectedNoAction`）。 */
export function remoteStatusLabel(
  status: WorkspaceRemoteStatus,
  hostLabel: string,
  t: Translate,
): string {
  switch (status) {
    case 'connected':
      return t('remote.connected', { host: hostLabel })
    case 'connecting':
      return t('remote.connecting')
    case 'disconnected':
      return t('remote.disconnectedNoAction')
    case 'unknown':
    default:
      return t('remote.unknown')
  }
}

/** 四态对应的状态点颜色（DSH theme token + hex 兜底，契约 §4.3.2）。 */
export function remoteStatusColor(status: WorkspaceRemoteStatus): string {
  switch (status) {
    case 'connected':
      return 'var(--dsw-alias-state-success-primary, #22C55E)'
    case 'connecting':
      return 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, #F59E0B))'
    case 'disconnected':
      return 'var(--dsw-alias-state-error-primary, #EF4444)'
    case 'unknown':
    default:
      return 'var(--dsw-alias-state-idle-primary, #9CA3AF)'
  }
}

/** 比较两份轮询状态映射表是否逐项相等（用于避免无变化的 setState）。 */
export function remoteStatusMapsEqual(
  a: ReadonlyMap<string, WorkspaceRemoteStatus> | null,
  b: ReadonlyMap<string, WorkspaceRemoteStatus> | null,
): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  if (a.size !== b.size) return false
  for (const [key, value] of a) {
    if (b.get(key) !== value) return false
  }
  return true
}
