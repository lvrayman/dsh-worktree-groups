/**
 * 宿主半边的数据结构定义（契约见 `docs/INTERFACES.md` §1.1）。
 *
 * 本文件只放类型，不含任何运行时代码与 IO：T1（git 扫描 / 项目合成）、
 * T2（台账）、T3（路由）三边共享同一套结构，避免各自私造影子类型。
 */

/** 一条 git worktree 记录（来自 `git worktree list --porcelain`）。 */
export interface WorktreeEntry {
  /** 绝对路径，已归一为 POSIX 分隔符、无尾斜杠。 */
  path: string
  /** 检出的分支短名（如 "feature/ohos"）；detached 时为 undefined。 */
  branch?: string
  /** HEAD commit sha。 */
  head?: string
  /** 是否为主工作树（origin repo 本身）。 */
  isMain: boolean
  /** bare 仓条目。 */
  bare: boolean
  /** 扫描时目录是否存在（false ⇒ 已关闭 ⇒ 会话进 history 桶）。 */
  exists: boolean
}

/** 一个 git 仓的事实（按 common dir 去重后）。 */
export interface RepoInfo {
  /** 共享 .git 目录的绝对路径 —— 仓库身份键。 */
  commonDir: string
  /** 主工作树绝对路径。 */
  mainPath: string
  /** 全部 worktree，主树在首位。 */
  worktrees: WorktreeEntry[]
}

/** 远程工作区状态（v1 冻结为四态）。 */
export type WorkspaceRemoteStatus = 'connected' | 'connecting' | 'disconnected' | 'unknown'

/**
 * 远端 git 仓写操作能力声明（v3 契约 §9 Phase 2 特性探测）。
 *
 * 缺失或全 false 表示仅支持只读展示（Phase 1）；各项按 `remoteRepoFacts` 服务上对应方法是否存在填充。
 */
export interface RemoteRepoCapabilities {
  readonly branches?: boolean
  readonly createWorktree?: boolean
  readonly removeWorktree?: boolean
  readonly reveal?: boolean
  readonly ensureWorkspace?: boolean
}

/**
 * 工作区的远端身份与状态（**可选**；缺失 = 本地工作区，行为与 0.1.6 完全一致）。
 *
 * 提供方：`@local/dsh-ssh-remote`（在 `workspaceRegistry` 的合成实体上以普通属性给出）。
 * 消费者：`toWorkspaceRow`（投影）→ `buildProjects`（透传到 `ProjectNode.remote`）→ 客户端行模型。
 */
export interface WorkspaceRemoteView {
  /** 提供方标识，稳定不变。例：`'dsh-ssh-remote'`。 */
  readonly providerId: string
  /** 远端主机标识，形态由 provider 定义（本插件为 `ssh:<alias>`）。 */
  readonly hostId: string
  /** 人类可读主机名，用于行内展示。例：`'Mingjin.mac'`。 */
  readonly hostLabel: string
  /** 连接状态（v1 四态）。 */
  readonly status: WorkspaceRemoteStatus
  /** 该状态被观测到的时刻（epoch ms）。缺失时 UI 不得推断「新鲜」。 */
  readonly updatedAt?: number
}

/** 一个 dsh 工作区（宿主持久记录的投影）。 */
export interface WorkspaceRow {
  workspaceId: string
  path: string
  title: string
  createdAt: string
  updatedAt: string
  /** 可选：受信任远程工作区的远端身份与状态快照；缺失 = 本地工作区。 */
  remote?: WorkspaceRemoteView
}

/** 固定远程分区按后端提供的创建操作。 */
export interface DsRemoteSessionCreateActions {
  /** Harness 创建需要目标主机的持久原生网关。 */
  readonly sessionCreate: boolean
  /** ACP 使用独立的远程会话工具。 */
  readonly acpSessionCreate: boolean
}

/** 一个会话行（宿主 sessions 快照的投影）。 */
export interface SessionRow {
  sessionId: string
  updatedAt: number
  /**
   * 会话**最后更新时间**：`max(updatedAt, 宿主 session/event 记录的最大 event.time)`，
   * 恒为有限数字且 `>= updatedAt`（2026-10-29 RAS1–RAS4）。
   *
   * 由 `src/activity.ts#attachLastActivityTimes` 在 `buildSessionRows` 末尾补齐，
   * 并沿 `parentSessionId` 把子代理活动传播到祖先。**只有「最近」分区消费它排序**；
   * 工作区树的容器顺序 / 手动排序 / 顶部区仍使用 `updatedAt`。
   */
  lastActivityAt: number
  running: boolean
  blank: boolean
  cwd?: string
  parentSessionId?: string
  /** 来源由宿主提供，只有 'subagent' 表示子代理。 */
  origin?: string
  pendingInteraction?: string
  completed?: boolean
  runningSubagents?: number
  title?: string
}

/** 侧栏树的一个 worktree 节点。 */
export interface WorktreeNode {
  path: string
  branch?: string
  isMain: boolean
  exists: boolean
  /** 已注册的 dsh 工作区 id；未注册为 undefined（懒注册）。 */
  workspaceId?: string
  title: string
  sessions: SessionRow[]
}

/** 侧栏树的一个项目节点 = 一个 git common dir（或一个非 git 工作区）。 */
export interface ProjectNode {
  /** commonDir；非 git 工作区用 `ws:<workspaceId>`。 */
  key: string
  isGit: boolean
  title: string
  mainPath?: string
  worktrees: WorktreeNode[]
  /** 已关闭 worktree 的会话（history-worktree-session 桶）。 */
  history: SessionRow[]
  /** 非 git 工作区：会话直接挂项目下（不展开 worktree 子行）。 */
  flatSessions: SessionRow[]
  /** 可选：受信任远程工作区的远端身份与状态快照；缺失 = 本地项目。 */
  remote?: WorkspaceRemoteView
}

/** 仓库的单个分支条目（供 IDEA 风格新建 worktree 弹窗的 `From branch` 下拉使用）。 */
export interface BranchEntry {
  /** 分支短名（如 `master`、`feature/ohos`、`origin/main`）。 */
  name: string
  /** `'local'`（`refs/heads/*`）或 `'remote'`（`refs/remotes/*`）。 */
  kind: 'local' | 'remote'
  /** 若该本地分支已在某个 worktree 检出，记录该 worktree 的目录名（basename）。 */
  checkedOutWorktreeName?: string
  /** 若该本地分支已在某个 worktree 检出，记录该 worktree 的归一化绝对路径。 */
  checkedOutWorktreePath?: string
  /** 是否为 `repoPath` 当前检出的分支。 */
  isCurrent?: boolean
}

/** 已归档的工作空间摘要（2026-10-21 WSR1/WSR2，供设置页展示与恢复）。 */
export interface ArchivedProjectRow {
  /** 项目键（git 为 commonDir，非 git 为 `ws:<workspaceId>`）。 */
  key: string
  /** 显示名称。 */
  title: string
  /** 主目录路径（git 为 mainPath，非 git 为工作区路径）。 */
  path?: string
  /** 是否为 git 工作空间。 */
  isGit: boolean
  /** 归档时间戳（epoch ms）。 */
  archivedAt: number
}

/** 已连接远程主机分区（`ds-harness-remote`）供「最近」分区汇总的顶层会话条目。 */
export interface RecentRemoteSessionInput {
  readonly hostId: string
  readonly hostName: string
  readonly backend: string
  readonly workspaceId: string
  readonly workspaceTitle: string
  readonly workspacePath: string
  readonly sessionId: string
  readonly title: string
  readonly updatedAt?: number
  readonly lastActivityAt?: number
  readonly running: boolean
  readonly completed: boolean
  readonly blank: boolean
  readonly pendingInteraction?: string
  readonly subagentCount: number
  readonly isCurrent: boolean
  readonly pinned?: boolean
}

