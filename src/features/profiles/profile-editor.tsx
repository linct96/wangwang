import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { revalidateLogic, useForm, useStore } from '@tanstack/react-form'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import {
  ArrowLeft,
  Boxes,
  CheckCircle2,
  ChevronDown,
  Network,
  PanelRightOpen,
  Plug,
  RefreshCw,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'
import { api } from '@/api/client'
import { useApi, waitForJob } from '@/api/use-api'
import type {
  NodeOption,
  Profile,
  ProfileNodeBinding,
  ProfileSlotBinding,
  Source,
  TagOption,
  TemplateDetail,
  TemplateId,
  TemplateSummary,
} from '@/api/types'
import { AppConfirmDialog, IconButton, PageState } from '@/components/app-primitives'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { validRegex } from '../../../shared/regex'
import { SlotBindingEditor } from './slot-binding-editor'
import { SubscriptionSlotBindingEditor } from './subscription-slot-binding-editor'
import { SubscriptionSourcesEditor } from './subscription-sources-editor'
import { ProfilePreviewPanel } from './profile-preview-panel'
import { useProfilePreview } from './use-profile-preview'
import '@/styles/profile-editor.css'

const NODE_BINDING_EDITOR_SCOPE = { key: 'profile-node-binding', name: '全部节点', type: 'nodes' as const }

const EMPTY_NODE_BINDING: ProfileNodeBinding = { mode: 'source', sourceIds: [], includeRegex: null, excludeRegex: null }
const EMPTY_SUBSCRIPTION_SOURCE_IDS: string[] = []

const nodeBindingSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('source'),
    sourceIds: z.array(z.string()).max(20, '最多选择 20 个节点源'),
    includeRegex: z.string().nullable().refine(validRegex, '节点筛选正则格式无效'),
    excludeRegex: z.string().nullable().refine(validRegex, '节点过滤正则格式无效'),
  }),
  z.object({
    mode: z.literal('node'),
    nodeIds: z.array(z.string()).min(1, '请至少选择一个节点'),
    missingNodeIds: z.array(z.string()),
  }),
  z.object({
    mode: z.literal('tag'),
    tags: z.array(z.string()).min(1, '请至少选择一个节点标签').max(20, '标签不能超过 20 个'),
    includeRegex: z.string().nullable().refine(validRegex, '节点筛选正则格式无效'),
    excludeRegex: z.string().nullable().refine(validRegex, '节点过滤正则格式无效'),
  }),
])

function emptyBindings(template: TemplateSummary | undefined): ProfileSlotBinding[] {
  return (
    template?.sourceSlots.map(({ key }) => ({
      slotKey: key,
      mode: 'source' as const,
      sourceIds: [],
      includeRegex: null,
      excludeRegex: null,
    })) || []
  )
}

function hasConfiguration(binding: ProfileNodeBinding) {
  if (binding.mode === 'node') return binding.nodeIds.length > 0
  if (binding.mode === 'tag') return binding.tags.length > 0 || Boolean(binding.includeRegex || binding.excludeRegex)
  return binding.sourceIds.length > 0 || Boolean(binding.includeRegex || binding.excludeRegex)
}

export function NewProfilePage() {
  const { templateId } = useSearch({ from: '/app/profiles/new' })
  return <ProfileEditor initialTemplateId={templateId as TemplateId | undefined} />
}

export function EditProfilePage() {
  const { id } = useParams({ from: '/app/profiles/$id/edit' })
  return <ProfileEditor key={id} id={id} />
}

function ProfileEditor({ id, initialTemplateId }: { id?: string; initialTemplateId?: TemplateId }) {
  const navigate = useNavigate()
  const {
    data: templates = [],
    error: templateError,
    loading: templatesLoading,
  } = useApi<TemplateSummary[]>('/templates')
  const custom = useMemo(() => templates.filter((template) => template.kind === 'custom'), [templates])
  const {
    data: sources = [],
    error: sourceError,
    loading: sourcesLoading,
  } = useApi<Source[]>('/sources?includeSystem=1')
  const { data: tagOptions = [], error: tagError, loading: tagsLoading } = useApi<TagOption[]>('/tags')
  const { data: nodes = [], error: nodesError, loading: nodesLoading } = useApi<NodeOption[]>('/nodes/options')

  const [profile, setProfile] = useState<Profile>()
  const [profileError, setProfileError] = useState('')
  const [profileLoading, setProfileLoading] = useState(Boolean(id))
  const [error, setError] = useState('')
  const [phase, setPhase] = useState<'idle' | 'saving' | 'generating'>('idle')
  const [pendingTemplate, setPendingTemplate] = useState<{ id: TemplateId; lost: string[] }>()
  const [collapsedSlotKeys, setCollapsedSlotKeys] = useState<Record<string, boolean>>({})
  const [mobileTab, setMobileTab] = useState<'form' | 'preview'>('form')
  const [previewCollapsed, setPreviewCollapsed] = useState(false)
  const [formMounted, setFormMounted] = useState(false)

  const [basicExpanded, setBasicExpanded] = useState(true)
  const [nodesExpanded, setNodesExpanded] = useState(true)
  const [subscriptionsExpanded, setSubscriptionsExpanded] = useState(true)
  const [validationTarget, setValidationTarget] = useState<{ sectionId: string; field: string }>()

  const [templateDetailsCache, setTemplateDetailsCache] = useState(() => new Map<string, TemplateDetail>())
  const [templateDetailError, setTemplateDetailError] = useState<{ id: TemplateId; message: string }>()
  const [templateDetailAttempt, setTemplateDetailAttempt] = useState(0)
  const initialized = useRef(false)

  const form = useForm({
    defaultValues: {
      name: '',
      templateId: initialTemplateId && !initialTemplateId.startsWith('builtin:') ? initialTemplateId : '',
      nodeBinding: EMPTY_NODE_BINDING,
      subscriptionSourceIds: EMPTY_SUBSCRIPTION_SOURCE_IDS,
      slotBindings: [] as ProfileSlotBinding[],
    },
    validationLogic: revalidateLogic(),
    validators: {
      onDynamic: z
        .object({
          name: z.string().trim().min(1, '请输入配置名称').max(60, '名称不能超过 60 个字符'),
          subscriptionSourceIds: z.array(z.string()),
          nodeBinding: z.custom<ProfileNodeBinding>(),
          slotBindings: z.array(
            z.discriminatedUnion('mode', [
              z.object({
                slotKey: z.string(),
                mode: z.literal('source'),
                sourceIds: z.array(z.string()).min(1, '请至少选择一个节点源'),
                includeRegex: z.string().nullable().refine(validRegex, '节点筛选正则格式无效'),
                excludeRegex: z.string().nullable().refine(validRegex, '节点过滤正则格式无效'),
              }),
              z.object({
                slotKey: z.string(),
                mode: z.literal('node'),
                nodeIds: z.array(z.string()).min(1, '请至少选择一个节点'),
                missingNodeIds: z.array(z.string()),
              }),
              z.object({
                slotKey: z.string(),
                mode: z.literal('tag'),
                tags: z.array(z.string()).min(1, '请至少选择一个节点标签').max(20, '标签不能超过 20 个'),
                includeRegex: z.string().nullable().refine(validRegex, '节点筛选正则格式无效'),
                excludeRegex: z.string().nullable().refine(validRegex, '节点过滤正则格式无效'),
              }),
            ]),
          ),
          templateId: z.custom<TemplateId>(
            (value) => custom.some((template) => template.id === value),
            '请选择自定义模板，内置模板需先复制后使用',
          ),
        })
        .superRefine((value, context) => {
          const template = templates.find(({ id }) => id === value.templateId)
          if (template?.includesAllProviders && value.subscriptionSourceIds.length > 20) {
            context.addIssue({ code: 'custom', message: '最多选择 20 个订阅源', path: ['subscriptionSourceIds'] })
          }
          if (!template?.includesAllProxies) return

          const parsed = nodeBindingSchema.safeParse(value.nodeBinding)
          if (!parsed.success) {
            for (const issue of parsed.error.issues)
              context.addIssue({ ...issue, path: ['nodeBinding', ...issue.path] })
            return
          }
          if (
            parsed.data.mode === 'source' &&
            !parsed.data.sourceIds.length &&
            !(template.includesAllProviders && value.subscriptionSourceIds.length) &&
            !template.sourceSlots.some(({ type }) => type === 'subscription')
          ) {
            context.addIssue({
              code: 'custom',
              message: template.includesAllProviders ? '请选择全部节点或全部订阅源' : '请至少选择一个节点源',
              path: ['nodeBinding', 'sourceIds'],
            })
          }
        }),
    },
    onSubmitInvalid: ({ value, formApi }) => {
      const field = Object.keys(formApi.state.errorMap.onDynamic ?? {})[0]
      if (!field) return
      let sectionId = 'profile-basic-section'
      if (field.startsWith('slotBindings[')) {
        const index = Number(field.match(/^slotBindings\[(\d+)\]/)?.[1])
        const slotKey = value.slotBindings[index]?.slotKey
        if (!slotKey) return
        setCollapsedSlotKeys((previous) => ({ ...previous, [slotKey]: false }))
        sectionId = `profile-slot-${slotKey}`
      } else if (field.startsWith('nodeBinding')) {
        setNodesExpanded(true)
        sectionId = 'profile-nodes-section'
      } else if (field.startsWith('subscriptionSourceIds')) {
        setSubscriptionsExpanded(true)
        sectionId = 'profile-subscriptions-section'
      } else {
        setBasicExpanded(true)
      }
      setMobileTab('form')
      setValidationTarget({ sectionId, field })
    },
    onSubmit: async ({ value }) => {
      setError('')
      setPhase('saving')
      try {
        const template = templates.find(({ id }) => id === value.templateId)
        const nodeBinding = template?.includesAllProxies ? value.nodeBinding : undefined
        const result = await api<{ profile: Profile; jobId: string }>(id ? `/profiles/${id}` : '/profiles', {
          method: id ? 'PATCH' : 'POST',
          body: JSON.stringify({
            name: value.name,
            tags: [],
            templateId: value.templateId,
            subscriptionSourceIds: template?.includesAllProviders ? value.subscriptionSourceIds : undefined,
            nodeBinding:
              nodeBinding?.mode === 'node' ? { mode: nodeBinding.mode, nodeIds: nodeBinding.nodeIds } : nodeBinding,
            slotBindings: value.slotBindings.map((binding) =>
              binding.mode === 'node'
                ? { slotKey: binding.slotKey, mode: binding.mode, nodeIds: binding.nodeIds }
                : binding,
            ),
            enabled: profile?.enabled ?? true,
          }),
        })
        setPhase('generating')
        try {
          await waitForJob(result.jobId)
          toast.success(id ? '配置已更新并重新生成' : '配置创建并生成成功')
        } catch (reason) {
          toast.error(`配置已保存，但生成过程遇到异常：${reason instanceof Error ? reason.message : '未知错误'}`)
        }
        await navigate({ to: '/profiles' })
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : '保存失败')
        setPhase('idle')
      }
    },
  })

  useEffect(() => {
    if (!validationTarget) return
    const section = document.getElementById(validationTarget.sectionId)
    if (!section) return
    section.scrollIntoView({ block: 'center', behavior: 'instant' })
    const control =
      (validationTarget.field === 'templateId' ? document.getElementById('profile-template') : null) ??
      section.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled)') ??
      section.querySelector<HTMLElement>(
        '.profile-section-body input:not(:disabled), .profile-section-body button:not(:disabled)',
      )
    const focusTarget = control ?? section
    focusTarget.focus({ preventScroll: true })
  }, [validationTarget])

  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    void api<Profile>(`/profiles/${id}`, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) {
          setProfile(value)
          setProfileError('')
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setProfileError(reason instanceof Error ? reason.message : '配置加载失败')
      })
      .finally(() => {
        if (!controller.signal.aborted) setProfileLoading(false)
      })
    return () => controller.abort()
  }, [id])

  useEffect(() => {
    if (initialized.current || !formMounted || !templates.length || (id && !profile)) return
    initialized.current = true
    const selectedTemplate = custom.find(({ id: templateId }) => templateId === initialTemplateId) || custom[0]

    const initialBindings = profile ? profile.slotBindings : emptyBindings(selectedTemplate)

    form.reset(
      profile
        ? {
            name: profile.name,
            templateId: profile.templateId,
            nodeBinding: profile.nodeBinding,
            subscriptionSourceIds: profile.subscriptionSourceIds,
            slotBindings: profile.slotBindings,
          }
        : {
            name: '',
            templateId: selectedTemplate?.id || '',
            nodeBinding: EMPTY_NODE_BINDING,
            subscriptionSourceIds: EMPTY_SUBSCRIPTION_SOURCE_IDS,
            slotBindings: initialBindings,
          },
      { keepDefaultValues: true },
    )
  }, [form, id, initialTemplateId, profile, templates, custom, formMounted])

  const selectedTemplateId = useStore(form.store, (state) => state.values.templateId)
  const selectedTemplate = templates.find(({ id }) => id === selectedTemplateId)
  const { includesAllProxies, includesAllProviders } = selectedTemplate ?? {}
  const templateDetail = templateDetailsCache.get(selectedTemplateId)
  const templateDetailLoading = Boolean(
    selectedTemplateId && !templateDetail && templateDetailError?.id !== selectedTemplateId,
  )

  useEffect(() => {
    if (!selectedTemplateId || templateDetailsCache.has(selectedTemplateId)) return
    const controller = new AbortController()
    void api<TemplateDetail>(`/templates/${selectedTemplateId}`, { signal: controller.signal })
      .then((detail) => {
        if (!controller.signal.aborted) {
          setTemplateDetailsCache((current) => new Map(current).set(selectedTemplateId, detail))
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setTemplateDetailError({
            id: selectedTemplateId,
            message: reason instanceof Error ? reason.message : '模板详情加载失败',
          })
        }
      })
    return () => controller.abort()
  }, [selectedTemplateId, templateDetailAttempt, templateDetailsCache])

  const loading = profileLoading || templatesLoading || sourcesLoading || tagsLoading || nodesLoading
  const loadError = profileError || templateError || sourceError || tagError || nodesError

  function applyTemplate(templateId: TemplateId) {
    const previous = new Map(form.state.values.slotBindings.map((binding) => [binding.slotKey, binding]))
    const template = templates.find(({ id: currentId }) => currentId === templateId)
    const newBindings =
      template?.sourceSlots.map(
        ({ key }) =>
          previous.get(key) || {
            slotKey: key,
            mode: 'source' as const,
            sourceIds: [],
            includeRegex: null,
            excludeRegex: null,
          },
      ) || []

    setTemplateDetailError(undefined)
    form.setFieldValue('templateId', templateId)
    form.setFieldValue('slotBindings', newBindings)
    setCollapsedSlotKeys({})
    setPendingTemplate(undefined)
  }

  function requestTemplateChange(templateId: TemplateId) {
    if (!templateId || templateId === form.state.values.templateId) return
    const nextKeys = new Set(
      templates.find(({ id: currentId }) => currentId === templateId)?.sourceSlots.map(({ key }) => key),
    )
    const currentTemplate = templates.find(({ id: currentId }) => currentId === form.state.values.templateId)
    const lost = form.state.values.slotBindings.flatMap((binding) => {
      if (nextKeys.has(binding.slotKey) || !hasConfiguration(binding)) return []
      const name = currentTemplate?.sourceSlots.find(({ key }) => key === binding.slotKey)?.name || binding.slotKey
      return [
        `${name}：${
          binding.mode === 'node'
            ? `已指定 ${binding.nodeIds.length} 个节点`
            : binding.mode === 'tag'
              ? `已选择 ${binding.tags.length} 个节点标签`
              : `已选择 ${binding.sourceIds.length} 个节点源`
        }`,
      ]
    })
    if (lost.length) setPendingTemplate({ id: templateId, lost })
    else applyTemplate(templateId)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    await form.handleSubmit()
  }

  return (
    <div className="profile-editor-page">
      <div className="page-heading">
        <div className="title-with-back">
          <IconButton label="返回" onClick={() => void navigate({ to: '/profiles' })}>
            <ArrowLeft className="size-4" />
          </IconButton>
          <h1>{id ? '编辑配置' : '新建订阅配置'}</h1>
        </div>
      </div>

      <PageState loading={loading} error={loadError} />

      {!loading && !loadError && (
        <form
          ref={(node) => {
            if (node) setFormMounted(true)
          }}
          onSubmit={submit}
          noValidate
        >
          <div className="profile-editor-mobile-switcher">
            <Segmented
              block
              value={mobileTab}
              onChange={(val) => setMobileTab(val as 'form' | 'preview')}
              options={[
                { value: 'form', label: '配置参数' },
                { value: 'preview', label: '实时代理组预览' },
              ]}
            />
          </div>

          <div className={cn('profile-editor-layout', previewCollapsed && 'profile-editor-layout-collapsed')}>
            <main className={cn('profile-editor-main', mobileTab !== 'form' && 'profile-pane-mobile-hidden')}>
              {/* 模块 1：基础信息 */}
              <section id="profile-basic-section" className="profile-section" tabIndex={-1} aria-label="基础信息">
                <form.Subscribe selector={(state) => [state.values.name, state.values.templateId] as const}>
                  {([name, templateId]) => {
                    const selectedTemplate = templates.find((t) => t.id === templateId)
                    return (
                      <>
                        <div className="profile-section-header">
                          <div
                            className="profile-section-header-trigger"
                            role="button"
                            tabIndex={0}
                            onClick={() => setBasicExpanded((prev) => !prev)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                setBasicExpanded((prev) => !prev)
                              }
                            }}
                          >
                            <ChevronDown className={cn('profile-collapse-icon', basicExpanded && 'expanded')} />
                            <div className="flex items-center gap-2">
                              <Zap className="size-4 text-amber-500" />
                              <strong className="text-sm font-semibold text-foreground">基础信息</strong>
                            </div>

                            <div className="profile-section-badges hidden sm:flex items-center gap-1.5 ml-1">
                              {selectedTemplate && (
                                <Badge variant="outline" className="text-xs">
                                  {selectedTemplate.name}
                                </Badge>
                              )}
                            </div>
                          </div>

                          <div className="profile-section-actions" onClick={(e) => e.stopPropagation()}>
                            {!basicExpanded && name && (
                              <span className="text-xs text-muted-foreground hidden sm:inline truncate max-w-[200px]">
                                {name}
                              </span>
                            )}
                          </div>
                        </div>

                        {basicExpanded && (
                          <div className="profile-section-body p-4 pt-3.5 flex flex-col gap-4 border-t border-border">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                              <form.Field name="name">
                                {(field) => {
                                  const invalid = field.state.meta.isTouched && !field.state.meta.isValid
                                  return (
                                    <Field data-invalid={invalid}>
                                      <FieldLabel htmlFor="profile-name" className="text-sm font-medium">
                                        配置名称 <span className="text-destructive">*</span>
                                      </FieldLabel>
                                      <Input
                                        id="profile-name"
                                        value={field.state.value}
                                        onBlur={field.handleBlur}
                                        onChange={(event) => field.handleChange(event.target.value)}
                                        placeholder="例如：日常主力聚合 / 极速游戏专线"
                                        aria-invalid={invalid}
                                      />
                                      {invalid && <FieldError errors={field.state.meta.errors} />}
                                    </Field>
                                  )
                                }}
                              </form.Field>

                              <form.Field name="templateId">
                                {(field) => (
                                  <Field data-invalid={field.state.meta.isTouched && !field.state.meta.isValid}>
                                    <FieldLabel htmlFor="profile-template" className="text-sm font-medium">
                                      规则模板 <span className="text-destructive">*</span>
                                    </FieldLabel>
                                    <Select
                                      items={templates.map((template) => ({
                                        value: template.id,
                                        label: template.name,
                                      }))}
                                      value={field.state.value}
                                      onValueChange={(value) =>
                                        value !== null && requestTemplateChange(value as TemplateId)
                                      }
                                    >
                                      <SelectTrigger
                                        id="profile-template"
                                        className="w-full"
                                        onBlur={field.handleBlur}
                                        aria-invalid={field.state.meta.isTouched && !field.state.meta.isValid}
                                      >
                                        <SelectValue placeholder="选择规则模板" />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectGroup>
                                          {custom.map((template) => (
                                            <SelectItem key={template.id} value={template.id}>
                                              {template.name}
                                            </SelectItem>
                                          ))}
                                        </SelectGroup>
                                      </SelectContent>
                                    </Select>
                                    {(!custom.length || field.state.value.startsWith('builtin:')) && (
                                      <FieldDescription>
                                        内置模板需先复制后使用。
                                        <Button
                                          type="button"
                                          variant="link"
                                          size="sm"
                                          onClick={() => void navigate({ to: '/templates' })}
                                        >
                                          前往模板库
                                        </Button>
                                      </FieldDescription>
                                    )}
                                    {field.state.meta.isTouched && !field.state.meta.isValid && (
                                      <FieldError errors={field.state.meta.errors} />
                                    )}
                                  </Field>
                                )}
                              </form.Field>
                            </div>
                          </div>
                        )}
                      </>
                    )
                  }}
                </form.Subscribe>
              </section>

              {includesAllProviders && (
                <form.Field name="subscriptionSourceIds">
                  {(field) => (
                    <section
                      id="profile-subscriptions-section"
                      className="profile-section flex flex-col gap-0"
                      tabIndex={-1}
                      aria-label="全部订阅源"
                    >
                      <div className="profile-section-header">
                        <div
                          className="profile-section-header-trigger"
                          role="button"
                          tabIndex={0}
                          aria-expanded={subscriptionsExpanded}
                          aria-controls="profile-subscription-sources"
                          onClick={() => setSubscriptionsExpanded((prev) => !prev)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              setSubscriptionsExpanded((prev) => !prev)
                            }
                          }}
                        >
                          <ChevronDown className={cn('profile-collapse-icon', subscriptionsExpanded && 'expanded')} />
                          <div className="flex items-center gap-2">
                            <Boxes className="size-4 text-indigo-500" />
                            <strong className="text-sm font-semibold text-foreground">全部订阅源</strong>
                          </div>
                        </div>
                        <div className="profile-section-actions">
                          {field.state.value.length > 0 ? (
                            <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                              <CheckCircle2 className="size-3.5" />
                              <span className="hidden sm:inline">已配置</span>
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground hidden sm:inline">未配置</span>
                          )}
                        </div>
                      </div>
                      {subscriptionsExpanded && (
                        <div
                          id="profile-subscription-sources"
                          className="profile-section-body p-4 pt-3.5 flex flex-col gap-4 border-t border-border"
                        >
                          <SubscriptionSourcesEditor
                            sourceIds={field.state.value}
                            sources={sources}
                            onChange={field.handleChange}
                          />
                          {!field.state.meta.isValid && (
                            <div className="pt-2">
                              <FieldError errors={field.state.meta.errors} />
                            </div>
                          )}
                        </div>
                      )}
                    </section>
                  )}
                </form.Field>
              )}

              {includesAllProxies && (
                <form.Field name="nodeBinding">
                  {(field) => (
                    <section
                      id="profile-nodes-section"
                      className="profile-section flex flex-col gap-0"
                      tabIndex={-1}
                      aria-label="全部节点"
                    >
                      <div className="profile-section-header">
                        <div
                          className="profile-section-header-trigger"
                          role="button"
                          tabIndex={0}
                          onClick={() => setNodesExpanded((prev) => !prev)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              setNodesExpanded((prev) => !prev)
                            }
                          }}
                        >
                          <ChevronDown className={cn('profile-collapse-icon', nodesExpanded && 'expanded')} />
                          <div className="flex items-center gap-2">
                            <Network className="size-4 text-amber-500" />
                            <strong className="text-sm font-semibold text-foreground">全部节点</strong>
                          </div>
                        </div>
                        <div className="profile-section-actions">
                          {hasConfiguration(field.state.value) ? (
                            <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                              <CheckCircle2 className="size-3.5" />
                              <span className="hidden sm:inline">已配置</span>
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground hidden sm:inline">未配置</span>
                          )}
                        </div>
                      </div>

                      {nodesExpanded && (
                        <div className="profile-section-body p-4 pt-3.5 flex flex-col gap-4 border-t border-border">
                          <SlotBindingEditor
                            slot={NODE_BINDING_EDITOR_SCOPE}
                            allowReorder={false}
                            value={field.state.value}
                            sources={sources}
                            nodes={nodes}
                            tags={tagOptions}
                            onChange={field.handleChange}
                          />
                          {!field.state.meta.isValid && (
                            <div className="pt-2">
                              <FieldError errors={field.state.meta.errors} />
                            </div>
                          )}
                        </div>
                      )}
                    </section>
                  )}
                </form.Field>
              )}

              {/* 动态节点槽保持独立绑定。 */}
              <form.Subscribe
                selector={(state) =>
                  [state.values.templateId, state.values.slotBindings, state.submissionAttempts] as const
                }
              >
                {([templateId, , submissionAttempts]) => {
                  const currentTemplate = templates.find(({ id: currentId }) => currentId === templateId)
                  const slots = currentTemplate?.sourceSlots || []
                  if (slots.length === 0) return null

                  const isSlotExpanded = (key: string) => !collapsedSlotKeys[key]
                  const toggleSlot = (key: string) => setCollapsedSlotKeys((prev) => ({ ...prev, [key]: !prev[key] }))

                  return (
                    <form.Field name="slotBindings">
                      {(field) => (
                        <>
                          {slots.map((slot) => {
                            const binding = field.state.value.find(({ slotKey }) => slotKey === slot.key)
                            if (!binding) return null
                            const isConfigured = hasConfiguration(binding)
                            const isExpanded = isSlotExpanded(slot.key)

                            return (
                              <section
                                key={slot.key}
                                id={`profile-slot-${slot.key}`}
                                className="profile-section"
                                tabIndex={-1}
                                aria-label={slot.name}
                              >
                                <div className="profile-section-header">
                                  <div
                                    className="profile-section-header-trigger"
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => toggleSlot(slot.key)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault()
                                        toggleSlot(slot.key)
                                      }
                                    }}
                                  >
                                    <ChevronDown className={cn('profile-collapse-icon', isExpanded && 'expanded')} />
                                    <div className="flex items-center gap-2 min-w-0">
                                      <Plug
                                        className={cn(
                                          'size-4 shrink-0',
                                          slot.type === 'subscription' ? 'text-indigo-500' : 'text-amber-500',
                                        )}
                                      />
                                      <strong className="text-sm font-semibold text-foreground truncate">
                                        {slot.name}
                                      </strong>
                                    </div>

                                    {(binding.mode === 'source' || binding.mode === 'tag') &&
                                      (binding.includeRegex || binding.excludeRegex) && (
                                        <div className="profile-section-badges hidden sm:flex items-center gap-1.5 ml-1">
                                          <Badge variant="outline" className="text-xs hidden md:inline-flex">
                                            正则已启用
                                          </Badge>
                                        </div>
                                      )}
                                  </div>

                                  <div className="profile-section-actions" onClick={(e) => e.stopPropagation()}>
                                    {isConfigured ? (
                                      <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                                        <CheckCircle2 className="size-3.5" />
                                        <span className="hidden sm:inline">已配置</span>
                                      </span>
                                    ) : (
                                      <span className="text-xs text-muted-foreground hidden sm:inline">未配置</span>
                                    )}
                                  </div>
                                </div>

                                {isExpanded && (
                                  <div className="profile-section-body p-4 pt-3.5 flex flex-col gap-4 border-t border-border">
                                    {slot.type === 'subscription' ? (
                                      <SubscriptionSlotBindingEditor
                                        slot={slot}
                                        value={binding}
                                        sources={sources}
                                        showValidation={submissionAttempts > 0}
                                        onChange={(next) =>
                                          field.handleChange(
                                            field.state.value.map((item) =>
                                              item.slotKey === slot.key ? { ...next, slotKey: slot.key } : item,
                                            ),
                                          )
                                        }
                                      />
                                    ) : (
                                      <SlotBindingEditor
                                        slot={slot}
                                        value={binding}
                                        sources={sources}
                                        nodes={nodes}
                                        tags={tagOptions}
                                        onChange={(next) =>
                                          field.handleChange(
                                            field.state.value.map((item) =>
                                              item.slotKey === slot.key ? { ...next, slotKey: slot.key } : item,
                                            ),
                                          )
                                        }
                                      />
                                    )}
                                  </div>
                                )}
                              </section>
                            )
                          })}

                          {!field.state.meta.isValid && (
                            <div className="pt-1">
                              <FieldError errors={field.state.meta.errors} />
                            </div>
                          )}
                        </>
                      )}
                    </form.Field>
                  )
                }}
              </form.Subscribe>

              {error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
            </main>

            <aside
              className={cn(
                'profile-editor-aside',
                previewCollapsed && 'profile-editor-aside-collapsed',
                mobileTab !== 'preview' && 'profile-pane-mobile-hidden',
              )}
            >
              <form.Subscribe
                selector={(state) =>
                  [
                    state.values.templateId,
                    state.values.nodeBinding,
                    state.values.subscriptionSourceIds,
                    state.values.slotBindings,
                  ] as const
                }
              >
                {([templateId, nodeBinding, subscriptionSourceIds, slotBindings]) => (
                  <LivePreviewWrapper
                    templateDetail={templateDetail}
                    templateDetailLoading={templateDetailLoading}
                    templateDetailError={templateDetailError}
                    onRetryTemplateDetail={() => {
                      setTemplateDetailError(undefined)
                      setTemplateDetailAttempt((value) => value + 1)
                    }}
                    templateId={templateId}
                    nodeBinding={includesAllProxies ? nodeBinding : EMPTY_NODE_BINDING}
                    subscriptionSourceIds={includesAllProviders ? subscriptionSourceIds : EMPTY_SUBSCRIPTION_SOURCE_IDS}
                    slotBindings={slotBindings}
                    nodes={nodes}
                    sources={sources}
                    onToggleCollapse={() => setPreviewCollapsed((prev) => !prev)}
                  />
                )}
              </form.Subscribe>
            </aside>
          </div>

          <div className="profile-sticky-footer">
            <div className="profile-sticky-footer-inner">
              <form.Subscribe selector={(state) => [state.values, state.isSubmitting, state.canSubmit] as const}>
                {([values, isSubmitting, canSubmit]) => {
                  const unavailableSubscription = templates
                    .find(({ id }) => id === values.templateId)
                    ?.sourceSlots.filter(({ type }) => type === 'subscription')
                    .some((slot) => {
                      const binding = values.slotBindings.find(({ slotKey }) => slotKey === slot.key)
                      if (!binding) return true
                      if (binding.mode === 'source' && binding.sourceIds.length === 0) return false
                      if (binding.mode !== 'source' || binding.sourceIds.length !== 1) return true
                      const source = sources.find(({ id }) => id === binding.sourceIds[0])
                      return !source || source.kind !== 'url' || !source.enabled || !source.url
                    })
                  const unavailable =
                    unavailableSubscription ||
                    (includesAllProviders &&
                      values.subscriptionSourceIds.some((id) => {
                        const source = sources.find((source) => source.id === id)
                        return !source || source.kind !== 'url' || !source.enabled || !source.url
                      })) ||
                    [includesAllProxies ? values.nodeBinding : EMPTY_NODE_BINDING, ...values.slotBindings].some(
                      (binding) =>
                        binding.mode === 'node' &&
                        binding.nodeIds.some((nodeId) => {
                          const node = nodes.find(({ id: currentId }) => currentId === nodeId)
                          return !node || !node.enabled || !node.sourceEnabled
                        }),
                    )

                  return (
                    <div className="flex items-center gap-3">
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={phase !== 'idle'}
                        onClick={() => void navigate({ to: '/profiles' })}
                        className="h-9 px-4"
                      >
                        取消
                      </Button>

                      <Button
                        type="submit"
                        disabled={Boolean(isSubmitting) || !canSubmit || unavailable || phase !== 'idle'}
                        className="h-9 px-5 font-medium shadow-sm"
                      >
                        {phase !== 'idle' && <RefreshCw data-icon="inline-start" className="spin size-4" />}
                        {phase === 'generating'
                          ? '正在生成配置...'
                          : phase === 'saving'
                            ? id
                              ? '正在保存...'
                              : '正在创建...'
                            : id
                              ? '保存并生成'
                              : '创建并生成'}
                      </Button>
                    </div>
                  )
                }}
              </form.Subscribe>
            </div>
          </div>
        </form>
      )}

      {pendingTemplate && (
        <AppConfirmDialog
          title="更换模板确认"
          description="更换模板将移除在新模板中不存在的动态节点槽配置："
          confirmLabel="确认更换模板"
          onClose={() => setPendingTemplate(undefined)}
          onConfirm={() => applyTemplate(pendingTemplate.id)}
        >
          <ul className="profile-template-loss-list">
            {pendingTemplate.lost.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </AppConfirmDialog>
      )}
    </div>
  )
}

function LivePreviewWrapper({
  templateDetail,
  templateDetailLoading,
  templateDetailError,
  onRetryTemplateDetail,
  templateId,
  nodeBinding,
  subscriptionSourceIds,
  slotBindings,
  nodes,
  sources,
  onToggleCollapse,
}: {
  templateDetail: TemplateDetail | undefined
  templateDetailLoading: boolean
  templateDetailError: { id: TemplateId; message: string } | undefined
  onRetryTemplateDetail: () => void
  templateId: TemplateId
  nodeBinding: ProfileNodeBinding
  subscriptionSourceIds: string[]
  slotBindings: ProfileSlotBinding[]
  nodes: NodeOption[]
  sources: Source[]
  onToggleCollapse?: () => void
}) {
  const currentTemplate = templateDetail?.id === templateId ? templateDetail : undefined
  const currentError = templateDetailError?.id === templateId ? templateDetailError.message : ''
  const preview = useProfilePreview(currentTemplate, nodeBinding, slotBindings, nodes, subscriptionSourceIds)

  return (
    <>
      <button
        type="button"
        onClick={onToggleCollapse}
        className="profile-preview-collapsed-bar"
        title="点击展开实时预览面板"
        aria-label="展开实时预览面板"
      >
        <div className="collapsed-bar-header">
          <PanelRightOpen className="size-4 text-primary" />
        </div>
        <div className="collapsed-bar-title">配置预览</div>
        {preview.groups.length > 0 && (
          <div className="collapsed-bar-badge" title={`${preview.groups.length} 个策略组`}>
            {preview.groups.length}
          </div>
        )}
      </button>

      <div className="profile-preview-expanded-wrap">
        {currentError && (
          <Alert variant="destructive">
            <AlertDescription>
              {currentError}
              <Button type="button" variant="outline" size="sm" onClick={onRetryTemplateDetail}>
                重试加载模板
              </Button>
            </AlertDescription>
          </Alert>
        )}
        <ProfilePreviewPanel
          preview={preview}
          sourceSlots={currentTemplate?.sourceSlots}
          loading={templateDetailLoading || (!currentTemplate && !currentError)}
          templateId={templateId}
          nodeBinding={nodeBinding}
          subscriptionSourceIds={subscriptionSourceIds}
          sources={sources}
          slotBindings={slotBindings}
          onToggleCollapse={onToggleCollapse}
        />
      </div>
    </>
  )
}
