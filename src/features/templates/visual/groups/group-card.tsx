import { useState } from 'react'
import { useSortable } from '@dnd-kit/react/sortable'
import { Boxes, ChevronDown, CircleAlert, Edit2, Eye, GripVertical, Network, Radio, Server, Trash2 } from 'lucide-react'
import { AppDialog, IconButton } from '@/components/app-primitives'
import { Badge } from '@/components/ui/badge'
import { SourceSlotTag } from '@/components/source-slot-tag'
import { cn } from '@/lib/utils'
import { memberLabel, type ProxyGroupDraft, type SourceSlotDraft, type VisualIssue } from '../model'
import { GroupDialog } from './group-dialog'

export function GroupCard({
  group,
  groups,
  sourceSlots,
  issues = [],
  index,
  forceExpandNonce,
  onSave,
  onDelete,
}: {
  group: ProxyGroupDraft
  groups: ProxyGroupDraft[]
  sourceSlots: SourceSlotDraft[]
  issues?: VisualIssue[]
  index: number
  forceExpandNonce?: number
  onSave: (group: ProxyGroupDraft) => void
  onDelete: () => void
}) {
  const [view, setView] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [prevExpandNonce, setPrevExpandNonce] = useState(forceExpandNonce)
  if (forceExpandNonce !== undefined && forceExpandNonce !== prevExpandNonce) {
    setPrevExpandNonce(forceExpandNonce)
    setExpanded(true)
  }
  const { ref, handleRef, isDragging } = useSortable({
    id: group.id,
    index,
  })
  const groupErrors = issues.filter((issue) => issue.level === 'error')
  const hasError = groupErrors.length > 0

  return (
    <article
      id={`template-group-${group.id}`}
      tabIndex={-1}
      ref={ref}
      className={cn(
        'template-visual-card template-locate-target',
        isDragging && 'template-card-dragging',
        hasError && 'template-rule-issue',
      )}
    >
      <header className="template-visual-card-header">
        <div
          ref={handleRef}
          className="template-drag-handle"
          title="拖拽排序"
          aria-label="拖拽排序"
          onClick={(e) => e.stopPropagation()}
        >
          <GripVertical className="template-drag-icon" />
        </div>
        <div
          className="template-group-header-info"
          role="button"
          tabIndex={0}
          onClick={() => setExpanded((prev) => !prev)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              setExpanded((prev) => !prev)
            }
          }}
        >
          <ChevronDown className={cn('template-collapse-icon', expanded && 'expanded')} />
          <strong>{group.name || '未命名代理组'}</strong>
          <Badge variant="secondary">{group.type}</Badge>
          {groupErrors.length > 0 ? (
            <span
              className="flex items-center gap-1 min-w-0 text-xs text-destructive"
              title={groupErrors.map((issue) => issue.message).join('\n')}
            >
              <CircleAlert className="size-3.5 shrink-0" />
              <span className="truncate max-w-[200px] sm:max-w-[320px]">{groupErrors[0].message}</span>
            </span>
          ) : (
            !expanded && (
              <span className="template-group-summary">
                {group.kind === 'structured' ? `${group.members.length} 项引用` : 'RAW 配置'}
              </span>
            )
          )}
        </div>
        <div className="template-visual-card-actions" onClick={(e) => e.stopPropagation()}>
          {group.kind === 'raw' ? (
            <IconButton
              label="查看详情"
              onClick={(e) => {
                e.stopPropagation()
                setView(true)
              }}
            >
              <Eye />
            </IconButton>
          ) : (
            <GroupDialog groups={groups} sourceSlots={sourceSlots} value={group} onSave={onSave}>
              <IconButton label="编辑代理组">
                <Edit2 />
              </IconButton>
            </GroupDialog>
          )}
          <IconButton
            label="删除代理组"
            onClick={(e) => {
              e.stopPropagation()
              onDelete()
            }}
          >
            <Trash2 />
          </IconButton>
        </div>
      </header>

      {expanded && (
        <div className="template-group-expanded">
          {groupErrors.length > 0 && (
            <div className="flex flex-col gap-1 text-xs text-destructive">
              {groupErrors.map((issue, issueIndex) => (
                <p key={`${issue.code}-${issueIndex}`} className="flex items-center gap-1.5">
                  <CircleAlert className="size-3.5 shrink-0" />
                  <span>{issue.message}</span>
                </p>
              ))}
            </div>
          )}
          {group.kind === 'raw' ? (
            <div className="template-group-raw-info">
              <p className="muted">当前版本不支持可视化修改，请使用 YAML 编辑。</p>
              {Array.isArray(group.raw?.proxies) && group.raw.proxies.length > 0 && (
                <div className="template-node-ref-section">
                  <div className="template-node-ref-title">引用的节点 ({group.raw.proxies.length})</div>
                  <div className="template-node-ref-tags">
                    {group.raw.proxies.map((proxyName: unknown, idx: number) => (
                      <div key={idx} className="template-node-tag">
                        <Server className="template-node-ref-icon text-muted-foreground" />
                        <span className="template-node-tag-name">{String(proxyName)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="template-group-nodes-section">
              {(group.type !== 'select' || group.url || group.interval || group.tolerance || group.strategy) && (
                <div className="template-group-params">
                  {group.url && (
                    <span className="template-group-param-item">
                      URL: <code>{group.url}</code>
                    </span>
                  )}
                  {group.interval !== undefined && (
                    <span className="template-group-param-item">
                      检测间隔: <code>{group.interval}s</code>
                    </span>
                  )}
                  {group.tolerance !== undefined && (
                    <span className="template-group-param-item">
                      容差: <code>{group.tolerance}ms</code>
                    </span>
                  )}
                  {group.strategy && (
                    <span className="template-group-param-item">
                      策略: <code>{group.strategy}</code>
                    </span>
                  )}
                </div>
              )}
              <div className="template-node-ref-title">代理组节点</div>
              {group.members.length === 0 && !group.includeAllProxies && !group.includeAllProviders ? (
                <div className="template-node-ref-empty">暂无包含节点与子组</div>
              ) : (
                <div className="template-node-ref-tags">
                  {group.includeAllProviders && (
                    <div className="template-node-tag border-dashed border-indigo-300 bg-indigo-50/60 text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/30 dark:text-indigo-300">
                      <Boxes className="template-node-ref-icon text-indigo-500" />
                      <span className="template-node-tag-name">全部订阅源</span>
                    </div>
                  )}
                  {group.includeAllProxies && (
                    <div className="template-node-tag border-dashed border-amber-300 bg-amber-50/60 text-amber-700 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
                      <Network className="template-node-ref-icon text-amber-500" />
                      <span className="template-node-tag-name">全部节点</span>
                    </div>
                  )}
                  {group.members.map((member, index) => {
                    const label = memberLabel(member, groups, sourceSlots)
                    if (member.kind === 'source-slot') {
                      return (
                        <SourceSlotTag
                          key={`${member.kind}-${index}`}
                          slot={
                            sourceSlots.find(({ key }) => key === member.slotKey) ?? {
                              key: member.slotKey,
                              name: label,
                              type: 'nodes',
                            }
                          }
                        />
                      )
                    }
                    return (
                      <div key={`${member.kind}-${index}`} className="template-node-tag">
                        {member.kind === 'builtin' && <Radio className="template-node-ref-icon text-emerald-500" />}
                        {member.kind === 'raw' && <Server className="template-node-ref-icon text-purple-500" />}
                        <span className="template-node-tag-name">{label}</span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {view && group.kind === 'raw' && (
        <AppDialog title={`查看：${group.name}`} contentClassName="template-dialog" onClose={() => setView(false)}>
          <pre className="template-raw-preview">{JSON.stringify(group.raw, null, 2)}</pre>
        </AppDialog>
      )}
    </article>
  )
}
