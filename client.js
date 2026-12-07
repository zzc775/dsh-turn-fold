/**
 * TurnFold settings page.
 *
 * This contribution is the plugin's ONLY settings surface. DSH does not render
 * a form from the plugin's Schemastery `Config` — that schema validates the
 * row's `config` at activation, nothing more. The page therefore owns both
 * halves:
 *
 *   1. the editable settings, written back through `ctx.configForms` (the same
 *      shared form the plugin manager uses), and
 *   2. the live state a static form cannot express — which providers the host
 *      actually offers, which placement the next request takes, and whether the
 *      external compressor knows about this plugin.
 *
 * Registration uses `plugins.bundle.config` keyed by the package name, which is
 * the bundle's own page. `plugins.row.config` would key a single row inside the
 * bundle and is a different surface; registering there leaves the bundle page
 * empty, which is exactly how this looked when it was wrong.
 */
window.__ModuleLoader__.load({
  id: 'dsh-turn-fold',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PACKAGE_NAME = 'dsh-turn-fold'
    const ENTRY_ID = 'turn-fold'
    const NS = 'turn-fold'
    const STATUS_ROUTE = 'api/dsh-turn-fold/status'

    /** Fields this page edits, in display order. */
    const FIELDS = Object.freeze([
      'enabled', 'providers', 'foldAtUnits', 'keepRecentUnits', 'foldCompletedReplay', 'replayUpstreamOrigins',
      'placement', 'overhead', 'retryOnLimitError', 'maxLimitRetries',
      'autoRegister', 'diagnostics',
    ])

    const LIMITS = Object.freeze({
      foldAtUnits: [8, 95],
      keepRecentUnits: [0, 500],
      overhead: [0, 1],
      maxLimitRetries: [0, 5],
    })

    const zh = {
      title: 'TurnFold 设置',
      enabled: '启用折叠',
      enabledHint: '保存后同步实际出口；关闭后停止折叠后续请求。',
      providerSection: '供应商',
      providersHint: '勾选需要折叠的供应商；一个都不选表示全部供应商。',
      searchProviders: '搜索供应商',
      searchProvidersPlaceholder: '按名称或 ID 筛选',
      selectedOnly: '只看已选',
      selected: '已选',
      noProvidersFound: '没有匹配的供应商。',
      directoryEmpty: '宿主未返回供应商目录，可用下方手动添加。',
      manual: '手动添加 provider ID',
      manualPlaceholder: '例如：my-provider',
      providerIdHint: '填写 DSH 中配置的 provider ID，不是 API 密钥、URL 或模型名。',
      add: '添加',
      remove: '移除',
      invalidId: 'ID 不能含空白字符或 URL 协议。',
      duplicateId: '该 ID 已选中。',
      pendingId: '输入框里还有未添加的 ID。',
      allProviders: '全部供应商',
      unknown: '未知',
      foldAtUnits: '触发阈值（轮）',
      foldAtUnitsHint: '会话轮次达到该值后才折叠。',
      keepRecentUnits: '保留近期（轮）',
      keepRecentUnitsHint: '始终原样保留的近期轮数，只折叠更早的历史。',
      foldCompletedReplay: '归档旧推理回合',
      foldCompletedReplayHint: '仅允许的上游出口：保留旧回合可见原文，不再回放其加密推理状态；近期回合及本地原始会话保留。关闭时，历史可能仍超轮次上限。保存后自动同步出口，结果见运行状态。',
      replayUpstreamOrigins: '允许归档回放的上游地址',
      replayUpstreamOriginsHint: '每行一个 HTTP(S) origin，例如 https://api.example.com；不含路径、凭据、查询或片段。默认空列表不归档任何上游的加密推理。',
      replayUpstreamOriginsError: '请输入有效的 HTTP(S) origin，不含路径、凭据、查询或片段。',
      placement: '折叠位点',
      placementHint: '自动时按压缩器选择：bili 活跃走 egress，否则走 stream。',
      auto: '自动',
      overhead: '允许膨胀',
      overheadHint: '折叠后体积增长超过该比例即放弃。',
      advanced: '高级',
      retryOnLimitError: '轮次限制后重试',
      retryOnLimitErrorHint: '仅 stream 位点生效。',
      maxLimitRetries: '重试次数',
      autoRegister: '自动注册到 bili',
      autoRegisterHint: '把本插件写入 billion-context 的 egressTransforms。',
      diagnostics: '保留诊断',
      diagnosticsHint: '记录会话/供应商/模型 ID 与计数，不含密钥或消息正文。',
      save: '保存',
      saving: '保存中…',
      saved: '已保存',
      savedEgress: '已保存；出口同步结果见下方运行状态。',
      saveFailed: '保存失败',
      reload: '放弃修改',
      unsaved: '有未保存的修改',
      conflict: '设置已在别处修改，请刷新后再改',
      unavailable: '宿主的配置表单不可用',
      readOnly: '当前设置只读',
      status: '运行状态',
      statusLoading: '正在读取状态…',
      statusUnavailable: '状态路由未响应。',
      placementRow: '策略位点',
      runtimeStateRow: '实际出口开关',
      runtimeOn: '已开启',
      runtimeOff: '已关闭',
      runtimePending: '尚未确认',
      runtimeError: '同步失败，请查看错误代码',
      runtimeInactive: '当前实例未接管出口',
      internal: '内置压缩器',
      bili: 'billion-context',
      registration: 'egress 注册',
      registrationCode: '注册代码',
      counts: '近期事件',
      none: '无',
      notProbed: '未探测',
      yes: '是',
      no: '否',
      rangeError: '超出允许范围',
      integerError: '需要整数',
    }

    const en = {
      title: 'TurnFold settings',
      enabled: 'Enable folding',
      enabledHint: 'Save to synchronize the actual exit. Turning off stops folding subsequent requests.',
      providerSection: 'Providers',
      providersHint: 'Tick the providers to fold; ticking none means every provider.',
      searchProviders: 'Search providers',
      searchProvidersPlaceholder: 'Filter by name or id',
      selectedOnly: 'Selected only',
      selected: 'selected',
      noProvidersFound: 'No matching provider.',
      directoryEmpty: 'The host returned no provider directory. Add an id manually below.',
      manual: 'Add a provider id manually',
      manualPlaceholder: 'e.g. my-provider',
      providerIdHint: 'Use the provider id configured in DSH, not an API key, URL or model name.',
      add: 'Add',
      remove: 'Remove',
      invalidId: 'An id cannot contain whitespace or a URL scheme.',
      duplicateId: 'That id is already selected.',
      pendingId: 'The typed id is not added yet.',
      allProviders: 'all providers',
      unknown: 'unknown',
      foldAtUnits: 'Trigger threshold (turns)',
      foldAtUnitsHint: 'Fold once a conversation reaches this many turns.',
      keepRecentUnits: 'Keep recent (turns)',
      keepRecentUnitsHint: 'Always keep this many recent turns verbatim; fold older history only.',
      foldCompletedReplay: 'Archive old reasoning turns',
      foldCompletedReplayHint: 'Allowed upstream origins only: keep old visible text without replaying its encrypted reasoning. Recent turns and the local original session remain intact. When off, history may still exceed the turn cap. Saving synchronizes the exit; see runtime status for the result.',
      replayUpstreamOrigins: 'Allowed upstream origins for replay archival',
      replayUpstreamOriginsHint: 'One HTTP(S) origin per line, such as https://api.example.com, without paths, credentials, queries or fragments. An empty list never archives encrypted replay.',
      replayUpstreamOriginsError: 'Enter valid HTTP(S) origins without paths, credentials, queries or fragments.',
      placement: 'Fold placement',
      placementHint: 'Automatic follows the live compressor: egress with bili, otherwise stream.',
      auto: 'auto',
      overhead: 'Allowed growth',
      overheadHint: 'Refuse a fold that grows the payload beyond this fraction.',
      advanced: 'Advanced',
      retryOnLimitError: 'Retry on turn limit',
      retryOnLimitErrorHint: 'Stream placement only.',
      maxLimitRetries: 'Retry attempts',
      autoRegister: 'Register with bili',
      autoRegisterHint: 'Write this plugin into billion-context egressTransforms.',
      diagnostics: 'Keep diagnostics',
      diagnosticsHint: 'Record session/provider/model ids and counters, never keys or bodies.',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved',
      savedEgress: 'Saved; see runtime status below for the exit synchronization result.',
      saveFailed: 'Save failed',
      reload: 'Discard changes',
      unsaved: 'Unsaved changes',
      conflict: 'Changed elsewhere; reload before editing',
      unavailable: 'This configuration is unavailable in the host',
      readOnly: 'These settings are read-only',
      status: 'Runtime',
      statusLoading: 'Loading status…',
      statusUnavailable: 'Status unavailable: the host status route did not respond.',
      placementRow: 'Planned placement',
      runtimeStateRow: 'Actual exit switch',
      runtimeOn: 'On',
      runtimeOff: 'Off',
      runtimePending: 'Not yet confirmed',
      runtimeError: 'Synchronization failed; see the error code',
      runtimeInactive: 'This instance does not control the exit',
      internal: 'Internal compaction',
      bili: 'billion-context',
      registration: 'Egress registration',
      registrationCode: 'Registration code',
      counts: 'Recent events',
      none: 'none',
      notProbed: 'not probed',
      yes: 'yes',
      no: 'no',
      rangeError: 'Out of range',
      integerError: 'Must be a whole number',
    }

    const styles = {
      root: { display: 'grid', gap: '16px', minWidth: 0, maxWidth: '900px', color: 'var(--dsw-alias-label-primary)', fontSize: '13px', lineHeight: 1.6 },
      section: { display: 'grid', gap: '8px', minWidth: 0 },
      label: { fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      hint: { margin: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', lineHeight: 1.6 },
      box: { margin: 0, minWidth: 0, padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l3)', borderRadius: '8px', background: 'var(--dsw-alias-bg-layer-2)' },
      actions: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', minWidth: 0 },
      provider: { display: 'flex', gap: '8px', alignItems: 'flex-start', padding: '7px 8px', border: '1px solid var(--dsw-alias-border-l3)', borderRadius: '6px', minWidth: 0, cursor: 'pointer' },
      providerGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: '6px', maxHeight: '208px', overflowY: 'auto', padding: '2px', minWidth: 0, overscrollBehavior: 'contain' },
      chips: { display: 'flex', gap: '6px', flexWrap: 'wrap', maxHeight: '100px', overflowY: 'auto', padding: '2px', minWidth: 0 },
      chip: { display: 'inline-flex', gap: '6px', alignItems: 'center', padding: '2px 6px 2px 8px', border: '1px solid var(--dsw-alias-border-l3)', borderRadius: '6px', maxWidth: '100%', minWidth: 0, background: 'var(--dsw-alias-bg-layer-2)' },
      code: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', overflowWrap: 'anywhere' },
      grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: '12px', minWidth: 0 },
      check: { display: 'flex', gap: '8px', alignItems: 'flex-start', cursor: 'pointer', minWidth: 0 },
      checkbox: { margin: '4px 0 0', accentColor: 'var(--dsw-alias-state-business-primary)', flexShrink: 0 },
      field: { display: 'grid', gap: '4px', minWidth: 0 },
      error: { margin: 0, color: 'var(--dsw-alias-state-warn-primary)', fontSize: '12px', lineHeight: 1.6 },
      summary: { cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' },
      facts: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 190px), 1fr))', gap: '5px 16px', margin: 0, minWidth: 0, fontSize: '12px' },
    }
    const inputStyle = disabled => ({
      boxSizing: 'border-box', width: '100%', minWidth: 0, padding: '6px 8px', borderRadius: '5px',
      border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-primary)', font: 'inherit', opacity: disabled ? 0.55 : 1,
    })
    const buttonStyle = (disabled, primary = false) => ({
      padding: '5px 10px', borderRadius: '5px', font: 'inherit', lineHeight: 1.5, flexShrink: 0,
      border: `1px solid ${primary ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-border-l2)'}`,
      background: primary ? 'var(--dsw-alias-state-business-primary)' : 'transparent',
      color: primary ? 'var(--dsw-alias-bg-base)' : 'var(--dsw-alias-label-primary)',
      cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1,
    })

    const idsOf = list => {
      const seen = new Set()
      const out = []
      for (const id of list ?? []) {
        const value = String(id ?? '').trim()
        if (value === '' || seen.has(value)) continue
        seen.add(value)
        out.push(value)
      }
      return out
    }

    function parseOrigins(value) {
      const origins = []
      for (const text of String(value ?? '').split(/[\s,]+/u).filter(Boolean)) {
        try {
          const url = new URL(text)
          if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password
            || url.pathname !== '/' || url.search || url.hash) return { valid: false, origins: [] }
          if (!origins.includes(url.origin)) origins.push(url.origin)
        } catch { return { valid: false, origins: [] } }
      }
      return { valid: true, origins }
    }

    /** Subscribe to one ConfigForm snapshot. */
    function useForm(form) {
      const [snapshot, setSnapshot] = React.useState(() => (form?.getSnapshot ? form.getSnapshot() : { status: 'unavailable' }))
      React.useEffect(() => {
        if (!form?.subscribe) return undefined
        const off = form.subscribe(() => setSnapshot(form.getSnapshot()))
        setSnapshot(form.getSnapshot())
        return off
      }, [form])
      return snapshot
    }

    /** Read the status route once per revision. */
    function useStatus(revision) {
      const [state, setState] = React.useState({ phase: 'loading' })
      React.useEffect(() => {
        let cancelled = false
        setState({ phase: 'loading' })
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 15000)
        fetch(new URL(STATUS_ROUTE, document.baseURI), { signal: controller.signal, headers: { accept: 'application/json' } })
          .then(response => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
          .then(body => { if (!cancelled) setState({ phase: 'ready', body }) })
          .catch(() => { if (!cancelled) setState({ phase: 'error' }) })
          .finally(() => clearTimeout(timer))
        return () => { cancelled = true; controller.abort(); clearTimeout(timer) }
      }, [revision])
      return state
    }

    function Toggle(props) {
      const { label, hint, checked, disabled, onChange } = props
      return h('label', { style: { ...styles.check, padding: '4px 0' } },
        h('input', { type: 'checkbox', checked, disabled, onChange, style: styles.checkbox }),
        h('span', { style: { minWidth: 0 } },
          h('span', { style: styles.label }, label),
          hint ? h('span', { style: { ...styles.hint, display: 'block' } }, hint) : null))
    }

    function NumberField(props) {
      const { label, hint, min, max, step, value, disabled, error, onChange } = props
      return h('label', { style: styles.field },
        h('span', { style: styles.label }, label),
        h('input', {
          type: 'number', min, max, step, value, disabled, onChange,
          'aria-invalid': Boolean(error), style: inputStyle(disabled),
        }),
        error ? h('span', { style: styles.error, role: 'alert' }, error)
          : hint ? h('span', { style: styles.hint }, hint) : null)
    }

    const fact = (key, name, value) => h('div', { key, style: { minWidth: 0 } },
      h('div', { style: styles.hint }, name),
      h('div', { style: styles.code }, String(value)))

    function BundleConfig(props) {
      const t = key => zh[key] ?? en[key] ?? key
      const form = props?.sharedForm
      const snapshot = useForm(form)
      const [draft, setDraft] = React.useState(null)
      const [baseRevision, setBaseRevision] = React.useState(undefined)
      const [dirty, setDirty] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [result, setResult] = React.useState('')
      const [conflict, setConflict] = React.useState(false)
      const [manual, setManual] = React.useState('')
      const [manualError, setManualError] = React.useState('')
      const [query, setQuery] = React.useState('')
      const [selectedOnly, setSelectedOnly] = React.useState(false)
      const [statusRevision, setStatusRevision] = React.useState(0)
      const status = useStatus(statusRevision)

      const value = snapshot?.value
      const ready = snapshot?.status === 'ready' && value && typeof value === 'object' && Array.isArray(value.providers)
      const runtime = status.phase === 'ready' ? status.body : undefined

      // Adopt host state until the user starts editing; a later host revision
      // while dirty is a conflict the page must not silently overwrite.
      React.useEffect(() => {
        if (!ready || saving) return
        if (!dirty) {
          setDraft({
            enabled: value.enabled === true,
            providers: idsOf(value.providers),
            foldAtUnits: Number(value.foldAtUnits ?? 60),
            keepRecentUnits: Number(value.keepRecentUnits ?? 12),
            foldCompletedReplay: value.foldCompletedReplay === true,
            replayUpstreamOrigins: idsOf(value.replayUpstreamOrigins).join(String.fromCharCode(10)),
            placement: String(value.placement ?? ''),
            overhead: Number(value.overhead ?? 0.02),
            retryOnLimitError: value.retryOnLimitError === true,
            maxLimitRetries: Number(value.maxLimitRetries ?? 2),
            autoRegister: value.autoRegister === true,
            diagnostics: value.diagnostics === true,
          })
          setBaseRevision(snapshot.revision)
          setConflict(false)
        } else if (snapshot.revision !== baseRevision) {
          setConflict(true)
        }
      }, [snapshot?.revision, ready, dirty, saving])

      // `draft` is filled by the effect above, which only runs after the first
      // commit. On the very first ready render `draft` is still null, so it has
      // to hold this guard too — otherwise every field below reads null.
      if (!ready || draft === null) {
        const loading = snapshot?.status === 'loading' || (ready && draft === null)
        return h('div', { style: { ...styles.hint, paddingTop: '8px' } },
          loading ? t('statusLoading') : t('unavailable'))
      }

      const writable = snapshot.writable !== false
      const busy = !writable || saving
      const disabled = busy || draft.enabled !== true

      const set = (key, next) => {
        if (busy) return
        setDraft(current => ({ ...current, [key]: next }))
        setDirty(true)
        setResult('')
      }
      const selectProvider = (id, on) => {
        set('providers', on ? idsOf([...draft.providers, id]) : draft.providers.filter(item => item !== id))
      }
      const addProvider = () => {
        if (disabled) return
        const id = manual.trim()
        if (id === '' || /\s|:\/\//.test(id)) { setManualError('invalidId'); return }
        if (draft.providers.includes(id)) { setManualError('duplicateId'); return }
        set('providers', [...draft.providers, id])
        setManual('')
        setManualError('')
      }
      const reloadDraft = () => {
        if (saving) return
        const latest = form.getSnapshot()
        setDraft({
          enabled: latest.value?.enabled === true,
          providers: idsOf(latest.value?.providers),
          foldAtUnits: Number(latest.value?.foldAtUnits ?? 60),
          keepRecentUnits: Number(latest.value?.keepRecentUnits ?? 12),
          foldCompletedReplay: latest.value?.foldCompletedReplay === true,
          replayUpstreamOrigins: idsOf(latest.value?.replayUpstreamOrigins).join(String.fromCharCode(10)),
          placement: String(latest.value?.placement ?? ''),
          overhead: Number(latest.value?.overhead ?? 0.02),
          retryOnLimitError: latest.value?.retryOnLimitError === true,
          maxLimitRetries: Number(latest.value?.maxLimitRetries ?? 2),
          autoRegister: latest.value?.autoRegister === true,
          diagnostics: latest.value?.diagnostics === true,
        })
        setBaseRevision(latest.revision)
        setDirty(false)
        setConflict(false)
        setResult('')
        setManual('')
        setManualError('')
      }

      const problems = {}
      for (const [key, [min, max]] of Object.entries(LIMITS)) {
        const raw = draft[key]
        const number = typeof raw === 'number' ? raw : Number(raw)
        if (raw === '' || !Number.isFinite(number)) problems[key] = 'rangeError'
        else if (number < min || number > max) problems[key] = 'rangeError'
        else if (key !== 'overhead' && !Number.isInteger(number)) problems[key] = 'integerError'
      }
      const parsedOrigins = parseOrigins(draft.replayUpstreamOrigins)
      const blocked = Object.keys(problems).length > 0 || manual.trim() !== '' || !parsedOrigins.valid

      const save = async event => {
        event.preventDefault()
        if (busy || !dirty || conflict || blocked) return
        const latest = form.getSnapshot()
        if (latest.revision !== baseRevision) { setConflict(true); return }
        setSaving(true)
        setResult('')
        try {
          const payload = {
            ...draft,
            providers: idsOf(draft.providers),
            replayUpstreamOrigins: parsedOrigins.origins,
            foldAtUnits: Number(draft.foldAtUnits),
            keepRecentUnits: Number(draft.keepRecentUnits),
            overhead: Number(draft.overhead),
            maxLimitRetries: Number(draft.maxLimitRetries),
          }
          const ops = FIELDS.map(key => ({ op: 'set', path: [key], value: payload[key] }))
          const ok = await form.mutate(ops, baseRevision)
          if (ok === true) {
            setDirty(false)
            setBaseRevision(form.getSnapshot().revision)
            setResult('saved')
            setStatusRevision(n => n + 1)
          } else {
            setResult('saveFailed')
            if (form.getSnapshot().revision !== baseRevision) setConflict(true)
          }
        } catch {
          setResult('saveFailed')
        } finally {
          setSaving(false)
        }
      }

      const directory = Array.isArray(runtime?.providers) ? runtime.providers : []
      const names = new Map(directory.map(entry => [entry.id, entry.name]))
      const needle = query.trim().toLowerCase()
      const visible = directory.filter(entry =>
        (!selectedOnly || draft.providers.includes(entry.id)) &&
        (needle === '' || `${entry.id} ${entry.name}`.toLowerCase().includes(needle)))

      const numbers = (key, hint) => h(NumberField, {
        key, label: t(key), hint: t(hint), min: LIMITS[key][0], max: LIMITS[key][1],
        step: key === 'overhead' ? 0.01 : 1, value: draft[key],
        disabled, error: problems[key] ? t(problems[key]) : '',
        onChange: event => set(key, event.target.value === '' ? '' : Number(event.target.value)),
      })

      const statusBody = runtime
      const registration = statusBody?.registration
      const control = statusBody?.runtimeControl
      const actualSwitch = control?.phase === 'synced' ? t(control.egressEnabled ? 'runtimeOn' : 'runtimeOff')
        : t(control?.phase === 'error' ? 'runtimeError' : control?.phase === 'inactive' ? 'runtimeInactive' : 'runtimePending')
      const yesNo = v => (v === true ? t('yes') : v === false ? t('no') : '—')
      const counts = statusBody?.counts ?? {}
      const counted = Object.entries(counts).filter(([, n]) => n > 0)

      return h('div', { style: styles.root },
        h('form', { onSubmit: save, style: styles.section, 'aria-busy': saving },
          h('div', { style: styles.label }, t('title')),
          writable ? null : h('p', { style: styles.hint, role: 'status' }, t('readOnly')),

          h('div', { style: styles.box },
            h(Toggle, {
              label: t('enabled'), hint: t('enabledHint'), checked: draft.enabled === true, disabled: busy,
              onChange: event => set('enabled', event.target.checked),
            })),

          h('section', { style: { ...styles.section, opacity: disabled ? 0.6 : 1 }, 'aria-label': t('providerSection') },
            h('div', { style: styles.label }, `${t('providerSection')} · ${t('selected')} ${draft.providers.length}`),
            h('p', { style: styles.hint }, t('providersHint')),
            draft.providers.length === 0
              ? h('p', { style: styles.hint }, t('allProviders'))
              : h('div', { style: styles.chips, 'aria-label': t('selected') },
                ...draft.providers.map(id => h('span', { key: id, style: styles.chip, title: names.get(id) || t('unknown') },
                  h('span', { style: styles.code }, id),
                  h('button', {
                    type: 'button', disabled, onClick: () => selectProvider(id, false),
                    style: { ...buttonStyle(disabled), padding: '0 4px', border: 0, background: 'transparent' },
                    'aria-label': `${t('remove')} ${id}`,
                  }, '×')))),
            h('div', { style: styles.actions },
              h('input', {
                type: 'search', 'aria-label': t('searchProviders'), placeholder: t('searchProvidersPlaceholder'),
                value: query, disabled, style: { ...inputStyle(disabled), flex: '1 1 200px', width: 'auto' },
                onChange: event => setQuery(event.target.value),
              }),
              h('label', { style: { ...styles.check, alignItems: 'center', fontSize: '12px' } },
                h('input', {
                  type: 'checkbox', checked: selectedOnly, disabled, style: styles.checkbox,
                  onChange: event => setSelectedOnly(event.target.checked),
                }), t('selectedOnly'))),
            visible.length > 0
              ? h('div', { style: styles.providerGrid }, ...visible.map(entry => h('label', {
                key: entry.id, style: { ...styles.provider, opacity: disabled ? 0.6 : 1, cursor: disabled ? 'default' : 'pointer' },
                title: entry.id,
              },
              h('input', {
                type: 'checkbox', checked: draft.providers.includes(entry.id), disabled, style: styles.checkbox,
                onChange: event => selectProvider(entry.id, event.target.checked),
              }),
              h('span', { style: { minWidth: 0 } },
                h('span', { style: { ...styles.label, overflowWrap: 'anywhere' } }, entry.name || entry.id),
                entry.name && entry.name !== entry.id
                  ? h('span', { style: { ...styles.hint, ...styles.code, display: 'block' } }, entry.id)
                  : null))))
              : h('p', { style: styles.hint }, directory.length > 0 ? t('noProvidersFound')
                : t(status.phase === 'ready' ? 'directoryEmpty' : 'statusLoading')),
            h('details', null,
              h('summary', { style: styles.summary }, t('manual')),
              h('div', { style: { ...styles.field, marginTop: '6px' } },
                h('div', { style: { display: 'flex', gap: '8px' } },
                  h('input', {
                    type: 'text', value: manual, disabled: busy, autoComplete: 'off', spellCheck: false,
                    placeholder: t('manualPlaceholder'), style: inputStyle(busy),
                    'aria-invalid': Boolean(manualError),
                    onChange: event => { setManual(event.target.value); setManualError(''); setResult('') },
                    onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); addProvider() } },
                  }),
                  h('button', {
                    type: 'button', disabled: disabled || manual.trim() === '',
                    style: buttonStyle(disabled || manual.trim() === ''), onClick: addProvider,
                  }, t('add'))),
                h('p', { style: styles.hint }, t('providerIdHint')),
                manualError ? h('p', { style: styles.error, role: 'alert' }, t(manualError)) : null))),

          h('div', { style: { ...styles.grid, opacity: disabled ? 0.6 : 1 } },
            numbers('foldAtUnits', 'foldAtUnitsHint'),
            numbers('keepRecentUnits', 'keepRecentUnitsHint')),

          h(Toggle, {
            label: t('foldCompletedReplay'), hint: t('foldCompletedReplayHint'),
            checked: draft.foldCompletedReplay === true, disabled,
            onChange: event => set('foldCompletedReplay', event.target.checked),
          }),
          h('label', { style: { ...styles.field, opacity: disabled ? 0.6 : 1 } },
            h('span', { style: styles.label }, t('replayUpstreamOrigins')),
            h('textarea', {
              value: draft.replayUpstreamOrigins, rows: 3, disabled,
              'aria-label': t('replayUpstreamOrigins'), 'aria-invalid': !parsedOrigins.valid,
              style: inputStyle(disabled),
              onChange: event => set('replayUpstreamOrigins', event.target.value),
            }),
            h('span', { style: parsedOrigins.valid ? styles.hint : styles.error },
              t(parsedOrigins.valid ? 'replayUpstreamOriginsHint' : 'replayUpstreamOriginsError'))),

          h('label', { style: { ...styles.field, opacity: disabled ? 0.6 : 1 } },
            h('span', { style: styles.label }, t('placement')),
            h('select', {
              value: draft.placement, disabled, style: inputStyle(disabled),
              onChange: event => set('placement', event.target.value),
            },
            h('option', { value: '' }, t('auto')),
            h('option', { value: 'stream' }, 'stream'),
            h('option', { value: 'egress' }, 'egress'),
            h('option', { value: 'off' }, 'off')),
            h('span', { style: styles.hint }, t('placementHint'))),

          h('details', { style: styles.box },
            h('summary', { style: styles.summary }, t('advanced')),
            h('div', { style: { ...styles.section, marginTop: '8px' } },
              h(Toggle, {
                label: t('retryOnLimitError'), hint: t('retryOnLimitErrorHint'),
                checked: draft.retryOnLimitError === true, disabled,
                onChange: event => set('retryOnLimitError', event.target.checked),
              }),
              h('div', { style: { ...styles.grid, opacity: disabled ? 0.6 : 1 } },
                numbers('maxLimitRetries', null),
                numbers('overhead', 'overheadHint')),
              h(Toggle, {
                label: t('autoRegister'), hint: t('autoRegisterHint'),
                checked: draft.autoRegister === true, disabled,
                onChange: event => set('autoRegister', event.target.checked),
              }),
              h(Toggle, {
                label: t('diagnostics'), hint: t('diagnosticsHint'),
                checked: draft.diagnostics === true, disabled,
                onChange: event => set('diagnostics', event.target.checked),
              }))),

          conflict ? h('p', { style: styles.error, role: 'alert' }, t('conflict')) : null,
          result === 'saveFailed' ? h('p', { style: styles.error, role: 'status' }, t('saveFailed')) : null,
          h('div', { style: styles.actions },
            h('button', {
              type: 'submit', disabled: busy || !dirty || conflict || blocked,
              style: buttonStyle(busy || !dirty || conflict || blocked, true),
            }, t(saving ? 'saving' : 'save')),
            h('button', {
              type: 'button', disabled: saving || (!dirty && !conflict), style: buttonStyle(saving || (!dirty && !conflict)),
              onClick: reloadDraft,
            }, t('reload')),
            result === 'saved' ? h('span', { style: styles.hint, role: 'status' }, t(runtime?.placement === 'egress' ? 'savedEgress' : 'saved')) : null,
            dirty && !conflict && result !== 'saved' ? h('span', { style: styles.hint }, t('unsaved')) : null)),

        h('section', { style: styles.section, 'aria-label': t('status') },
          h('div', { style: styles.label }, t('status')),
          status.phase === 'loading' ? h('p', { style: styles.hint }, t('statusLoading')) : null,
          status.phase === 'error' ? h('p', { style: styles.hint }, t('statusUnavailable')) : null,
          statusBody === undefined ? null : h('div', { style: styles.box },
            h('div', { style: styles.facts },
              fact('placement', t('placementRow'), `${statusBody.placement ?? '—'}（${statusBody.reason ?? '—'}）`),
              fact('internal', t('internal'), yesNo(statusBody.compressors?.internal)),
              fact('bili', t('bili'), yesNo(statusBody.compressors?.bili)),
              fact('runtime', t('runtimeStateRow'), actualSwitch),
              fact('registration', t('registration'), registration === null || registration === undefined
                ? t('notProbed')
                : `${yesNo(registration.registered)}（${registration.reason ?? '—'}）`),
              fact('counts', t('counts'), counted.length === 0 ? t('none') : counted.map(([k, n]) => `${k}=${n}`).join('  '))),
            registration?.code || control?.code ? h('p', { style: { ...styles.hint, marginTop: '6px' } }, `${t('registrationCode')}: ${control?.code ?? registration.code}`) : null)),
      )
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.locale.register(NS, { zh, en })
        // The bundle's own page. `plugins.row.config` keys a single row inside
        // the bundle and is a different surface.
        const sharedForm = ctx.configForms.get(ENTRY_ID)
        ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PACKAGE_NAME,
          locale: NS,
          inject: () => ({ sharedForm }),
        }, BundleConfig)), 'turn-fold: bundle configuration')
      },
    }
  },
})
