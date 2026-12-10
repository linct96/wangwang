import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Copy, Eye, Pencil, Plus, Tags, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/api/client'
import { useApi } from '@/api/use-api'
import type { NodeItem, TagOption } from '@/api/types'
import { AppConfirmDialog, IconButton, PageState, Status } from '@/components/app-primitives'
import { AddNodeDialog, NodeDialog, NodePreviewDialog } from './node-dialogs'
import { BatchTagsDialog, TagManagerDialog } from './tag-dialogs'
import '@/styles/nodes.css'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export function NodesPage() {
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const [management, setManagement] = useState('')
  const [protocol, setProtocol] = useState('')
  const [enabled, setEnabled] = useState('')
  const [tagId, setTagId] = useState('')
  const [page, setPage] = useState(1)
  const { data: tagOptions = [], reload: reloadTags } = useApi<TagOption[]>('/tags')
  const { data, error, loading, reload } = useApi<{ items: NodeItem[]; total: number; page: number; pageSize: number }>(
    `/nodes?page=${page}&pageSize=50&management=${management}&protocol=${protocol}&enabled=${enabled}&tagId=${tagId}&q=${encodeURIComponent(query.trim())}`,
  )
  const [selected, setSelected] = useState<string[]>([])
  const lastSelectedIdRef = useRef<string | null>(null)
  const shiftPressedRef = useRef(false)
  const [adding, setAdding] = useState(false)
  const [managingTags, setManagingTags] = useState(false)
  const [batchTagging, setBatchTagging] = useState(false)
  const [previewing, setPreviewing] = useState<NodeItem>()
  const [editing, setEditing] = useState<NodeItem>()
  const [deleting, setDeleting] = useState<NodeItem>()
  const [deletingBatch, setDeletingBatch] = useState<NodeItem[]>()
  const [batchBusy, setBatchBusy] = useState(false)
  const [deletingBusy, setDeletingBusy] = useState(false)
  const initialLoading = loading && !data
  const pageItems = data?.items || []
  const selectedSet = new Set(selected)
  const selectedNodes = pageItems.filter((item) => selectedSet.has(item.id))
  const deletableSelected = selectedNodes.filter((item) => item.canDelete)
  const pageManualItems = pageItems.filter((item) => item.canDelete)
  const allPageSelected = pageItems.length > 0 && selectedNodes.length === pageItems.length
  const somePageSelected = selectedNodes.length > 0 && selectedNodes.length < pageItems.length
  const deletingBatchManual = deletingBatch?.filter((item) => item.canDelete) || []
  const deletingBatchCount = deletingBatchManual.length
  const deletingBatchSkipped = (deletingBatch?.length || 0) - deletingBatchCount
  const pages = Math.max(1, Math.ceil((data?.total || 0) / 50))
  const selectionSummary =
    deletableSelected.length === selectedNodes.length
      ? '均为手动节点'
      : deletableSelected.length === 0
        ? '均为订阅节点'
        : `其中 ${deletableSelected.length} 个可删`

  function clearSelection() {
    setSelected([])
    lastSelectedIdRef.current = null
  }

  function toggleRowSelection(nodeId: string, checked: boolean) {
    const useRange = shiftPressedRef.current && lastSelectedIdRef.current !== null
    shiftPressedRef.current = false
    if (useRange && lastSelectedIdRef.current) {
      const start = pageItems.findIndex((item) => item.id === lastSelectedIdRef.current)
      const end = pageItems.findIndex((item) => item.id === nodeId)
      if (start !== -1 && end !== -1) {
        const [from, to] = start < end ? [start, end] : [end, start]
        const rangeIds = pageItems.slice(from, to + 1).map((item) => item.id)
        setSelected((current) => {
          const next = new Set(current)
          for (const id of rangeIds) {
            if (checked) next.add(id)
            else next.delete(id)
          }
          return [...next]
        })
        lastSelectedIdRef.current = nodeId
        return
      }
    }
    setSelected((current) =>
      checked ? (current.includes(nodeId) ? current : [...current, nodeId]) : current.filter((id) => id !== nodeId),
    )
    lastSelectedIdRef.current = nodeId
  }

  useEffect(() => {
    if (
      !selected.length ||
      adding ||
      managingTags ||
      batchTagging ||
      editing ||
      previewing ||
      deleting ||
      deletingBatch
    )
      return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setSelected([])
        lastSelectedIdRef.current = null
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selected.length, adding, managingTags, batchTagging, editing, previewing, deleting, deletingBatch])

  async function batch(value: boolean) {
    if (!selectedNodes.length || batchBusy) return
    setBatchBusy(true)
    try {
      await api('/nodes/batch', {
        method: 'PATCH',
        body: JSON.stringify({ ids: selectedNodes.map((node) => node.id), enabled: value }),
      })
      clearSelection()
      await reload()
      toast.success(value ? '节点已启用' : '节点已停用')
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : '操作失败')
    } finally {
      setBatchBusy(false)
    }
  }
  async function syncAfterDelete(deletedCount: number) {
    await reloadTags()
    if (tagId && deletedCount > 0) {
      const check = await api<{ total: number }>(`/nodes?page=1&pageSize=1&tagId=${tagId}`)
      if (check.total === 0) {
        setTagId('')
        setPage(1)
        return
      }
    }
    await reload()
  }
  async function remove() {
    if (!deleting) return
    setDeletingBusy(true)
    try {
      await api(`/nodes/${deleting.id}`, { method: 'DELETE' })
      setDeleting(undefined)
      setSelected((ids) => ids.filter((id) => id !== deleting.id))
      await syncAfterDelete(1)
      toast.success('手动节点已删除')
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : '删除失败')
    } finally {
      setDeletingBusy(false)
    }
  }
  async function removeBatch() {
    if (!deletingBatch?.length) return
    setDeletingBusy(true)
    try {
      const result = await api<{ deleted: number; skipped: number }>('/nodes/batch', {
        method: 'DELETE',
        body: JSON.stringify({ ids: deletingBatch.map((node) => node.id) }),
      })
      setDeletingBatch(undefined)
      clearSelection()
      await syncAfterDelete(result.deleted)
      const details = [
        result.deleted ? `删除 ${result.deleted} 个` : '',
        result.skipped ? `跳过 ${result.skipped} 个订阅节点` : '',
      ].filter(Boolean)
      toast.success(details.join('，') || '没有可删除的节点')
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : '批量删除失败')
    } finally {
      setDeletingBusy(false)
    }
  }
  function applyTagFilter(nextTagId: string) {
    setTagId(nextTagId)
    setPage(1)
    clearSelection()
  }
  function toggleTagFilter(targetTagId: string) {
    applyTagFilter(tagId === targetTagId ? '' : targetTagId)
  }
  function copyUrl(node: NodeItem) {
    if (!node.url) return
    void navigator.clipboard.writeText(node.url).then(
      () => toast.success('节点链接已复制'),
      () => toast.error('复制失败'),
    )
  }
  return (
    <div className={cn('nodes-page', selectedNodes.length > 0 && 'has-selection')}>
      <div className="page-heading">
        <h1>节点</h1>
        <div className="heading-actions">
          <Button variant="outline" onClick={() => setManagingTags(true)}>
            <Tags data-icon="inline-start" />
            管理标签
          </Button>
          <Button onClick={() => setAdding(true)}>
            <Plus data-icon="inline-start" />
            添加节点
          </Button>
        </div>
      </div>
      <div className="toolbar">
        <InputGroup className="w-full md:w-64 md:shrink-0">
          <InputGroupInput
            ref={searchRef}
            type="search"
            aria-label="搜索节点"
            placeholder="搜索名称、服务器或协议"
            className="[&::-webkit-search-cancel-button]:appearance-none"
            maxLength={100}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setPage(1)
              clearSelection()
            }}
          />
          {query && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                size="icon-xs"
                aria-label="清除搜索"
                onClick={() => {
                  setQuery('')
                  setPage(1)
                  clearSelection()
                  searchRef.current?.focus()
                }}
              >
                <X aria-hidden="true" />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>
        <Select
          items={[
            { value: 'all', label: '全部来源' },
            { value: 'manual', label: '仅手动节点' },
            { value: 'subscription', label: '仅订阅节点' },
          ]}
          value={management || 'all'}
          onValueChange={(value) => {
            if (value === null) return
            setManagement(value === 'all' ? '' : value)
            setPage(1)
            clearSelection()
          }}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">全部来源</SelectItem>
              <SelectItem value="manual">仅手动节点</SelectItem>
              <SelectItem value="subscription">仅订阅节点</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <Select
          items={[
            { value: 'all', label: '全部标签' },
            ...tagOptions.map((tag) => ({ value: tag.id, label: tag.name })),
          ]}
          value={tagId || 'all'}
          onValueChange={(value) => {
            if (value === null) return
            setTagId(value === 'all' ? '' : value)
            setPage(1)
            clearSelection()
          }}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">全部标签</SelectItem>
              {tagOptions.map((tag) => (
                <SelectItem key={tag.id} value={tag.id}>
                  {tag.name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <Select
          items={[
            { value: 'all', label: '全部协议' },
            ...['ss', 'vmess', 'vless', 'trojan', 'hysteria2', 'tuic'].map((value) => ({ value, label: value })),
          ]}
          value={protocol || 'all'}
          onValueChange={(value) => {
            if (value === null) return
            setProtocol(value === 'all' ? '' : value)
            setPage(1)
            clearSelection()
          }}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">全部协议</SelectItem>
              {['ss', 'vmess', 'vless', 'trojan', 'hysteria2', 'tuic'].map((item) => (
                <SelectItem key={item} value={item}>
                  {item}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <Select
          items={[
            { value: 'all', label: '全部状态' },
            { value: 'true', label: '已启用' },
            { value: 'false', label: '已停用' },
          ]}
          value={enabled || 'all'}
          onValueChange={(value) => {
            if (value === null) return
            setEnabled(value === 'all' ? '' : value)
            setPage(1)
            clearSelection()
          }}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">全部状态</SelectItem>
              <SelectItem value="true">已启用</SelectItem>
              <SelectItem value="false">已停用</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      {error && !initialLoading && <PageState loading={false} error={error} />}
      <section className="section table-wrap" aria-busy={loading}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="checkbox">
                <div className="checkbox-header">
                  <Checkbox
                    aria-label="全选本页"
                    checked={allPageSelected}
                    indeterminate={somePageSelected}
                    disabled={!pageItems.length}
                    onCheckedChange={(checked) => {
                      lastSelectedIdRef.current = null
                      setSelected(checked ? pageItems.map((item) => item.id) : [])
                    }}
                  />
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <button
                          type="button"
                          className="checkbox-menu-trigger"
                          aria-label="更多选择方式"
                          title="快捷选择"
                          disabled={!pageItems.length}
                        />
                      }
                    >
                      <ChevronDown className="size-3.5" aria-hidden="true" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-auto min-w-44">
                      <DropdownMenuItem
                        disabled={!pageItems.length}
                        onClick={() => {
                          lastSelectedIdRef.current = null
                          setSelected(pageItems.map((item) => item.id))
                        }}
                      >
                        <span className="flex-1">全选本页</span>
                        <span className="text-xs text-muted-foreground tabular-nums">{pageItems.length}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={!pageManualItems.length}
                        onClick={() => {
                          lastSelectedIdRef.current = null
                          setSelected(pageManualItems.map((item) => item.id))
                        }}
                      >
                        <span className="flex-1">仅选本页手动节点</span>
                        <span className="text-xs text-muted-foreground tabular-nums">{pageManualItems.length}</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem disabled={!selectedNodes.length} onClick={clearSelection}>
                        取消选择
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </TableHead>
              <TableHead>节点</TableHead>
              <TableHead>协议</TableHead>
              <TableHead>服务器</TableHead>
              <TableHead>标签</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="actions text-center">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {initialLoading ? (
              Array.from({ length: 8 }, (_, index) => (
                <TableRow key={index} aria-hidden="true">
                  <TableCell colSpan={7}>
                    <Skeleton className="h-8 w-full" />
                  </TableCell>
                </TableRow>
              ))
            ) : pageItems.length ? (
              pageItems.map((node) => {
                const isSelected = selectedSet.has(node.id)
                return (
                  <TableRow key={node.id} data-state={isSelected ? 'selected' : undefined}>
                    <TableCell className="checkbox">
                      <div className="checkbox-cell">
                        <Checkbox
                          aria-label={`选择 ${node.name}`}
                          checked={isSelected}
                          onClick={(event) => {
                            shiftPressedRef.current = event.shiftKey
                          }}
                          onCheckedChange={(checked) => toggleRowSelection(node.id, Boolean(checked))}
                        />
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="node-name">
                        <span className="cell-main">{node.name}</span>
                        {node.management === 'manual' && <Badge variant="secondary">手动</Badge>}
                      </div>
                    </TableCell>
                    <TableCell>
                      <code className="protocol">{node.protocol}</code>
                    </TableCell>
                    <TableCell>
                      {node.server}:{node.port}
                    </TableCell>
                    <TableCell>
                      <div className="tags">
                        {node.directTags.length || node.inheritedTags.length ? (
                          (() => {
                            const directIds = new Set(node.directTags.map((tag) => tag.id))
                            const inheritedOnly = node.inheritedTags.filter((tag) => !directIds.has(tag.id))
                            return (
                              <>
                                {node.directTags.map((tag) => {
                                  const active = tagId === tag.id
                                  return (
                                    <button
                                      key={tag.id}
                                      type="button"
                                      className={cn('tag-chip', active && 'is-active')}
                                      title={active ? '点击取消按此标签筛选' : '点击按此标签筛选'}
                                      aria-pressed={active}
                                      onClick={() => toggleTagFilter(tag.id)}
                                    >
                                      {tag.name}
                                    </button>
                                  )
                                })}
                                {inheritedOnly.map((tag) => {
                                  const active = tagId === tag.id
                                  return (
                                    <button
                                      key={tag.id}
                                      type="button"
                                      className={cn('tag-chip tag-chip-inherited', active && 'is-active')}
                                      title={active ? '来源继承 · 点击取消按此标签筛选' : '来源继承 · 点击按此标签筛选'}
                                      aria-pressed={active}
                                      onClick={() => toggleTagFilter(tag.id)}
                                    >
                                      {tag.name}
                                    </button>
                                  )
                                })}
                              </>
                            )
                          })()
                        ) : (
                          <span className="muted">-</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Status value={node.enabled ? 'ready' : 'idle'} />
                    </TableCell>
                    <TableCell className="actions">
                      <IconButton label="预览" onClick={() => setPreviewing(node)}>
                        <Eye />
                      </IconButton>
                      {node.url && (
                        <IconButton label="复制链接" onClick={() => copyUrl(node)}>
                          <Copy />
                        </IconButton>
                      )}
                      <IconButton label="编辑" onClick={() => setEditing(node)}>
                        <Pencil />
                      </IconButton>
                      {node.canDelete && (
                        <IconButton label="删除" onClick={() => setDeleting(node)}>
                          <Trash2 />
                        </IconButton>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })
            ) : (
              <TableRow>
                <TableCell colSpan={7} className="empty">
                  {query.trim() || management || tagId || protocol || enabled
                    ? '未找到匹配的节点，请更换关键词或调整筛选条件'
                    : '暂无节点'}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </section>
      <div className="pagination">
        <Button
          variant="outline"
          size="icon"
          aria-label="上一页"
          disabled={page <= 1}
          onClick={() => {
            clearSelection()
            setPage(page - 1)
          }}
        >
          <ChevronLeft />
        </Button>
        <span>
          {page} / {pages}
        </span>
        <Button
          variant="outline"
          size="icon"
          aria-label="下一页"
          disabled={page >= pages}
          onClick={() => {
            clearSelection()
            setPage(page + 1)
          }}
        >
          <ChevronRight />
        </Button>
      </div>
      {selectedNodes.length > 0 && (
        <div className="batch-dock-wrap" role="region" aria-label="批量操作" aria-live="polite">
          <div className="batch-dock">
            <div className="batch-dock-info">
              <span className="batch-dock-count tabular-nums">{selectedNodes.length}</span>
              <span>已选</span>
              <span className="batch-dock-sub">· {selectionSummary}</span>
            </div>
            <span className="batch-dock-divider" aria-hidden="true" />
            <div className="batch-dock-actions">
              <button
                type="button"
                className="batch-dock-btn"
                disabled={batchBusy || deletingBusy}
                onClick={() => void batch(true)}
              >
                启用
              </button>
              <button
                type="button"
                className="batch-dock-btn"
                disabled={batchBusy || deletingBusy}
                onClick={() => void batch(false)}
              >
                停用
              </button>
              <button
                type="button"
                className="batch-dock-btn"
                disabled={batchBusy || deletingBusy}
                onClick={() => setBatchTagging(true)}
              >
                <Tags className="size-3.5" aria-hidden="true" />
                <span>标签</span>
              </button>
              {deletableSelected.length > 0 ? (
                <button
                  type="button"
                  className="batch-dock-btn batch-dock-btn-danger"
                  disabled={batchBusy || deletingBusy}
                  onClick={() => setDeletingBatch(selectedNodes)}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  <span>删除 {deletableSelected.length} 个</span>
                </button>
              ) : (
                <Tooltip>
                  <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
                    <button type="button" className="batch-dock-btn batch-dock-btn-danger" disabled>
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      <span>删除</span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={8}>
                    订阅节点由节点源管理，无法直接删除
                  </TooltipContent>
                </Tooltip>
              )}
              <button
                type="button"
                className="batch-dock-close"
                aria-label="取消选择"
                title="取消选择 (Esc)"
                disabled={batchBusy || deletingBusy}
                onClick={clearSelection}
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}
      {managingTags && (
        <TagManagerDialog
          activeTagId={tagId}
          onClose={() => setManagingTags(false)}
          onChanged={async (deletedTagId) => {
            await reloadTags()
            if (deletedTagId && deletedTagId === tagId) {
              applyTagFilter('')
              return
            }
            await reload()
          }}
          onSelectTagFilter={applyTagFilter}
        />
      )}
      {batchTagging && selectedNodes.length > 0 && (
        <BatchTagsDialog
          nodes={selectedNodes}
          tagOptions={tagOptions}
          onClose={() => setBatchTagging(false)}
          onSaved={async (mode, updatedCount) => {
            setBatchTagging(false)
            clearSelection()
            if (mode !== 'add' && tagId && page > 1) {
              setPage(1)
              await reloadTags()
            } else {
              await Promise.all([reload(), reloadTags()])
            }
            const actionLabel = mode === 'add' ? '已追加标签' : mode === 'remove' ? '已移除标签' : '已更新标签'
            toast.success(`${actionLabel}（${updatedCount} 个节点）`)
          }}
        />
      )}
      {previewing && <NodePreviewDialog node={previewing} onClose={() => setPreviewing(undefined)} />}
      {editing && (
        <NodeDialog
          node={editing}
          onClose={() => setEditing(undefined)}
          onSaved={async () => {
            setEditing(undefined)
            await Promise.all([reload(), reloadTags()])
            toast.success('节点保存成功')
          }}
        />
      )}
      {adding && (
        <AddNodeDialog
          onClose={() => setAdding(false)}
          onSaved={async (result) => {
            setAdding(false)
            await Promise.all([reload(), reloadTags()])
            if (!result) {
              toast.success('节点添加成功，相关配置正在更新')
              return
            }
            const summary = result.created
              ? `已添加 ${result.created} 个节点${result.skipped ? `，跳过 ${result.skipped} 个节点` : ''}`
              : `未添加新节点，跳过 ${result.skipped} 个节点`
            toast.success(summary)
            if (result.warnings.length)
              toast.warning(`有 ${result.warnings.length} 条未处理`, {
                description: result.warnings.slice(0, 3).join('；'),
              })
          }}
        />
      )}
      {deleting && (
        <AppConfirmDialog
          title="删除手动节点"
          description={`删除“${deleting.name}”后，引用“手动节点”的配置会自动重新生成。订阅来源仍持有的相同节点不会被删除。`}
          confirmLabel="删除"
          busy={deletingBusy}
          onClose={() => setDeleting(undefined)}
          onConfirm={() => void remove()}
        />
      )}
      {deletingBatch && (
        <AppConfirmDialog
          title="批量删除节点"
          description={`将删除 ${deletingBatchCount} 个手动节点${
            deletingBatchSkipped ? `，跳过 ${deletingBatchSkipped} 个订阅节点` : ''
          }。混合来源节点会解除手动来源，订阅来源仍持有的节点不会被删除。`}
          confirmLabel={`删除 ${deletingBatchCount} 个手动节点`}
          busy={deletingBusy}
          onClose={() => setDeletingBatch(undefined)}
          onConfirm={() => void removeBatch()}
        >
          {deletingBatchManual.length > 0 && (
            <div className="delete-preview-box">
              <div className="delete-preview-list">
                {deletingBatchManual.slice(0, 5).map((node) => (
                  <span key={node.id} className="delete-preview-chip" title={node.name}>
                    {node.name}
                  </span>
                ))}
                {deletingBatchManual.length > 5 && (
                  <span className="delete-preview-more">等共 {deletingBatchManual.length} 个</span>
                )}
              </div>
            </div>
          )}
        </AppConfirmDialog>
      )}
    </div>
  )
}
