import type { ReactNode } from 'react'
import { jsx as jsxRaw, jsxs as jsxsRaw } from 'react/jsx-runtime'

const jsx = jsxRaw as any
const jsxs = jsxsRaw as any

/** 文件夹图标右下角 12×12 远程小地球角标（白底、继承颜色线框，`aria-hidden="true"`）。 */
export function renderRemoteGlobeBadge(): ReactNode {
  return jsx('span', {
    'data-remote-badge': 'true',
    'aria-hidden': 'true',
    style: {
      position: 'absolute',
      right: -2,
      bottom: -2,
      width: 12,
      height: 12,
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      pointerEvents: 'none',
      filter: 'drop-shadow(0 0 1px rgba(0,0,0,.45))',
    },
    children: jsx('svg', {
      width: 12,
      height: 12,
      viewBox: '0 0 12 12',
      fill: 'none',
      'aria-hidden': 'true',
      children: jsxs('g', {
        children: [
          jsx('circle', { cx: 6, cy: 6, r: 5.5, fill: '#fff' }, 'backing'),
          jsx('circle', { cx: 6, cy: 6, r: 4.5, fill: '#fff', stroke: 'currentColor', strokeWidth: 0.9 }, 'outer'),
          jsx('ellipse', { cx: 6, cy: 6, rx: 2.1, ry: 4.5, fill: 'none', stroke: 'currentColor', strokeWidth: 0.9 }, 'meridian'),
          jsx('line', { x1: 1.6, y1: 6, x2: 10.4, y2: 6, stroke: 'currentColor', strokeWidth: 0.9 }, 'equator'),
        ],
      }),
    }),
  }, 'remote-badge')
}

export function renderRemoteFolderIcon(folderIcon: ReactNode): ReactNode {
  return jsxs('span', {
    style: { position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16, flexShrink: 0 },
    children: [folderIcon, renderRemoteGlobeBadge()],
  })
}

/** 「最近」分区远程会话行内 12×12 线性地球图标（无白底遮罩、继承颜色线框，`aria-hidden="true"`）。 */
export function renderRemoteSessionIcon(): ReactNode {
  return jsx('span', {
    'data-remote-session-icon': 'true',
    'aria-hidden': 'true',
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: 12,
      height: 12,
      flex: 'none',
      color: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-dimmed))',
      pointerEvents: 'none',
    },
    children: jsx('svg', {
      width: 12,
      height: 12,
      viewBox: '0 0 12 12',
      fill: 'none',
      'aria-hidden': 'true',
      children: jsxs('g', {
        children: [
          jsx('circle', { cx: 6, cy: 6, r: 4.5, fill: 'none', stroke: 'currentColor', strokeWidth: 0.9 }, 'outer'),
          jsx('ellipse', { cx: 6, cy: 6, rx: 2.1, ry: 4.5, fill: 'none', stroke: 'currentColor', strokeWidth: 0.9 }, 'meridian'),
          jsx('line', { x1: 1.6, y1: 6, x2: 10.4, y2: 6, stroke: 'currentColor', strokeWidth: 0.9 }, 'equator'),
        ],
      }),
    }),
  }, 'remote-session-icon')
}
