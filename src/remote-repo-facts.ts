/**
 * 远程 git 仓事实接缝（v3 契约 §4.1 / §4.2.1 / §9）。
 *
 * 通过 Cordis 可选服务 `remoteRepoFacts` 获取远端主机的 git 仓事实（只读 `facts()`），
 * 并按特性探测暴露可选的 Phase 2 写方法（`branches` / `createWorktree` / `removeWorktree` /
 * `reveal` / `ensureWorkspace`）。
 *
 * 设计约束：
 * - **永不抛错**：服务缺席、响应非法、单主机失败、超时均降级处理；
 * - **形状校验**：任一条 host/repo/worktree 字段不合法就丢弃该条，不整包失败；
 * - **缓存键含 `remote.status`**：避免断线→重连返回过期缓存；正缓存 30 s、失败负缓存 15 s；
 * - **单次超时 2.5 s**：不拖慢 `/tree` 5 s 轮询。
 */

import type { Context } from '@deepseek-ai/cordis'

import { normalizePath } from './git.js'

import type { BranchEntry, RemoteRepoCapabilities, WorkspaceRow, WorktreeEntry } from './types.js'

/** Cordis 服务名（独立于 `dshSshRemote`，provider 中立）。 */
export const REMOTE_REPO_FACTS_SERVICE = 'remoteRepoFacts'

/** `state === 'ok'` 的正缓存 TTL（30 s，与 `REMOTE_REPO_SCAN_CACHE_TTL_MS` 对齐）。 */
export const REMOTE_REPO_FACTS_CACHE_TTL_MS = 30_000

/** `state !== 'ok'` 或超时/抛错的负缓存 TTL（15 s）。 */
export const REMOTE_REPO_FACTS_ERROR_TTL_MS = 15_000

/** 单次 `facts()` 请求硬超时（2.5 s）。 */
export const REMOTE_REPO_FACTS_TIMEOUT_MS = 2_500

export interface RemoteRepoFactsQuery {
  readonly targets: readonly { readonly hostId: string; readonly path: string }[]
  readonly now?: number
}

export interface RemoteRepoFactsRepo {
  readonly commonDir: string
  readonly mainPath: string
  readonly worktrees: readonly WorktreeEntry[]
}

export type RemoteHostRepoFactsState = 'ok' | 'offline' | 'unsupported'

export interface RemoteHostRepoFacts {
  readonly hostId: string
  readonly state: RemoteHostRepoFactsState
  readonly livePaths: readonly string[]
  readonly repos: readonly RemoteRepoFactsRepo[]
  readonly error?: string
}

export interface RemoteRepoFacts {
  readonly version: 1
  readonly observedAt: number
  readonly hosts: readonly RemoteHostRepoFacts[]
}

export interface RemoteRepoFactsService {
  readonly name?: string
  readonly version?: string
  facts(query: RemoteRepoFactsQuery, signal?: AbortSignal): Promise<RemoteRepoFacts>
  // Phase 2 可选写方法（特性探测：typeof service[method] === 'function'）
  branches?: (repoPath: string) => Promise<{ ok: boolean; branches?: BranchEntry[]; message?: string }>
  createWorktree?: (input: {
    repoPath: string
    branch: string
    createBranch?: boolean
    baseRef?: string
    targetPath?: string
  }) => Promise<{ ok: boolean; path?: string; message?: string }>
  removeWorktree?: (input: {
    repoPath: string
    path: string
    force?: boolean
  }) => Promise<{ ok: boolean; needsForce?: boolean; message?: string }>
  reveal?: (path: string) => Promise<{ ok: boolean; message?: string }>
  ensureWorkspace?: (input: {
    hostId: string
    path: string
    title?: string
  }) => Promise<{ ok: boolean; workspaceId?: string; message?: string }>
}

export interface LoadRemoteRepoFactsOptions {
  /** 仅用于测试加速超时分支；生产默认 {@link REMOTE_REPO_FACTS_TIMEOUT_MS}。 */
  timeoutMs?: number
}

interface CacheEntry {
  readonly host: RemoteHostRepoFacts
  readonly expiresAt: number
}

const hostFactsCache = new Map<string, CacheEntry>()

/** 清空进程内远程仓事实缓存（供测试隔离与 Phase 2 写操作后失效使用）。 */
export function clearRemoteRepoFactsCache(): void {
  hostFactsCache.clear()
}

/** 两段式获取可选服务（与 `routes.ts#getOptionalService` 同口径）。 */
export function getRemoteRepoFactsService(ctx: Context): RemoteRepoFactsService | undefined {
  let service: unknown
  try {
    const get = (ctx as unknown as { get?: (name: string) => unknown }).get
    if (typeof get === 'function') service = get.call(ctx, REMOTE_REPO_FACTS_SERVICE)
  } catch {
    // 忽略并走属性回退
  }
  if (service === undefined) {
    try {
      service = (ctx as unknown as Record<string, unknown>)[REMOTE_REPO_FACTS_SERVICE]
    } catch {
      service = undefined
    }
  }
  if (typeof service !== 'object' || service === null) return undefined
  if (typeof (service as { facts?: unknown }).facts !== 'function') return undefined
  return service as RemoteRepoFactsService
}

/** 特性探测：识别 `remoteRepoFacts` 服务是否提供 Phase 2 可选方法；全缺时返回 `undefined`。 */
export function detectRemoteRepoCapabilities(
  service: RemoteRepoFactsService | undefined,
): RemoteRepoCapabilities | undefined {
  if (service === undefined) return undefined
  const branches = typeof service.branches === 'function'
  const createWorktree = typeof service.createWorktree === 'function'
  const removeWorktree = typeof service.removeWorktree === 'function'
  const reveal = typeof service.reveal === 'function'
  const ensureWorkspace = typeof service.ensureWorkspace === 'function'
  if (!branches && !createWorktree && !removeWorktree && !reveal && !ensureWorkspace) return undefined
  return {
    ...(branches ? { branches: true } : {}),
    ...(createWorktree ? { createWorktree: true } : {}),
    ...(removeWorktree ? { removeWorktree: true } : {}),
    ...(reveal ? { reveal: true } : {}),
    ...(ensureWorkspace ? { ensureWorkspace: true } : {}),
  }
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function isValidHostId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('|')
}

function isValidState(value: unknown): value is RemoteHostRepoFactsState {
  return value === 'ok' || value === 'offline' || value === 'unsupported'
}

function normalizeWorktreeEntry(raw: unknown): WorktreeEntry | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Record<string, unknown>
  const path = nonEmptyString(rec['path'])
  if (path === undefined) return undefined
  if (typeof rec['isMain'] !== 'boolean' || typeof rec['bare'] !== 'boolean' || typeof rec['exists'] !== 'boolean') {
    return undefined
  }
  const branch = nonEmptyString(rec['branch'])
  const head = nonEmptyString(rec['head'])
  return {
    path: normalizePath(path),
    ...(branch === undefined ? {} : { branch }),
    ...(head === undefined ? {} : { head }),
    isMain: rec['isMain'],
    bare: rec['bare'],
    exists: rec['exists'],
  }
}

function normalizeRepo(raw: unknown): RemoteRepoFactsRepo | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Record<string, unknown>
  const commonDir = nonEmptyString(rec['commonDir'])
  const mainPath = nonEmptyString(rec['mainPath'])
  if (commonDir === undefined || mainPath === undefined) return undefined
  if (!Array.isArray(rec['worktrees'])) return undefined
  const worktrees: WorktreeEntry[] = []
  for (const item of rec['worktrees']) {
    const normalized = normalizeWorktreeEntry(item)
    if (normalized !== undefined) worktrees.push(normalized)
  }
  return {
    commonDir: normalizePath(commonDir),
    mainPath: normalizePath(mainPath),
    worktrees,
  }
}

function normalizeHostFacts(raw: unknown): RemoteHostRepoFacts | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Record<string, unknown>
  const hostId = rec['hostId']
  const state = rec['state']
  if (!isValidHostId(hostId) || !isValidState(state)) return undefined
  const livePaths: string[] = []
  if (state === 'ok' && Array.isArray(rec['livePaths'])) {
    const seen = new Set<string>()
    for (const item of rec['livePaths']) {
      const p = nonEmptyString(item)
      if (p === undefined) continue
      const norm = normalizePath(p)
      if (seen.has(norm)) continue
      seen.add(norm)
      livePaths.push(norm)
    }
  }
  const repos: RemoteRepoFactsRepo[] = []
  if (state === 'ok' && Array.isArray(rec['repos'])) {
    for (const item of rec['repos']) {
      const normalized = normalizeRepo(item)
      if (normalized !== undefined) repos.push(normalized)
    }
  }
  const error = nonEmptyString(rec['error'])
  return {
    hostId,
    state,
    livePaths,
    repos,
    ...(error === undefined ? {} : { error }),
  }
}

/** 构造单主机的缓存键：含 `hostId`、全部工作区的 `workspaceId/path/remote.status`。 */
function hostCacheKey(hostId: string, workspaces: readonly WorkspaceRow[]): string {
  const sig = workspaces
    .map((w) => `${w.workspaceId}\u0001${normalizePath(w.path)}\u0001${w.remote?.status ?? 'unknown'}`)
    .sort()
    .join('\u0002')
  return `${hostId}\u0000${sig}`
}

/**
 * 并行查询远端工作区对应的 git 仓事实。
 *
 * - 无远程工作区或无 `remoteRepoFacts` 服务 ⇒ 返回 `undefined`（100% 兼容 0.1.7）。
 * - 任一主机失败/超时 ⇒ 折算为 `{ hostId, state: 'offline', livePaths: [], repos: [] }`，永不 reject。
 */
export async function loadRemoteRepoFacts(
  ctx: Context,
  remoteWorkspaces: readonly WorkspaceRow[],
  now: number,
  signal?: AbortSignal,
  options: LoadRemoteRepoFactsOptions = {},
): Promise<RemoteRepoFacts | undefined> {
  if (remoteWorkspaces.length === 0) return undefined
  const service = getRemoteRepoFactsService(ctx)
  if (service === undefined) return undefined

  // 按 hostId 分组（过滤非法 hostId）
  const byHost = new Map<string, WorkspaceRow[]>()
  for (const ws of remoteWorkspaces) {
    const hostId = ws.remote?.hostId
    if (!isValidHostId(hostId)) continue
    const list = byHost.get(hostId)
    if (list === undefined) byHost.set(hostId, [ws])
    else list.push(ws)
  }
  if (byHost.size === 0) return undefined

  const cachedHosts = new Map<string, RemoteHostRepoFacts>()
  const uncachedHosts: string[] = []
  const cacheKeys = new Map<string, string>()

  for (const [hostId, list] of byHost) {
    const key = hostCacheKey(hostId, list)
    cacheKeys.set(hostId, key)
    const entry = hostFactsCache.get(key)
    if (entry !== undefined && now < entry.expiresAt) {
      cachedHosts.set(hostId, entry.host)
    } else {
      uncachedHosts.push(hostId)
    }
  }

  let observedAt = now
  if (uncachedHosts.length > 0) {
    const targets: { hostId: string; path: string }[] = []
    for (const hostId of uncachedHosts) {
      const seenPaths = new Set<string>()
      for (const ws of byHost.get(hostId) ?? []) {
        const p = normalizePath(ws.path)
        if (seenPaths.has(p)) continue
        seenPaths.add(p)
        targets.push({ hostId, path: p })
      }
    }

    const timeoutMs = options.timeoutMs ?? REMOTE_REPO_FACTS_TIMEOUT_MS
    const controller = new AbortController()
    const onAbort = (): void => {
      controller.abort()
    }
    if (signal?.aborted) {
      controller.abort()
    } else {
      signal?.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => {
      controller.abort()
    }, timeoutMs)

    const fetchedByHost = new Map<string, RemoteHostRepoFacts>()
    try {
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => {
            reject(new Error('remoteRepoFacts timeout or aborted'))
          },
          { once: true },
        )
      })
      const raw = await Promise.race([service.facts({ targets, now }, controller.signal), timeoutPromise])
      if (typeof raw === 'object' && raw !== null) {
        const rec = raw as unknown as Record<string, unknown>
        if (typeof rec['observedAt'] === 'number' && Number.isFinite(rec['observedAt'])) {
          observedAt = rec['observedAt']
        }
        if (Array.isArray(rec['hosts'])) {
          for (const item of rec['hosts']) {
            const normalized = normalizeHostFacts(item)
            if (normalized !== undefined) fetchedByHost.set(normalized.hostId, normalized)
          }
        }
      }
    } catch {
      // 任何异常/超时均折算为 offline（下面对未命中主机补全）
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    for (const hostId of uncachedHosts) {
      const host = fetchedByHost.get(hostId) ?? {
        hostId,
        state: 'offline' as const,
        livePaths: [],
        repos: [],
      }
      const ttl = host.state === 'ok' ? REMOTE_REPO_FACTS_CACHE_TTL_MS : REMOTE_REPO_FACTS_ERROR_TTL_MS
      const key = cacheKeys.get(hostId)
      if (key !== undefined) {
        hostFactsCache.set(key, { host, expiresAt: now + ttl })
      }
      cachedHosts.set(hostId, host)
    }
  }

  const hosts: RemoteHostRepoFacts[] = []
  for (const hostId of byHost.keys()) {
    const host = cachedHosts.get(hostId)
    if (host !== undefined) hosts.push(host)
  }

  return { version: 1, observedAt, hosts }
}
