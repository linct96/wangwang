import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { ArrowLeft, ArrowUpRight, ChevronUp, CircleAlert, Copy, RefreshCw, Upload, WandSparkles, X } from 'lucide-react'
import { useTheme } from 'next-themes'
import { toast } from 'sonner'
import { api, ApiError } from '@/api/client'
import type { TemplateDetail } from '@/api/types'
import { AppConfirmDialog, IconButton, PageState } from '@/components/app-primitives'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { formatYaml } from '@/lib/yaml-editor'
import { TemplatePreview } from './template-preview'
import { Segmented } from '@/components/ui/segmented'
import { applyVisualTemplate, inferSourceSlots, parseVisualTemplate } from './visual/yaml-adapter'
import { validateVisualDraft, visualIssueKey } from './visual/validation'
import { VisualTemplateEditor, type VisualLocateTarget } from './visual/visual-editor'
import type { VisualChangeMeta, VisualIssue, VisualTemplateDraft } from './visual/model'
import { inferGeoSource } from './visual/rules/geo-catalog'
import '@/styles/templates.css'

const YamlCodeEditor = lazy(() => import('@/components/yaml-code-editor'))

export type NewTemplateSource = `builtin:${string}` | 'import' | 'blank'
const blankSourceSlots: TemplateDetail['sourceSlots'] = []
const blankTemplate = `proxy-groups:
  - name: 🚀 节点选择
    type: select
    proxies:
      - DIRECT
      - REJECT
rules:
  - MATCH,🚀 节点选择
`

export function NewTemplatePage() {
  const { source } = useSearch({ from: '/app/templates/new' })
  return <TemplateEditor key={source} source={source} />
}

export function EditTemplatePage() {
  const { id } = useParams({ from: '/app/templates/$id/edit' })
  return <TemplateEditor key={id} id={id} />
}

function issueCategory(issue: VisualIssue) {
  if (issue.geoField) return 'GEO'
  if (issue.snifferField) return '嗅探'
  if (issue.slotKey || issue.code === 'SLOT_COUNT') return '槽位'
  if (issue.groupId) return '代理组'
  if (issue.providerId) return '数据源'
  if (issue.ruleId) return '规则'
  return '配置'
}

function findVisualIssueElement(issue: VisualIssue) {
  const section = (name: string) => document.getElementById(`template-section-${name}`)
  if (issue.geoField) return section('geo')
  if (issue.snifferField) return section('sniffer')
  if (issue.slotKey) return document.getElementById(`template-slot-${issue.slotKey}`) ?? section('slots')
  if (issue.code === 'SLOT_COUNT') return section('slots')
  if (issue.groupId) return document.getElementById(`template-group-${issue.groupId}`) ?? section('groups')
  if (issue.providerId) return document.getElementById(`template-provider-${issue.providerId}`) ?? section('providers')
  if (issue.ruleId) return document.getElementById(`template-rule-${issue.ruleId}`) ?? section('rules')
  return null
}

function scrollToEditorField(element: HTMLElement, block: ScrollLogicalPosition) {
  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
  element.scrollIntoView({ behavior, block })
}

function TemplateEditor({ id, source }: { id?: string; source?: NewTemplateSource }) {
  const navigate = useNavigate()
  const { resolvedTheme } = useTheme()
  const errorTitleId = useId()
  const nameErrorId = useId()
  const [name, setName] = useState('')
  const [nameError, setNameError] = useState('')
  const [boundSlotKeys, setBoundSlotKeys] = useState<string[]>([])
  const [description, setDescription] = useState('')
  const [yaml, setYaml] = useState(source === 'blank' ? blankTemplate : '')
  const [loading, setLoading] = useState(Boolean(id || source?.startsWith('builtin:')))
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [errorOpen, setErrorOpen] = useState(false)
  const [locateTarget, setLocateTarget] = useState<(VisualLocateTarget & { focus: boolean }) | null>(null)
  const locateNonceRef = useRef(0)
  const highlightCleanupRef = useRef<(() => void) | null>(null)
  const [slotLockMessage, setSlotLockMessage] = useState('')
  const [duplicateError, setDuplicateError] = useState('')

  function showError(message: string) {
    setError(message)
    setErrorOpen(false)
  }

  function clearError() {
    setError('')
    setErrorOpen(false)
  }

  function locateVisualIssue(issue: VisualIssue, focus = false) {
    locateNonceRef.current += 1
    setLocateTarget({ nonce: locateNonceRef.current, issue, focus })
  }
  const initialMode = source === 'import' ? 'yaml' : 'visual'
  const initialSourceSlots = source === 'blank' ? blankSourceSlots : []
  const [mode, setMode] = useState<'visual' | 'yaml'>(initialMode)
  const [visualDraft, setVisualDraft] = useState<VisualTemplateDraft | null>(() => {
    if (source === 'blank') {
      try {
        return parseVisualTemplate(blankTemplate, initialSourceSlots).draft
      } catch {
        return null
      }
    }
    return null
  })
  const [visualIssues, setVisualIssues] = useState<ReturnType<typeof validateVisualDraft>>(() => {
    if (source === 'blank') {
      try {
        const result = parseVisualTemplate(blankTemplate, initialSourceSlots)
        return validateVisualDraft(result.draft, result.warnings)
      } catch {
        return []
      }
    }
    return []
  })
  const yamlRef = useRef(yaml)
  const [sourceSlots, setSourceSlots] = useState(initialSourceSlots)
  const sourceSlotsRef = useRef(initialSourceSlots)
  const visualDraftRef = useRef(visualDraft)
  const [materializedDraft, setMaterializedDraft] = useState(visualDraft)
  const pendingValidationRef = useRef<{ type: 'idle' | 'timeout'; id: number } | null>(null)
  const validationVersionRef = useRef(0)

  function cancelScheduledValidation() {
    validationVersionRef.current += 1
    const pending = pendingValidationRef.current
    if (!pending) return
    if (pending.type === 'idle') window.cancelIdleCallback(pending.id)
    else window.clearTimeout(pending.id)
    pendingValidationRef.current = null
  }

  function scheduleVisualValidation(nextDraft: VisualTemplateDraft) {
    cancelScheduledValidation()
    const version = validationVersionRef.current
    const run = () => {
      if (version !== validationVersionRef.current) return
      pendingValidationRef.current = null
      if (visualDraftRef.current !== nextDraft) return
      setVisualIssues(validateVisualDraft(nextDraft))
    }
    pendingValidationRef.current =
      typeof window.requestIdleCallback === 'function'
        ? { type: 'idle', id: window.requestIdleCallback(run, { timeout: 500 }) }
        : { type: 'timeout', id: window.setTimeout(run, 50) }
  }

  const previewYaml = useMemo(() => {
    if (mode !== 'visual' || !visualDraft) return yaml
    if (visualDraft === materializedDraft) return yaml
    try {
      return applyVisualTemplate(yaml, visualDraft, materializedDraft || undefined)
    } catch {
      return yaml
    }
  }, [mode, visualDraft, yaml, materializedDraft])

  function materializeVisualYaml() {
    const draft = visualDraftRef.current
    if (!draft || draft === materializedDraft) return yamlRef.current
    const nextYaml = applyVisualTemplate(yamlRef.current, draft, materializedDraft || undefined)
    yamlRef.current = nextYaml
    setMaterializedDraft(draft)
    setYaml(nextYaml)
    return nextYaml
  }

  const activeVisualErrors = useMemo(
    () => (mode === 'visual' ? visualIssues.filter((issue) => issue.level === 'error') : []),
    [mode, visualIssues],
  )
  const totalFooterErrors = (error ? 1 : 0) + activeVisualErrors.length
  const [prevTotalFooterErrors, setPrevTotalFooterErrors] = useState(totalFooterErrors)
  if (totalFooterErrors !== prevTotalFooterErrors) {
    setPrevTotalFooterErrors(totalFooterErrors)
    if (totalFooterErrors === 0 && errorOpen) setErrorOpen(false)
  }

  const footerSummary = error
    ? activeVisualErrors.length > 0
      ? `${totalFooterErrors} 项错误 · ${error}`
      : error
    : activeVisualErrors.length === 1
      ? activeVisualErrors[0].message
      : activeVisualErrors.length > 1
        ? `${activeVisualErrors.length} 项配置错误 · ${activeVisualErrors[0].message}`
        : ''

  useEffect(() => {
    if (!locateTarget) return
    const element = findVisualIssueElement(locateTarget.issue)
    if (!element) return

    highlightCleanupRef.current?.()
    if (locateTarget.focus) element.focus({ preventScroll: true })
    scrollToEditorField(element, 'start')
    element.classList.remove('template-locate-highlight')
    void element.offsetWidth
    element.classList.add('template-locate-highlight')

    const timer = window.setTimeout(() => {
      element.classList.remove('template-locate-highlight')
      highlightCleanupRef.current = null
    }, 1600)

    highlightCleanupRef.current = () => {
      window.clearTimeout(timer)
      element.classList.remove('template-locate-highlight')
    }
  }, [locateTarget])

  useEffect(
    () => () => {
      highlightCleanupRef.current?.()
      const pending = pendingValidationRef.current
      if (!pending) return
      if (pending.type === 'idle') window.cancelIdleCallback(pending.id)
      else window.clearTimeout(pending.id)
    },
    [],
  )

  useEffect(() => {
    const templateId = id || (source?.startsWith('builtin:') ? source : '')
    if (!templateId) return
    const controller = new AbortController()
    void api<TemplateDetail>(`/templates/${templateId}`, { signal: controller.signal })
      .then((template) => {
        if (controller.signal.aborted) return
        setName(id ? template.name : `${template.name} 副本`)
        setBoundSlotKeys(id ? template.boundSlotKeys || [] : [])
        setDescription(template.description || '')
        yamlRef.current = template.yaml
        sourceSlotsRef.current = template.sourceSlots
        setSourceSlots(template.sourceSlots)
        setYaml(template.yaml)
        try {
          const result = parseVisualTemplate(template.yaml, template.sourceSlots)
          visualDraftRef.current = result.draft
          setMaterializedDraft(result.draft)
          setVisualDraft(result.draft)
          setVisualIssues(validateVisualDraft(result.draft, result.warnings))
          setMode('visual')
        } catch {
          visualDraftRef.current = null
          setMaterializedDraft(null)
          setVisualDraft(null)
          setMode('yaml')
        }
        setError('')
        setErrorOpen(false)
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setLoadError(reason instanceof Error ? reason.message : '模板加载失败')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [id, source])

  function enterVisualMode() {
    try {
      const result = parseVisualTemplate(yamlRef.current, sourceSlotsRef.current)
      visualDraftRef.current = result.draft
      setMaterializedDraft(result.draft)
      setVisualDraft(result.draft)
      setVisualIssues(validateVisualDraft(result.draft, result.warnings))
      setMode('visual')
      clearError()
    } catch (reason) {
      showError(reason instanceof Error ? reason.message : '无法进入可视化编辑')
    }
  }

  function enterYamlMode() {
    try {
      materializeVisualYaml()
      setMode('yaml')
      clearError()
    } catch (reason) {
      showError(reason instanceof Error ? reason.message : '可视化更新失败')
    }
  }

  function updateVisualDraft(nextDraft: VisualTemplateDraft, meta?: VisualChangeMeta) {
    if (meta?.type === 'reorder') {
      sourceSlotsRef.current = nextDraft.sourceSlots
      setSourceSlots(nextDraft.sourceSlots)
      visualDraftRef.current = nextDraft
      setVisualDraft(nextDraft)
      scheduleVisualValidation(nextDraft)
      clearError()
      return
    }

    cancelScheduledValidation()
    try {
      const nextYaml = applyVisualTemplate(yamlRef.current, nextDraft, materializedDraft || undefined)
      yamlRef.current = nextYaml
      sourceSlotsRef.current = nextDraft.sourceSlots
      setSourceSlots(nextDraft.sourceSlots)
      visualDraftRef.current = nextDraft
      setMaterializedDraft(nextDraft)
      setVisualDraft(nextDraft)
      setVisualIssues(validateVisualDraft(nextDraft))
      setYaml(nextYaml)
      clearError()
    } catch (reason) {
      showError(reason instanceof Error ? reason.message : '可视化更新失败')
    }
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    if (file.size > 1024 * 1024) {
      showError('模板 YAML 超过 1 MiB')
      return
    }
    const nextYaml = await file.text()
    yamlRef.current = nextYaml
    sourceSlotsRef.current = inferSourceSlots(nextYaml)
    setSourceSlots(sourceSlotsRef.current)
    visualDraftRef.current = null
    setMaterializedDraft(null)
    setYaml(nextYaml)
    setVisualDraft(null)
    setMode('yaml')
    if (!name.trim()) {
      const importedName = file.name.replace(/\.ya?ml$/i, '')
      setName(importedName)
      if (importedName.trim()) setNameError('')
    }
    clearError()
  }

  async function validate() {
    setBusy('validate')
    clearError()
    try {
      const yamlToValidate = mode === 'visual' ? materializeVisualYaml() : yamlRef.current
      await api('/templates/validate', {
        method: 'POST',
        body: JSON.stringify({ yaml: yamlToValidate, sourceSlots: sourceSlotsRef.current }),
      })
      toast.success('模板校验通过')
    } catch (reason) {
      showError(reason instanceof Error ? reason.message : '模板校验失败')
    } finally {
      setBusy('')
    }
  }

  function getTemplateInput() {
    return {
      name,
      description: description.trim() || null,
      yaml: mode === 'visual' ? materializeVisualYaml() : yamlRef.current,
      sourceSlots: sourceSlotsRef.current,
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (loading || loadError || busy || slotLockMessage) return

    if (!name.trim()) {
      setNameError('请输入模板名称')
      showError('请输入模板名称')
      const input = document.getElementById('template-name')
      if (input) {
        scrollToEditorField(input, 'center')
        input.focus({ preventScroll: true })
      }
      return
    }

    if (mode === 'visual') {
      // An incomplete number can also have an empty value, but is not an intentional clear.
      const interval = event.currentTarget.elements.namedItem('geo-update-interval')
      if (interval instanceof HTMLInputElement && interval.validity.badInput) {
        showError('GEO 更新间隔必须是大于 0 的整数小时')
        scrollToEditorField(interval, 'center')
        interval.focus({ preventScroll: true })
        return
      }

      let currentErrors = activeVisualErrors
      if (pendingValidationRef.current && visualDraftRef.current) {
        cancelScheduledValidation()
        const nextIssues = validateVisualDraft(visualDraftRef.current)
        setVisualIssues(nextIssues)
        currentErrors = nextIssues.filter((issue) => issue.level === 'error')
      }
      if (currentErrors.length > 0) {
        setError('')
        setErrorOpen(true)
        locateVisualIssue(currentErrors[0])
        return
      }
    } else if (!yamlRef.current.trim()) {
      showError('模板 YAML 不能为空')
      return
    }

    setBusy('save')
    clearError()
    try {
      const result = await api<TemplateDetail | { template: TemplateDetail; jobIds: string[] }>(
        id ? `/templates/${id}` : '/templates',
        { method: id ? 'PATCH' : 'POST', body: JSON.stringify(getTemplateInput()) },
      )
      const jobs = 'jobIds' in result ? result.jobIds.length : 0
      toast.success(jobs ? `模板已保存，正在更新 ${jobs} 个配置` : '模板已保存')
      await navigate({ to: '/templates' })
    } catch (reason) {
      if (id && reason instanceof ApiError && reason.code === 'TEMPLATE_SOURCE_SLOTS_LOCKED') {
        setDuplicateError('')
        setSlotLockMessage(reason.message)
      } else {
        showError(reason instanceof Error ? reason.message : '模板保存失败')
      }
    } finally {
      setBusy('')
    }
  }

  async function createFromDraft() {
    if (busy) return
    setBusy('duplicate')
    setDuplicateError('')
    try {
      const template = await api<TemplateDetail>('/templates', {
        method: 'POST',
        body: JSON.stringify(getTemplateInput()),
      })
      toast.success('新模板已创建')
      await navigate({ to: '/templates/$id/edit', params: { id: template.id } })
    } catch (reason) {
      setDuplicateError(reason instanceof Error ? reason.message : '创建新模板失败')
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="template-editor-page">
      <div className="page-heading">
        <div className="title-with-back">
          <IconButton label="返回" onClick={() => void navigate({ to: '/templates' })}>
            <ArrowLeft />
          </IconButton>
          <h1>{id ? '编辑模板' : '新建模板'}</h1>
        </div>
      </div>
      <PageState loading={loading} error={loadError} />
      {!loading && !loadError && (
        <form className="template-editor-layout" noValidate onSubmit={save}>
          <section className="template-editor-main">
            <div className="template-info-card">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Field data-invalid={Boolean(nameError)}>
                  <FieldLabel htmlFor="template-name">名称</FieldLabel>
                  <Input
                    id="template-name"
                    value={name}
                    maxLength={60}
                    placeholder="例如：我的分流规则模板"
                    aria-invalid={Boolean(nameError)}
                    aria-describedby={nameError ? nameErrorId : undefined}
                    onChange={(event) => {
                      const next = event.target.value
                      setName(next)
                      if (next.trim()) {
                        if (nameError) setNameError('')
                        if (error === '请输入模板名称') clearError()
                      }
                    }}
                  />
                  {nameError && <FieldError id={nameErrorId}>{nameError}</FieldError>}
                </Field>
                <Field>
                  <FieldLabel htmlFor="template-description">描述（可选）</FieldLabel>
                  <Input
                    id="template-description"
                    value={description}
                    maxLength={200}
                    placeholder="简述该模板适用的场景或节点策略"
                    onChange={(event) => setDescription(event.target.value)}
                  />
                </Field>
              </div>
            </div>

            <div className="template-yaml-heading">
              <div className="template-content-heading">
                <FieldLabel id="template-yaml-label">模板内容</FieldLabel>
                <Segmented
                  className="template-mode-switch"
                  value={mode}
                  options={[
                    { value: 'visual', label: '可视化编辑' },
                    { value: 'yaml', label: 'YAML 编辑' },
                  ]}
                  onChange={(next) => (next === 'visual' ? enterVisualMode() : enterYamlMode())}
                />
              </div>
              <div className="flex items-center gap-1.5">
                {source === 'import' && (
                  <Button
                    variant="outline"
                    size="sm"
                    nativeButton={false}
                    render={<label className="cursor-pointer" />}
                  >
                    <Upload data-icon="inline-start" />
                    导入文件
                    <input className="sr-only" type="file" accept=".yaml,.yml,text/yaml" onChange={importFile} />
                  </Button>
                )}
                {mode === 'yaml' && (
                  <IconButton
                    label="格式化 YAML"
                    onClick={() => {
                      const formatted = formatYaml(yaml)
                      if (formatted) {
                        yamlRef.current = formatted
                        setYaml(formatted)
                      }
                    }}
                  >
                    <WandSparkles />
                  </IconButton>
                )}
              </div>
            </div>

            {mode === 'yaml' ? (
              <Suspense fallback={<div className="template-code-editor" />}>
                <YamlCodeEditor
                  className="template-code-editor"
                  value={yaml}
                  height="100%"
                  theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
                  onChange={(next) => {
                    yamlRef.current = next
                    visualDraftRef.current = null
                    setMaterializedDraft(null)
                    setYaml(next)
                    setVisualDraft(null)
                  }}
                  aria-labelledby="template-yaml-label"
                />
              </Suspense>
            ) : (
              visualDraft && (
                <VisualTemplateEditor
                  draft={visualDraft}
                  issues={visualIssues}
                  boundSlotKeys={boundSlotKeys}
                  locateTarget={locateTarget}
                  onChange={updateVisualDraft}
                  geoProvider={(type) => inferGeoSource(visualDraft.geo, type).provider}
                  customGeo={
                    inferGeoSource(visualDraft.geo, 'GEOSITE').provider === 'custom' ||
                    inferGeoSource(visualDraft.geo, 'GEOIP').provider === 'custom'
                  }
                />
              )
            )}
          </section>
          <aside className="template-editor-preview">
            <TemplatePreview className="h-full" yaml={previewYaml} sourceSlots={sourceSlots} />
          </aside>

          <div className="template-sticky-footer">
            <div className="template-sticky-footer-inner">
              {totalFooterErrors > 0 && (
                <div className="template-footer-error" role="alert">
                  <Popover
                    open={errorOpen}
                    onOpenChange={(open) => {
                      if (open) setLocateTarget(null)
                      setErrorOpen(open)
                    }}
                  >
                    <PopoverTrigger
                      type="button"
                      className="template-footer-error-trigger"
                      title={footerSummary}
                      aria-label={`查看错误详情：${footerSummary}`}
                    >
                      <CircleAlert className="size-4 shrink-0" />
                      <span className="truncate text-card-foreground">{footerSummary}</span>
                      <ChevronUp
                        className={cn('size-3.5 shrink-0 opacity-70 transition-transform', errorOpen && 'rotate-180')}
                      />
                    </PopoverTrigger>
                    <PopoverContent
                      side="top"
                      align="start"
                      sideOffset={10}
                      aria-labelledby={errorTitleId}
                      finalFocus={!locateTarget?.focus}
                      className="max-h-(--available-height) w-[min(32rem,calc(100vw-2rem))] max-w-(--available-width) gap-0 p-0"
                    >
                      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
                        <div className="flex items-center gap-1.5 text-sm font-medium text-destructive">
                          <CircleAlert className="size-4 shrink-0" />
                          <span id={errorTitleId}>
                            {error && activeVisualErrors.length === 0
                              ? '错误详情'
                              : `待修复问题 (${totalFooterErrors})`}
                          </span>
                        </div>
                        <div className="flex items-center gap-1">
                          {error && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              title="复制错误信息"
                              aria-label="复制错误信息"
                              onClick={() =>
                                void navigator.clipboard.writeText(error).then(
                                  () => toast.success('错误信息已复制'),
                                  () => toast.error('复制失败'),
                                )
                              }
                            >
                              <Copy className="size-3.5" />
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            title="收起详情"
                            aria-label="收起详情"
                            onClick={() => setErrorOpen(false)}
                          >
                            <X className="size-3.5" />
                          </Button>
                        </div>
                      </div>
                      <div className="max-h-72 min-h-0 overflow-y-auto overscroll-contain">
                        {error && (
                          <div
                            className={cn(
                              'px-3 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words text-destructive',
                              activeVisualErrors.length > 0 && 'border-b border-border',
                            )}
                          >
                            {error}
                          </div>
                        )}
                        {activeVisualErrors.length > 0 && (
                          <div className="divide-y divide-border/60">
                            {activeVisualErrors.map((issue) => (
                              <button
                                key={visualIssueKey(issue)}
                                type="button"
                                className="template-footer-issue-item"
                                onClick={() => {
                                  setErrorOpen(false)
                                  locateVisualIssue(issue, true)
                                }}
                              >
                                <span className="template-footer-issue-badge">{issueCategory(issue)}</span>
                                <span className="min-w-0 flex-1 text-left wrap-anywhere text-card-foreground">
                                  {issue.message}
                                </span>
                                <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </PopoverContent>
                  </Popover>
                  {error && activeVisualErrors.length === 0 && (
                    <button
                      type="button"
                      className="template-footer-error-close"
                      title="关闭错误提示"
                      aria-label="关闭错误提示"
                      onClick={clearError}
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>
              )}

              <div className="template-sticky-footer-actions">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={Boolean(busy)}
                  onClick={() => void navigate({ to: '/templates' })}
                  className="h-9 px-4"
                >
                  取消
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={Boolean(busy)}
                  onClick={() => void validate()}
                  className="h-9 px-4"
                >
                  {busy === 'validate' && <RefreshCw data-icon="inline-start" className="spin size-4" />}
                  {busy === 'validate' ? '正在校验...' : '校验语法'}
                </Button>
                <Button type="submit" disabled={Boolean(busy)} className="h-9 px-5 font-medium shadow-sm">
                  {busy === 'save' && <RefreshCw data-icon="inline-start" className="spin size-4" />}
                  {busy === 'save' ? '正在保存...' : id ? '保存模板' : '创建模板'}
                </Button>
              </div>
            </div>
          </div>
        </form>
      )}
      {slotLockMessage && (
        <AppConfirmDialog
          title={slotLockMessage}
          description="将用当前编辑内容创建新模板，包括尚未保存的修改。原模板及使用它的配置不受影响。"
          confirmLabel={busy === 'duplicate' ? '正在创建…' : '复制并创建新模板'}
          confirmVariant="default"
          busy={busy === 'duplicate'}
          onClose={() => setSlotLockMessage('')}
          onConfirm={() => void createFromDraft()}
        >
          {duplicateError && (
            <Alert variant="destructive">
              <AlertDescription>{duplicateError}</AlertDescription>
            </Alert>
          )}
        </AppConfirmDialog>
      )}
    </div>
  )
}
