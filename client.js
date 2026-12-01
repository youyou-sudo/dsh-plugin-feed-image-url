/**
 * Browser half of the FeedBox image URL plugin.
 *
 * Registers a configuration page on the DSH Plugins page, keyed by this
 * bundle's package name. The page edits the volatile row config through the
 * shared `configForms` service, so writes land in the profile's patch layer
 * without the user opening `cordis.patch.yml`.
 *
 * @module dsh-plugin-feed-image-url/client
 */
window.__ModuleLoader__.load({
  id: '@lityouyou/dsh-plugin-feed-image-url',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useSyncExternalStore, useState } = React

    const PACKAGE = '@lityouyou/dsh-plugin-feed-image-url'
    const ENTRY_ID = 'feed-image-url'
    const NS = 'feed-image-url'
    const TTL_HOURS = [3, 12, 24, 68]

    const EN = {
      title: 'FeedBox image URLs',
      summary: 'Upload inline chat images to FeedBox once, then send the model a public URL instead of base64.',
      loading: 'Loading configuration…',
      unavailable: 'This plugin is not loaded, so it cannot be configured right now.',
      readOnly: 'This deployment stores settings read-only.',
      general: 'General',
      generalHint: 'The master switch and the agent tool live here.',
      enabled: 'Enable plugin',
      enabledHint: 'Turn rewriting and the tool off without disabling the plugin row itself.',
      rewrite: 'Model requests',
      rewriteHint: 'Controls the fetch wrapper that replaces inline images in outgoing requests.',
      rewriteEnabled: 'Replace inline images with URLs',
      rewriteEnabledHint: 'When off, model requests keep their inline images while the tool can still upload on demand.',
      maxImageBytes: 'Maximum image size (bytes)',
      maxImageBytesHint: 'Larger images stay inline. The upload API accepts at most 20 MB (20971520).',
      maxImagesPerBody: 'Maximum images per request',
      maxImagesPerBodyHint: 'Additional inline images beyond this count are left untouched.',
      rewriteTimeoutMs: 'Rewrite timeout (ms)',
      rewriteTimeoutMsHint: 'A rewrite that takes longer is abandoned and the request is forwarded unchanged.',
      anthropicSource: 'Rewrite Anthropic base64 image blocks',
      anthropicSourceHint: 'Also convert Anthropic `source.type = base64` image blocks to URL blocks.',
      upload: 'Upload',
      uploadHint: 'The /feed/upload endpoint, link lifetime, and transport.',
      endpoint: 'Upload endpoint',
      endpointHint: 'The public /feed/upload API URL.',
      ttlHours: 'Link lifetime',
      ttlHoursHint: 'How long an uploaded link stays valid.',
      ttlOption: '{hours} hours',
      direct: 'Try a direct connection first',
      directHint: 'When off, only the proxy transport is attempted.',
      proxy: 'HTTP(S) proxy',
      proxyHint: 'Leave blank when the direct route works, for example http://127.0.0.1:7890.',
      uploadTimeoutMs: 'Upload timeout (ms)',
      uploadTimeoutMsHint: 'One upload attempt is abandoned after this long.',
      cache: 'Cache',
      cacheHint: 'The durable SHA-256 to URL cache shared by every session of this DSH home.',
      failureTtlMs: 'Remember failed uploads for (ms)',
      failureTtlMsHint: 'A remembered failure skips the next upload attempt until this window passes.',
      maxEntries: 'Maximum cached URLs',
      maxEntriesHint: 'Oldest entries are evicted when the cache grows past this count.',
      tool: 'Agent tool',
      toolHint: 'The model-facing feed_image_url tool.',
      toolEnabled: 'Expose the feed_image_url tool',
      toolEnabledHint: 'When off, the agent cannot call the tool; automatic rewriting is unaffected.',
      overridden: 'Overridden',
      reset: 'Reset to default',
      save: 'Save',
      saving: 'Saving…',
      discard: 'Discard',
      saved: 'Saved.',
      noChanges: 'No changes to save.',
      saveRejected: 'The deployment did not accept these values; they were left for you to correct.',
      invalidNumber: 'Enter a positive whole number, or leave blank to use the default.',
      invalidUrl: 'Enter an http(s) URL.',
      invalidTtl: 'Choose 3, 12, 24 or 68 hours.',
    }

    const ZH = {
      title: 'FeedBox 图片外链',
      summary: '把聊天里的内联图片上传到 FeedBox，之后发给模型的是公开 URL，而不是 base64。',
      loading: '正在读取配置…',
      unavailable: '该插件当前未加载，暂时无法配置。',
      readOnly: '本部署的设置为只读。',
      general: '常规',
      generalHint: '总开关与 agent 工具。',
      enabled: '启用插件',
      enabledHint: '关闭改写和工具，但保留插件行本身。',
      rewrite: '模型请求改写',
      rewriteHint: '控制出站请求里内联图片的替换行为。',
      rewriteEnabled: '把内联图片替换为 URL',
      rewriteEnabledHint: '关闭后模型请求保留内联图片，工具仍可按需上传。',
      maxImageBytes: '图片大小上限（字节）',
      maxImageBytesHint: '超过上限的图片保持内联；上传接口最多接受 20 MB（20971520）。',
      maxImagesPerBody: '每个请求最多改写图片数',
      maxImagesPerBodyHint: '超出数量的内联图片保持原样。',
      rewriteTimeoutMs: '改写超时（毫秒）',
      rewriteTimeoutMsHint: '超时的改写会放弃，并原样转发请求。',
      anthropicSource: '改写 Anthropic base64 图片块',
      anthropicSourceHint: '同时把 Anthropic 的 `source.type = base64` 图片块转换成 URL 块。',
      upload: '上传',
      uploadHint: '/feed/upload 接口、链接有效期与传输方式。',
      endpoint: '上传接口地址',
      endpointHint: '公开的 /feed/upload API 地址。',
      ttlHours: '链接有效期',
      ttlHoursHint: '上传后的链接能保持多久有效。',
      ttlOption: '{hours} 小时',
      direct: '优先直连',
      directHint: '关闭后只尝试代理传输。',
      proxy: 'HTTP(S) 代理',
      proxyHint: '直连可用时留空，例如 http://127.0.0.1:7890。',
      uploadTimeoutMs: '上传超时（毫秒）',
      uploadTimeoutMsHint: '单次上传尝试超过该时间即放弃。',
      cache: '缓存',
      cacheHint: '由本 DSH home 的所有会话共享的 SHA-256 → URL 持久缓存。',
      failureTtlMs: '记住上传失败的时长（毫秒）',
      failureTtlMsHint: '在此时长内跳过同一张图片的上传尝试。',
      maxEntries: '缓存 URL 上限',
      maxEntriesHint: '超过上限时淘汰最旧的条目。',
      tool: 'Agent 工具',
      toolHint: '面向模型的 feed_image_url 工具。',
      toolEnabled: '提供 feed_image_url 工具',
      toolEnabledHint: '关闭后 agent 无法调用该工具；自动改写不受影响。',
      overridden: '已覆盖',
      reset: '恢复默认',
      save: '保存',
      saving: '保存中…',
      discard: '放弃修改',
      saved: '已保存。',
      noChanges: '没有需要保存的修改。',
      saveRejected: '本部署没有接受这些值，已保留供你修改。',
      invalidNumber: '请填正整数；留空表示使用默认值。',
      invalidUrl: '请填写 http(s) 地址。',
      invalidTtl: '请选择 3、12、24 或 68 小时。',
    }

    const FIELDS = [
      { key: 'enabled', group: 'general', kind: 'switch', path: ['enabled'] },
      { key: 'rewriteEnabled', group: 'rewrite', kind: 'switch', path: ['rewrite', 'enabled'] },
      { key: 'maxImageBytes', group: 'rewrite', kind: 'number', path: ['rewrite', 'maxImageBytes'] },
      { key: 'maxImagesPerBody', group: 'rewrite', kind: 'number', path: ['rewrite', 'maxImagesPerBody'] },
      { key: 'rewriteTimeoutMs', group: 'rewrite', kind: 'number', path: ['rewrite', 'timeoutMs'] },
      { key: 'anthropicSource', group: 'rewrite', kind: 'switch', path: ['rewrite', 'anthropicSource'] },
      { key: 'endpoint', group: 'upload', kind: 'text', path: ['upload', 'endpoint'], url: true },
      { key: 'ttlHours', group: 'upload', kind: 'select', path: ['upload', 'ttlHours'], options: TTL_HOURS },
      { key: 'direct', group: 'upload', kind: 'switch', path: ['upload', 'direct'] },
      { key: 'proxy', group: 'upload', kind: 'text', path: ['upload', 'proxy'], url: true },
      { key: 'uploadTimeoutMs', group: 'upload', kind: 'number', path: ['upload', 'timeoutMs'] },
      { key: 'failureTtlMs', group: 'cache', kind: 'number', path: ['cache', 'failureTtlMs'] },
      { key: 'maxEntries', group: 'cache', kind: 'number', path: ['cache', 'maxEntries'] },
      { key: 'toolEnabled', group: 'tool', kind: 'switch', path: ['tool', 'enabled'] },
    ]

    const GROUPS = [
      { key: 'general', fields: ['enabled'] },
      { key: 'rewrite', fields: ['rewriteEnabled', 'maxImageBytes', 'maxImagesPerBody', 'rewriteTimeoutMs', 'anthropicSource'] },
      { key: 'upload', fields: ['endpoint', 'ttlHours', 'direct', 'proxy', 'uploadTimeoutMs'] },
      { key: 'cache', fields: ['failureTtlMs', 'maxEntries'] },
      { key: 'tool', fields: ['toolEnabled'] },
    ]

    const CSS = [
      '.fiu-root{display:flex;flex-direction:column;gap:16px;padding:4px 0 8px;min-width:0;}',
      '.fiu-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;}',
      '.fiu-title{margin:0;font-size:13px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary);}',
      '.fiu-hint{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary);}',
      '.fiu-group{display:flex;flex-direction:column;gap:12px;padding:14px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);min-width:0;}',
      '.fiu-group-title{margin:0;font-size:12px;font-weight:600;line-height:18px;color:var(--dsw-alias-label-secondary);}',
      '.fiu-field{display:flex;flex-direction:column;gap:6px;min-width:0;}',
      '.fiu-field-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;}',
      '.fiu-label{font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary);}',
      '.fiu-badge{font-size:10px;line-height:16px;padding:1px 6px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);}',
      '.fiu-input{box-sizing:border-box;width:100%;max-width:420px;padding:7px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3,transparent);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:18px;}',
      '.fiu-input:disabled{opacity:.55;cursor:not-allowed;}',
      '.fiu-switch-row{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;}',
      '.fiu-switch{appearance:none;position:relative;flex:none;width:36px;height:20px;padding:0;border:none;border-radius:999px;cursor:pointer;transition:background .12s;}',
      '.fiu-switch:disabled{opacity:.5;cursor:not-allowed;}',
      '.fiu-knob{position:absolute;top:2px;width:16px;height:16px;border-radius:999px;background:#fff;transition:left .12s;}',
      '.fiu-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
      '.fiu-btn{appearance:none;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-secondary);padding:5px 12px;font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap;}',
      '.fiu-btn:disabled{opacity:.45;cursor:not-allowed;}',
      '.fiu-btn-primary{border-color:transparent;background:var(--dsw-alias-brand-primary);color:#fff;}',
      '.fiu-btn-small{padding:2px 8px;font-size:11px;}',
      '.fiu-note{margin:0;font-size:12px;line-height:1.5;}',
      '.fiu-note-error{color:var(--dsw-alias-state-error-primary);}',
      '.fiu-note-ok{color:var(--dsw-alias-state-success-primary);}',
      '.fiu-input:focus-visible,.fiu-switch:focus-visible,.fiu-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:1px;}',
      '@media(max-width:520px){.fiu-input{max-width:none;}.fiu-head{flex-direction:column;}}',
    ].join('')

    function valueAt(value, path) {
      let current = value
      for (const key of path) {
        if (current === null || current === undefined) return undefined
        current = current[key]
      }
      return current
    }

    function hasAt(value, path) {
      if (path.length === 0) return value !== undefined
      const parent = valueAt(value, path.slice(0, -1))
      if (parent === null || typeof parent !== 'object') return false
      return Object.prototype.hasOwnProperty.call(parent, path[path.length - 1])
    }

    function textOf(value) {
      return value === undefined || value === null ? '' : String(value)
    }

    function initialValues(snapshot) {
      const values = {}
      for (const field of FIELDS) {
        values[field.key] = field.kind === 'switch'
          ? valueAt(snapshot.value, field.path) === true
          : textOf(valueAt(snapshot.value, field.path))
      }
      return values
    }

    function isDirty(values, snapshot) {
      for (const field of FIELDS) {
        const baseline = field.kind === 'switch'
          ? valueAt(snapshot.value, field.path) === true
          : textOf(valueAt(snapshot.value, field.path))
        const next = field.kind === 'switch' ? values[field.key] === true : textOf(values[field.key])
        if (String(baseline) !== String(next)) return true
      }
      return false
    }

    function parseField(field, text) {
      if (field.kind === 'number') {
        if (!/^[0-9]+$/.test(text)) return { error: 'invalidNumber' }
        const value = Number(text)
        if (!Number.isSafeInteger(value) || value <= 0) return { error: 'invalidNumber' }
        return { value }
      }
      if (field.kind === 'select') {
        const value = Number(text)
        return field.options.includes(value) ? { value } : { error: 'invalidTtl' }
      }
      if (field.url === true && text.length > 0) {
        try {
          const url = new URL(text)
          if (url.protocol !== 'https:' && url.protocol !== 'http:') return { error: 'invalidUrl' }
        } catch {
          return { error: 'invalidUrl' }
        }
      }
      return { value: text }
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        const form = ctx.configForms.get(ENTRY_ID)
        // Stable identities: useSyncExternalStore compares snapshots and re-subscribes by identity.
        const subscribe = (listener) => form.subscribe(listener)
        const getSnapshot = () => form.getSnapshot()

        const styles = {
          root: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '4px 0 8px', minWidth: 0 },
          head: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap' },
          hint: { margin: 0, fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary)' },
          group: { display: 'flex', flexDirection: 'column', gap: '12px', padding: '14px', border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-lg)', minWidth: 0 },
          groupTitle: { margin: 0, fontSize: 12, fontWeight: 600, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' },
          field: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 },
          fieldHead: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 },
          label: { fontSize: 13, fontWeight: 500, lineHeight: '20px', color: 'var(--dsw-alias-label-primary)' },
          badge: { fontSize: 10, lineHeight: '16px', padding: '1px 6px', borderRadius: '4px', background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-label-tertiary)' },
          input: { boxSizing: 'border-box', width: '100%', maxWidth: '420px', padding: '7px 10px', border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)', background: 'var(--dsw-alias-bg-layer-3, transparent)', color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 13, lineHeight: '18px' },
          switchRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' },
          switch: { appearance: 'none', position: 'relative', flex: 'none', width: '36px', height: '20px', padding: 0, border: 'none', borderRadius: '999px', cursor: 'pointer', transition: 'background .12s' },
          knob: { position: 'absolute', top: '2px', width: '16px', height: '16px', borderRadius: '999px', background: '#fff', transition: 'left .12s' },
          actions: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
          button: { appearance: 'none', border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)', background: 'transparent', color: 'var(--dsw-alias-label-secondary)', padding: '5px 12px', font: 'inherit', fontSize: 12, lineHeight: '18px', cursor: 'pointer', whiteSpace: 'nowrap' },
          buttonPrimary: { appearance: 'none', border: '0.5px solid transparent', borderRadius: 'var(--dsw-radius-md)', background: 'var(--dsw-alias-brand-primary)', color: '#fff', padding: '5px 12px', font: 'inherit', fontSize: 12, lineHeight: '18px', cursor: 'pointer', whiteSpace: 'nowrap' },
          buttonSmall: { appearance: 'none', border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)', background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', padding: '2px 8px', font: 'inherit', fontSize: 11, lineHeight: '16px', cursor: 'pointer', whiteSpace: 'nowrap' },
          noteError: { margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-state-error-primary)' },
          noteOk: { margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-state-success-primary)' },
        }

        function SettingsPage(props) {
          const translate = typeof props?.t === 'function' ? props.t : t
          const snapshot = useSyncExternalStore(subscribe, getSnapshot)
          const [draft, setDraft] = useState(null)
          const [busy, setBusy] = useState(false)
          const [note, setNote] = useState(null)

          if (props?.view === 'summary') {
            return h('p', { className: 'fiu-hint' }, translate('summary'))
          }

          const values = draft ?? initialValues(snapshot)
          const dirty = draft !== null && isDirty(values, snapshot)
          const readOnly = snapshot.writable === false
          const ready = snapshot.status === 'ready'
          const editable = ready && !readOnly && !busy

          function updateField(field, next) {
            setDraft({ ...values, [field.key]: next })
            setNote(null)
          }

          async function save(event) {
            if (event !== undefined) event.preventDefault()
            if (!editable || !dirty) return
            setBusy(true)
            setNote(null)
            try {
              const baseline = initialValues(snapshot)
              const ops = []
              for (const field of FIELDS) {
                if (field.kind === 'switch') {
                  const next = values[field.key] === true
                  if (next !== (baseline[field.key] === true)) ops.push({ op: 'set', path: field.path, value: next })
                  continue
                }
                const text = textOf(values[field.key]).trim()
                if (text === '') {
                  if (hasAt(snapshot.user, field.path)) ops.push({ op: 'unset', path: field.path })
                  continue
                }
                const parsed = parseField(field, text)
                if (parsed.error !== undefined) {
                  setNote({ kind: 'error', text: translate(parsed.error) })
                  return
                }
                if (text === textOf(baseline[field.key]).trim()) continue
                ops.push({ op: 'set', path: field.path, value: parsed.value })
              }
              if (ops.length === 0) {
                setNote({ kind: 'ok', text: translate('noChanges') })
                return
              }
              const accepted = await form.mutate(ops, snapshot.revision)
              if (accepted) {
                setDraft(null)
                setNote({ kind: 'ok', text: translate('saved') })
              } else {
                setNote({ kind: 'error', text: translate('saveRejected') })
              }
            } catch (error) {
              setNote({ kind: 'error', text: String(error?.message ?? error) })
            } finally {
              setBusy(false)
            }
          }

          async function resetField(field) {
            if (!editable || dirty || !hasAt(snapshot.user, field.path)) return
            setBusy(true)
            setNote(null)
            try {
              const accepted = await form.mutate([{ op: 'unset', path: field.path }], snapshot.revision)
              if (accepted) {
                setDraft(null)
                setNote({ kind: 'ok', text: translate('saved') })
              } else {
                setNote({ kind: 'error', text: translate('saveRejected') })
              }
            } catch (error) {
              setNote({ kind: 'error', text: String(error?.message ?? error) })
            } finally {
              setBusy(false)
            }
          }

          function overrideControls(field) {
            if (!hasAt(snapshot.user, field.path)) return null
            return [
              h('span', { className: 'fiu-badge', key: 'badge' }, translate('overridden')),
              h('button', {
                key: 'reset',
                type: 'button',
                className: 'fiu-btn fiu-btn-small',
                disabled: !editable || dirty,
                onClick: () => { void resetField(field) },
              }, translate('reset')),
            ]
          }

          function switchControl(field, on) {
            return h('button', {
              type: 'button',
              role: 'switch',
              'aria-checked': on,
              'aria-label': translate(field.key),
              className: 'fiu-switch',
              disabled: !editable,
              style: { ...styles.switch, background: on ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)' },
              onClick: () => updateField(field, !on),
            }, h('span', {
              className: 'fiu-knob',
              style: { ...styles.knob, left: on ? '18px' : '2px' },
            }))
          }

          function fieldRow(field) {
            const label = translate(field.key)
            const hint = translate(`${field.key}Hint`)
            const id = `fiu-${field.key}`
            if (field.kind === 'switch') {
              return h('div', { key: field.key, style: styles.switchRow },
                h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 } },
                  h('span', { style: styles.label }, label),
                  h('p', { style: styles.hint }, hint)),
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                  overrideControls(field),
                  switchControl(field, values[field.key] === true)))
            }
            const control = field.kind === 'select'
              ? h('select', {
                id,
                className: 'fiu-input',
                style: styles.input,
                value: values[field.key],
                disabled: !editable,
                onChange: (event) => updateField(field, event.target.value),
              }, field.options.map((hours) => h('option', { key: hours, value: String(hours) }, translate('ttlOption', { hours }))))
              : h('input', {
                id,
                className: 'fiu-input',
                style: styles.input,
                type: 'text',
                inputMode: field.kind === 'number' ? 'numeric' : undefined,
                spellCheck: false,
                autoComplete: 'off',
                value: values[field.key],
                disabled: !editable,
                onChange: (event) => updateField(field, event.target.value),
              })
            return h('div', { key: field.key, style: styles.field },
              h('div', { style: styles.fieldHead },
                h('label', { htmlFor: id, style: styles.label }, label),
                overrideControls(field)),
              control,
              h('p', { style: styles.hint }, hint))
          }

          const byKey = new Map(FIELDS.map((field) => [field.key, field]))

          return h('form', {
            className: 'fiu-root',
            style: styles.root,
            'data-feed-image-url-settings': '',
            onSubmit: (event) => { void save(event) },
          },
            h('style', null, CSS),
            h('div', { style: styles.head },
              readOnly ? h('span', { style: styles.noteError }, translate('readOnly')) : h('span'),
              h('div', { style: styles.actions },
                h('button', {
                  type: 'button',
                  className: 'fiu-btn',
                  style: styles.button,
                  disabled: !editable || !dirty,
                  onClick: () => { setDraft(null); setNote(null) },
                }, translate('discard')),
                h('button', {
                  type: 'submit',
                  className: 'fiu-btn fiu-btn-primary',
                  style: styles.buttonPrimary,
                  disabled: !editable || !dirty,
                }, busy ? translate('saving') : translate('save')))),
            snapshot.status === 'loading' ? h('p', { style: styles.hint }, translate('loading')) : null,
            snapshot.status === 'unavailable' ? h('p', { style: styles.noteError }, translate('unavailable')) : null,
            ready
              ? GROUPS.map((group) => h('section', { key: group.key, className: 'fiu-group', style: styles.group },
                h('h4', { style: styles.groupTitle }, translate(group.key)),
                h('p', { style: styles.hint }, translate(`${group.key}Hint`)),
                group.fields.map((key) => fieldRow(byKey.get(key)))))
              : null,
            note === null ? null : h('p', {
              style: note.kind === 'error' ? styles.noteError : styles.noteOk,
              role: note.kind === 'error' ? 'alert' : undefined,
            }, note.text))
        }

        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'feed-image-url: settings locale')
        ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PACKAGE,
          locale: NS,
        }, SettingsPage)), 'feed-image-url: settings page')
      },
    }
  },
})
