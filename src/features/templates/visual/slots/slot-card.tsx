import { useState } from 'react'
import { useSortable } from '@dnd-kit/react/sortable'
import { ChevronDown, CircleAlert, Edit2, GripVertical, Plug, Trash2 } from 'lucide-react'
import { IconButton } from '@/components/app-primitives'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import type { ProxyGroupDraft, SourceSlotDraft, VisualIssue } from '../model'
import { SlotDialog } from './slot-dialog'

export function SlotCard({
  slot,
  slots,
  groups,
  index,
  issues,
  typeLocked = false,
  forceExpandNonce,
  onSave,
  onDelete,
}: {
  slot: SourceSlotDraft
  slots: SourceSlotDraft[]
  groups: ProxyGroupDraft[]
  index: number
  issues: VisualIssue[]
  typeLocked?: boolean
  forceExpandNonce?: number
  onSave: (slot: SourceSlotDraft) => void
  onDelete: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [prevExpandNonce, setPrevExpandNonce] = useState(forceExpandNonce)
  if (forceExpandNonce !== undefined && forceExpandNonce !== prevExpandNonce) {
    setPrevExpandNonce(forceExpandNonce)
    setExpanded(true)
  }
  const { ref, handleRef, isDragging } = useSortable({
    id: slot.key,
    index,
  })

  const referencingGroups = groups.filter(
    (group) =>
      group.kind === 'structured' &&
      group.members.some((member) => member.kind === 'source-slot' && member.slotKey === slot.key),
  )

  const slotIssues = issues.filter((issue) => issue.slotKey === slot.key)
  const slotErrors = slotIssues.filter((issue) => issue.level === 'error')
  const hasError = slotErrors.length > 0

  return (
    <article
      id={`template-slot-${slot.key}`}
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
          className="template-group-header-info text-left"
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
          <div className="flex items-center gap-2 min-w-0">
            <Plug
              className={cn('size-4 shrink-0', slot.type === 'subscription' ? 'text-indigo-500' : 'text-amber-500')}
            />
            <strong className="truncate">{slot.name || '未命名槽位'}</strong>
            <Badge variant="secondary">{slot.type === 'subscription' ? 'use' : 'proxies'}</Badge>
          </div>
          {slotErrors.length > 0 && (
            <span
              className="flex items-center gap-1 text-xs text-destructive"
              title={slotErrors.map((issue) => issue.message).join('\n')}
            >
              <CircleAlert className="size-3.5 shrink-0" />
              <span className="truncate max-w-[200px] sm:max-w-[320px]">{slotErrors[0].message}</span>
            </span>
          )}
          {!expanded && slotErrors.length === 0 && (
            <span className="template-group-summary">
              {referencingGroups.length > 0 ? `${referencingGroups.length} 个代理组引用` : '未被代理组引用'}
            </span>
          )}
        </div>
        <div className="template-visual-card-actions" onClick={(e) => e.stopPropagation()}>
          <SlotDialog slots={slots} groups={groups} value={slot} typeLocked={typeLocked} onSave={onSave}>
            <IconButton label="编辑槽位">
              <Edit2 />
            </IconButton>
          </SlotDialog>
          <IconButton
            label="删除槽位"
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
          <div className="template-group-nodes-section">
            <div className="template-node-ref-title">引用该槽位的代理组</div>
            {referencingGroups.length === 0 ? (
              <div className="template-node-ref-empty">暂未被任何代理组引用</div>
            ) : (
              <div className="template-node-ref-tags">
                {referencingGroups.map((group) => (
                  <div key={group.id} className="template-node-tag">
                    <span className="template-node-tag-name">{group.name}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </article>
  )
}
