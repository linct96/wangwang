import { useState } from 'react'
import type { FormEvent } from 'react'
import { Check, Pencil, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/api/client'
import { useApi } from '@/api/use-api'
import type { NodeItem, TagOption, TagUsage } from '@/api/types'
import { AppConfirmDialog, AppDialog, IconButton, PageState } from '@/components/app-primitives'
import { TagCombobox } from '@/components/tag-combobox'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Segmented } from '@/components/ui/segmented'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

function tagUsageSummary(tag: TagUsage) {
  if (!tag.nodeCount && !tag.sourceCount && !tag.profileCount) return '未使用'
  return [
    `${tag.nodeCount} 节点`,
    tag.sourceCount ? `${tag.sourceCount} 节点源` : '',
    tag.profileCount ? `${tag.profileCount} 配置` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

function tagDeleteDescription(tag: TagUsage) {
  const impacts = [
    tag.nodeCount ? `${tag.nodeCount} 个节点` : '',
    tag.sourceCount ? `${tag.sourceCount} 个节点源` : '',
    tag.profileCount ? `${tag.profileCount} 个配置` : '',
  ].filter(Boolean)
  if (!impacts.length) return `删除未使用的标签“${tag.name}”后无法恢复。`
  return `删除标签“${tag.name}”将解除 ${impacts.join('、')} 的关联，受影响的订阅配置会自动重新生成。`
}

export function TagManagerDialog({
  activeTagId,
  onClose,
  onChanged,
  onSelectTagFilter,
}: {
  activeTagId: string
  onClose: () => void
  onChanged: (deletedTagId?: string) => Promise<void> | void
  onSelectTagFilter: (tagId: string) => void
}) {
  const { data, error, loading, reload } = useApi<TagUsage[]>('/tags?includeUsage=1')
  const tags = data || []
  const [newName, setNewName] = useState('')
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [formError, setFormError] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState<TagUsage>()
  const [deletingBusy, setDeletingBusy] = useState(false)

  const initialLoading = loading && !data
  const keyword = search.trim().toLowerCase()
  const visibleTags = keyword ? tags.filter((tag) => tag.name.toLowerCase().includes(keyword)) : tags

  async function createTag(event: FormEvent) {
    event.preventDefault()
    const name = newName.trim()
    if (!name) {
      setFormError('请输入标签名称')
      return
    }
    if (name.length > 24) {
      setFormError('单个标签不能超过 24 个字符')
      return
    }
    setCreating(true)
    setFormError('')
    try {
      await api('/tags', {
        method: 'POST',
        body: JSON.stringify({ name }),
      })
      setNewName('')
      await reload()
      await onChanged()
      toast.success(`标签“${name}”已创建`)
    } catch (reason) {
      setFormError(reason instanceof Error ? reason.message : '创建标签失败')
    } finally {
      setCreating(false)
    }
  }

  function startRename(tag: TagUsage) {
    setFormError('')
    setEditingId(tag.id)
    setEditingName(tag.name)
  }

  function cancelRename() {
    setEditingId(null)
    setEditingName('')
    setFormError('')
  }

  async function submitRename(tag: TagUsage) {
    const name = editingName.trim()
    if (!name) {
      setFormError('标签不能为空')
      return
    }
    if (name.length > 24) {
      setFormError('单个标签不能超过 24 个字符')
      return
    }
    if (name === tag.name) {
      cancelRename()
      return
    }
    setRenaming(true)
    setFormError('')
    try {
      await api(`/tags/${tag.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      })
      setEditingId(null)
      setEditingName('')
      await reload()
      await onChanged()
      toast.success(`标签已重命名为“${name}”`)
    } catch (reason) {
      setFormError(reason instanceof Error ? reason.message : '重命名失败')
    } finally {
      setRenaming(false)
    }
  }

  async function confirmDelete() {
    if (!deleting) return
    setDeletingBusy(true)
    setFormError('')
    try {
      const target = deleting
      await api(`/tags/${target.id}`, { method: 'DELETE' })
      setDeleting(undefined)
      if (editingId === target.id) cancelRename()
      await reload()
      await onChanged(target.id)
      toast.success(`标签“${target.name}”已删除`)
    } catch (reason) {
      setDeleting(undefined)
      setFormError(reason instanceof Error ? reason.message : '删除失败')
      await reload()
    } finally {
      setDeletingBusy(false)
    }
  }

  return (
    <AppDialog title="管理标签" onClose={onClose} contentClassName="overflow-hidden sm:max-w-lg">
      <div className="tag-manager">
        <form className="tag-manager-create" onSubmit={createTag} noValidate>
          <Input
            aria-label="新建标签名称"
            placeholder="输入新标签名称（最多 24 字）"
            maxLength={24}
            value={newName}
            disabled={creating}
            onChange={(event) => {
              setNewName(event.target.value)
              if (formError) setFormError('')
            }}
          />
          <Button type="submit" disabled={creating || !newName.trim()}>
            {creating ? <RefreshCw data-icon="inline-start" className="spin" /> : <Plus data-icon="inline-start" />}
            新建
          </Button>
        </form>

        {tags.length > 8 && (
          <InputGroup>
            <InputGroupAddon align="inline-start">
              <Search aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              aria-label="筛选标签"
              placeholder="快速查找已有标签"
              className="[&::-webkit-search-cancel-button]:appearance-none"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {search && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton size="icon-xs" aria-label="清除搜索" onClick={() => setSearch('')}>
                  <X aria-hidden="true" />
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>
        )}

        {formError && (
          <Alert variant="destructive">
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        )}
        {error && <PageState loading={false} error={error} />}

        <div className="tag-manager-list" aria-busy={loading}>
          {initialLoading ? (
            <div className="flex flex-col gap-2 p-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : visibleTags.length ? (
            visibleTags.map((tag) => {
              const isEditing = editingId === tag.id
              const isActiveFilter = activeTagId === tag.id
              return (
                <div key={tag.id} className="tag-manager-row">
                  {isEditing ? (
                    <form
                      className="tag-manager-edit-form"
                      onSubmit={(event) => {
                        event.preventDefault()
                        void submitRename(tag)
                      }}
                    >
                      <Input
                        aria-label={`重命名标签 ${tag.name}`}
                        maxLength={24}
                        autoFocus
                        value={editingName}
                        disabled={renaming}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            event.preventDefault()
                            event.stopPropagation()
                            cancelRename()
                          }
                        }}
                        onChange={(event) => {
                          setEditingName(event.target.value)
                          if (formError) setFormError('')
                        }}
                      />
                      <IconButton
                        label="保存名称"
                        type="submit"
                        disabled={renaming || !editingName.trim()}
                        className="shrink-0"
                      >
                        {renaming ? <RefreshCw className="spin" /> : <Check />}
                      </IconButton>
                      <IconButton label="取消重命名" disabled={renaming} onClick={cancelRename} className="shrink-0">
                        <X />
                      </IconButton>
                    </form>
                  ) : (
                    <>
                      <div className="tag-manager-meta">
                        <button
                          type="button"
                          className={cn('tag-manager-name', isActiveFilter && 'is-active')}
                          title={isActiveFilter ? '当前筛选标签（点击保留筛选）' : '点击按此标签筛选节点'}
                          onClick={() => {
                            onSelectTagFilter(tag.id)
                            onClose()
                          }}
                        >
                          {tag.name}
                        </button>
                        <span className="tag-manager-usage tabular-nums">{tagUsageSummary(tag)}</span>
                      </div>
                      <div className="tag-manager-actions">
                        <IconButton label="重命名" disabled={renaming || deletingBusy} onClick={() => startRename(tag)}>
                          <Pencil />
                        </IconButton>
                        {tag.canDelete ? (
                          <IconButton label="删除" disabled={renaming || deletingBusy} onClick={() => setDeleting(tag)}>
                            <Trash2 />
                          </IconButton>
                        ) : (
                          <Tooltip>
                            <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
                              <IconButton label="无法删除" disabled>
                                <Trash2 />
                              </IconButton>
                            </TooltipTrigger>
                            <TooltipContent side="left" sideOffset={6}>
                              该标签是部分配置或槽位的唯一绑定标签，请先调整配置后再删除
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )
            })
          ) : (
            <div className="tag-manager-empty">
              {keyword ? '未找到匹配的标签' : '暂无标签，可在上方新建或在添加节点时创建'}
            </div>
          )}
        </div>

        <footer className="tag-manager-footer">
          <span className="text-xs text-muted-foreground tabular-nums">共 {tags.length} 个标签</span>
          <Button type="button" variant="outline" onClick={onClose}>
            关闭
          </Button>
        </footer>
      </div>

      {deleting && (
        <AppConfirmDialog
          title="删除标签"
          description={tagDeleteDescription(deleting)}
          confirmLabel="删除"
          busy={deletingBusy}
          onClose={() => setDeleting(undefined)}
          onConfirm={() => void confirmDelete()}
        />
      )}
    </AppDialog>
  )
}

export function BatchTagsDialog({
  nodes,
  tagOptions,
  onClose,
  onSaved,
}: {
  nodes: NodeItem[]
  tagOptions: TagOption[]
  onClose: () => void
  onSaved: (mode: 'add' | 'remove' | 'replace', updatedCount: number) => Promise<void> | void
}) {
  const [mode, setMode] = useState<'add' | 'remove' | 'replace'>('add')
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const removableOptions = (() => {
    const map = new Map<string, TagOption>()
    for (const node of nodes) {
      for (const tag of node.directTags) {
        if (!map.has(tag.id)) map.set(tag.id, tag)
      }
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
  })()

  const hasInheritedTags = nodes.some((node) => node.inheritedTags.length > 0)
  const hasSubscriptionNodes = nodes.some((node) => node.management === 'subscription')
  const removeEmpty = mode === 'remove' && removableOptions.length === 0

  async function submit(event: FormEvent) {
    event.preventDefault()
    if ((mode === 'add' || mode === 'remove') && !selectedTags.length) {
      setError('请至少选择一个标签')
      return
    }
    setSubmitting(true)
    setError('')
    try {
      const result = await api<{ updated: number }>('/nodes/batch/tags', {
        method: 'PATCH',
        body: JSON.stringify({
          ids: nodes.map((node) => node.id),
          mode,
          tags: selectedTags,
        }),
      })
      await onSaved(mode, result.updated)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '批量修改标签失败')
    } finally {
      setSubmitting(false)
    }
  }

  const submitLabel =
    mode === 'add' ? '追加标签' : mode === 'remove' ? '移除标签' : selectedTags.length ? '覆盖替换' : '清空直接标签'

  return (
    <AppDialog title={`批量管理标签（已选 ${nodes.length} 个节点）`} onClose={onClose} contentClassName="sm:max-w-lg">
      <form className="form" onSubmit={submit} noValidate>
        <Segmented
          block
          value={mode}
          options={[
            { label: '追加标签', value: 'add' },
            { label: '移除标签', value: 'remove' },
            { label: '覆盖替换', value: 'replace' },
          ]}
          onChange={(nextMode) => {
            setMode(nextMode)
            setSelectedTags([])
            setError('')
          }}
        />

        <FieldGroup className="p-1">
          <Alert>
            <AlertDescription>
              {mode === 'add'
                ? '为所选节点追加直接标签，单节点最多保留 10 个直接标签。'
                : mode === 'remove'
                  ? '从所选节点移除指定的直接标签。'
                  : '将所选节点的直接标签全部替换为以下标签；留空将清空所有直接标签。'}
              {(hasInheritedTags || hasSubscriptionNodes) && ' 不会影响从节点源继承的标签。'}
            </AlertDescription>
          </Alert>

          {removeEmpty ? (
            <div className="batch-tags-empty">所选节点当前没有可移除的直接标签</div>
          ) : (
            <Field data-invalid={Boolean(error)}>
              <FieldLabel htmlFor="batch-node-tags">
                {mode === 'add' ? '要追加的标签' : mode === 'remove' ? '要移除的标签' : '目标直接标签'}
              </FieldLabel>
              <TagCombobox
                key={mode}
                id="batch-node-tags"
                value={selectedTags}
                options={mode === 'remove' ? removableOptions : tagOptions}
                max={10}
                allowCreate={mode !== 'remove'}
                placeholder={mode === 'remove' ? '选择要移除的直接标签' : '选择或输入新标签'}
                invalid={Boolean(error)}
                onChange={(next) => {
                  setSelectedTags(next)
                  if (error) setError('')
                }}
              />
              {error && <FieldError errors={[{ message: error }]} />}
            </Field>
          )}

          {removeEmpty && error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </FieldGroup>

        <footer>
          <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
            取消
          </Button>
          <Button
            type="submit"
            variant={mode === 'replace' && !selectedTags.length ? 'destructive' : 'default'}
            disabled={submitting || removeEmpty}
          >
            {submitting && <RefreshCw data-icon="inline-start" className="spin" />}
            {submitLabel}
          </Button>
        </footer>
      </form>
    </AppDialog>
  )
}
