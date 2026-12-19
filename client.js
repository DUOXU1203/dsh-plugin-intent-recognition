/* global window */
/**
 * Browser half of dsh-plugin-intent-recognition.
 *
 * Registers a configuration page on the Plugins page:
 * - `plugins.bundle.config` keyed by the package name (bundle detail page);
 * - `plugins.row.config` keyed by `<package>#<row id>` (the row's Configure page).
 *
 * Both render the same scene/parameter editor. Values and writes come from the
 * Host-owned `configForms` service (the plugin's volatile Config fields), so
 * saving writes through DSH's settings document and takes effect in place.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-intent-recognition',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React

    const PKG = 'dsh-plugin-intent-recognition'
    const ROW_ID = 'dsh-intent-recognition'
    const NS = PKG
    const PARAM_TYPES = ['string', 'number', 'boolean']
    const ID_PATTERN = /^[A-Za-z0-9_.-]+$/
    const TEMPLATE_PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}/g
    const TEMPLATE_QUOTED_PLACEHOLDER = /'\s*\{\{\s*([^{}]+?)\s*\}\}\s*'/g

    /** Generic demo scenes embedded for the "Import example preset" button. Keep in sync with presets/example-scenes.json. */
    const EXAMPLE_SCENES = [
      {
        id: 'bind_contract_credit',
        name: 'Bind contract to credit limit',
        purpose: 'Bind an existing contract to an existing credit limit record.',
        whenToUse: 'Use when the user asks to bind or link a contract to a credit limit record.',
        params: [
          { name: 'contractNo', type: 'string', required: true, description: 'Contract number, e.g. CON-001' },
          { name: 'creditNo', type: 'string', required: true, description: 'Credit limit number, e.g. CRE-001' },
        ],
        template: 'UPDATE credit_limit SET contract_no = {{contractNo}} WHERE credit_no = {{creditNo}}',
        solution: '1. Check that contract {{contractNo}} exists and is not closed.\n2. Bind it to credit limit {{creditNo}}.',
      },
      {
        id: 'create_credit_limit',
        name: 'Create credit limit',
        purpose: 'Create a new credit limit record for a customer.',
        whenToUse: 'Use when the user asks to create, add, or open a new credit limit.',
        params: [
          { name: 'customerName', type: 'string', required: true, description: 'Customer name' },
          { name: 'amount', type: 'number', required: true, description: 'Credit limit amount' },
          { name: 'currency', type: 'string', required: false, description: 'Currency code, e.g. CNY or USD' },
        ],
        template: 'INSERT INTO credit_limit (customer_name, amount) VALUES ({{customerName}}, {{amount}})',
        solution: '1. Check that customer {{customerName}} exists.\n2. Create a credit limit of {{amount}}.',
      },
      {
        id: 'revoke_credit_limit',
        name: 'Revoke credit limit',
        purpose: 'Revoke an active credit limit record.',
        whenToUse: 'Use when the user asks to revoke, cancel, or deactivate a credit limit.',
        params: [
          { name: 'creditNo', type: 'string', required: true, description: 'Credit limit number, e.g. CRE-001' },
          { name: 'reason', type: 'string', required: false, description: 'Reason for revoking' },
        ],
        template: 'DELETE FROM credit_limit WHERE credit_no = {{creditNo}}',
        solution: '1. Confirm credit limit {{creditNo}} is active.\n2. Revoke the credit limit.',
      },
    ]

    const DICT = {
      zh: {
        'meta.title': '意图识别',
        'meta.description':
          '把自然语言需求对到你自己配置的场景和参数，并可按场景的 SQL 模板用本地规则生成可查看的 SQL：DSH 自带模型按固定规则识别并提交，插件校验场景、参数和类型后返回候选场景、已提取参数、缺失项和补齐参数后的 SQL。SQL 仅展示，不执行，也不连数据库。',
        title: '意图识别',
        subtitle:
          '配置可识别的场景、每个场景需要的参数，以及可选的 SQL 模板。对话中由 DSH 模型识别场景并提取参数，本插件按规则校验后返回结果；参数齐全时按模板生成 SQL 供查看，不执行任何操作。',
        enabled: '启用意图识别',
        enabledHint: '关闭后不再向模型注入识别规则，也不提供识别工具。',
        loading: '正在读取配置…',
        unavailable: '当前 profile 未提供此插件的配置命名空间。请确认插件已启用后重新打开插件页。',
        readOnly: '当前配置为只读，无法保存。',
        unsaved: '有未保存的修改',
        saved: '已保存，立即生效',
        saving: '正在保存…',
        save: '保存',
        discard: '放弃修改',
        addScene: '添加场景',
        importPreset: '导入示例预设',
        imported: '已导入示例场景，点击“保存”后生效',
        scenesTitle: '场景清单',
        sceneCount: '个场景',
        noScenes: '还没有场景。点击“添加场景”手动填写，或先“导入示例预设”再修改。',
        scene: '场景',
        sceneId: '场景 ID',
        sceneIdHint: '模型提交时使用的唯一标识，只能包含字母、数字、下划线、点和连字符',
        sceneName: '场景名称',
        purpose: '做什么用',
        whenToUse: '什么情况下应该选它',
        params: '参数',
        param: '参数',
        paramName: '参数名称',
        paramType: '类型',
        paramRequired: '必填',
        paramDescription: '说明',
        addParam: '添加参数',
        removeScene: '删除场景',
        removeParam: '删除参数',
        typeString: '文本 (string)',
        typeNumber: '数字 (number)',
        typeBoolean: '布尔 (boolean)',
        errTitle: '请先修正以下问题：',
        errNoScenes: '至少需要配置一个场景。',
        errSceneIdRequired: '请填写场景 ID。',
        errSceneIdFormat: '场景 ID 只能包含字母、数字、下划线、点和连字符，且不能有空格。',
        errSceneIdDuplicate: '场景 ID 重复：',
        errSceneNameRequired: '请填写场景名称。',
        errScenePurposeRequired: '请填写“做什么用”。',
        errSceneWhenRequired: '请填写“什么情况下应该选它”。',
        errParamNameRequired: '请填写参数名称。',
        errParamNameFormat: '参数名称不能包含空格。',
        errParamNameDuplicate: '参数名称重复：',
        errParamTypeInvalid: '参数类型无效。',
        saveRejected: '保存被拒绝：配置可能已在别处被修改，已重新读取。请检查后重试。',
        saveFailed: '保存失败：',
        fixErrors: '配置未保存，请修正上述问题。',
        emptyParams: '暂无参数',
        template: 'SQL 模板（可选）',
        templateHint:
          '用 {{参数名}} 占位符引用本场景的参数。字符串会自动加单引号并转义内部的单引号，数字和布尔原样输出；占位符不要自己加单引号。参数齐全时才生成，SQL 仅展示不执行。',
        templateParams: '可用占位符',
        templatePlaceholder: 'UPDATE credit_limit SET contract_no = {{contractNo}} WHERE credit_no = {{creditNo}}',
        errTemplateUnknownParam: 'SQL 模板引用了未定义的参数：',
        errTemplateQuoted: 'SQL 模板中的占位符不要自己加单引号：',
        solution: '解决方案 / 操作步骤（可选）',
        solutionHint:
          '可用 {{参数名}} 占位符引用本场景参数，识别结果中按参数原值替换（不加引号）；引用的参数不齐时不填充并列出缺失。仅展示，不执行。',
        solutionPlaceholder: '1. 检查合同 {{contractNo}} 是否存在且未完结\n2. 将合同绑定到授信 {{creditNo}}',
        errSolutionUnknownParam: '解决方案引用了未定义的参数：',
      },
      en: {
        'meta.title': 'Intent recognition',
        'meta.description':
          'Map natural-language requests to scenes and parameters you configure, and render a reviewable SQL statement from each scene\'s optional SQL template with local rules: the built-in DSH model recognizes and submits its analysis, and the plugin validates scene ids, parameters, and types before returning candidate scenes, extracted parameters, missing fields, and SQL filled with the provided values. SQL is for display only: it is never executed and no database connection is used.',
        title: 'Intent recognition',
        subtitle:
          'Configure the scenes to recognize, each scene\'s parameters, and an optional SQL template. In chat, the DSH model recognizes the scene and extracts parameters; this plugin validates the result and, when all parameters are present, fills the template to show reviewable SQL without executing anything.',
        enabled: 'Enable intent recognition',
        enabledHint: 'When off, no recognition rules are added to the prompt and the recognition tool is not offered.',
        loading: 'Loading configuration…',
        unavailable:
          'This profile does not expose a configuration namespace for the plugin. Make sure the plugin is enabled, then reopen the Plugins page.',
        readOnly: 'This configuration is read-only and cannot be saved.',
        unsaved: 'Unsaved changes',
        saved: 'Saved and active now',
        saving: 'Saving…',
        save: 'Save',
        discard: 'Discard changes',
        addScene: 'Add scene',
        importPreset: 'Import example preset',
        imported: 'Example scenes imported. Click Save to apply.',
        scenesTitle: 'Scenes',
        sceneCount: 'scenes',
        noScenes: 'No scenes yet. Click Add scene to fill one in, or Import example preset and edit it.',
        scene: 'Scene',
        sceneId: 'Scene ID',
        sceneIdHint: 'Unique id the model submits; letters, digits, underscore, dot, and hyphen only',
        sceneName: 'Scene name',
        purpose: 'What it does',
        whenToUse: 'When to choose it',
        params: 'Parameters',
        param: 'Parameter',
        paramName: 'Parameter name',
        paramType: 'Type',
        paramRequired: 'Required',
        paramDescription: 'Description',
        addParam: 'Add parameter',
        removeScene: 'Remove scene',
        removeParam: 'Remove parameter',
        typeString: 'Text (string)',
        typeNumber: 'Number (number)',
        typeBoolean: 'Boolean (boolean)',
        errTitle: 'Fix these problems first:',
        errNoScenes: 'Configure at least one scene.',
        errSceneIdRequired: 'Scene ID is required.',
        errSceneIdFormat: 'Scene ID may contain only letters, digits, underscore, dot, and hyphen, with no spaces.',
        errSceneIdDuplicate: 'Duplicate scene ID: ',
        errSceneNameRequired: 'Scene name is required.',
        errScenePurposeRequired: '"What it does" is required.',
        errSceneWhenRequired: '"When to choose it" is required.',
        errParamNameRequired: 'Parameter name is required.',
        errParamNameFormat: 'Parameter name cannot contain spaces.',
        errParamNameDuplicate: 'Duplicate parameter name: ',
        errParamTypeInvalid: 'Invalid parameter type.',
        saveRejected: 'Save rejected: the configuration may have changed elsewhere and was reloaded. Check it and retry.',
        saveFailed: 'Save failed: ',
        fixErrors: 'Not saved. Fix the problems above.',
        emptyParams: 'No parameters',
        template: 'SQL template (optional)',
        templateHint:
          'Reference this scene\'s parameters with {{name}} placeholders. Strings are quoted automatically with inner single quotes escaped; numbers and booleans are emitted as-is. Do not add quotes around placeholders yourself. SQL is generated only when every referenced value is present, and is shown for review only — never executed.',
        templateParams: 'Available placeholders',
        templatePlaceholder: 'UPDATE credit_limit SET contract_no = {{contractNo}} WHERE credit_no = {{creditNo}}',
        errTemplateUnknownParam: 'SQL template references an undefined parameter: ',
        errTemplateQuoted: 'Do not wrap template placeholders in single quotes: ',
        solution: 'Solution / steps (optional)',
        solutionHint:
          'Use {{name}} placeholders that reference this scene\'s parameters; values are substituted as plain text without quotes. If a referenced value is missing, the text is not rendered and the missing parameters are listed. Display only — never executed.',
        solutionPlaceholder: '1. Check that contract {{contractNo}} exists and is not closed\n2. Bind it to credit limit {{creditNo}}',
        errSolutionUnknownParam: 'Solution text references an undefined parameter: ',
      },
    }

    const CSS = `
.dsh-ir-root { display: flex; flex-direction: column; gap: 12px; color: var(--dsw-alias-label-primary, #1f2328); font-size: 13px; line-height: 1.5; }
.dsh-ir-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.dsh-ir-title { margin: 0; font-size: 15px; font-weight: 600; color: var(--dsw-alias-label-primary, #1f2328); }
.dsh-ir-subtitle { margin: 4px 0 0; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-ir-switch-row { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.dsh-ir-switch { position: relative; width: 38px; height: 22px; padding: 0; border: none; border-radius: 999px; cursor: pointer; background: var(--dsw-alias-border-l3, #c9ced6); transition: background .15s ease; }
.dsh-ir-switch[aria-checked="true"] { background: var(--dsw-alias-brand-primary, #4d6bfe); }
.dsh-ir-switch:disabled { opacity: .55; cursor: default; }
.dsh-ir-switch-knob { position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: transform .15s ease; }
.dsh-ir-switch[aria-checked="true"] .dsh-ir-switch-knob { transform: translateX(16px); }
.dsh-ir-hint { color: var(--dsw-alias-label-tertiary, #8b919c); font-size: 12px; }
.dsh-ir-card { background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #f6f7f9)); border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, #e1e4e8)); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.dsh-ir-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dsh-ir-card-title { font-weight: 600; font-size: 13px; color: var(--dsw-alias-label-primary, #1f2328); }
.dsh-ir-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px 12px; }
.dsh-ir-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.dsh-ir-label { font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-ir-input, .dsh-ir-select, .dsh-ir-textarea { width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l2, #d0d7de); background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1f2328); font: inherit; }
.dsh-ir-input:focus, .dsh-ir-select:focus, .dsh-ir-textarea:focus { outline: 2px solid var(--dsw-alias-state-business-primary, #4d6bfe); outline-offset: -1px; }
.dsh-ir-textarea { resize: vertical; min-height: 34px; }
.dsh-ir-input[disabled], .dsh-ir-select[disabled], .dsh-ir-textarea[disabled] { opacity: .65; }
.dsh-ir-params { border: 1px solid var(--dsw-alias-border-l2, #e1e4e8); border-radius: 8px; overflow-x: auto; background: var(--dsw-alias-bg-base, #fff); }
.dsh-ir-param-row { display: grid; grid-template-columns: minmax(110px, 1fr) 128px 64px minmax(150px, 1.5fr) 32px; gap: 8px; align-items: center; padding: 6px 8px; border-top: 1px solid var(--dsw-alias-border-l1, #eef0f3); min-width: 520px; }
.dsh-ir-param-row:first-child { border-top: none; }
.dsh-ir-param-row.dsh-ir-param-head { color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12px; background: var(--dsw-alias-bg-layer-2, #f6f7f9); }
.dsh-ir-required { display: flex; justify-content: center; align-items: center; }
.dsh-ir-checkbox { width: 15px; height: 15px; accent-color: var(--dsw-alias-brand-primary, #4d6bfe); cursor: pointer; }
.dsh-ir-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l2, #d0d7de); background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1f2328); font: inherit; cursor: pointer; }
.dsh-ir-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.08)); }
.dsh-ir-btn:disabled { opacity: .55; cursor: default; }
.dsh-ir-btn-primary { border-color: transparent; background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #4d6bfe)); color: var(--dsw-alias-label-primary-foreground, #fff); }
.dsh-ir-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary, #4d6bfe)); }
.dsh-ir-btn-ghost { border-color: transparent; background: transparent; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-ir-btn-danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger, rgba(220,60,60,.1)); color: var(--dsw-alias-state-error-primary, #d0342c); }
.dsh-ir-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dsh-ir-footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; padding-top: 4px; }
.dsh-ir-status { margin-right: auto; font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-ir-notice { border-radius: 8px; padding: 8px 10px; border: 1px solid transparent; }
.dsh-ir-notice-ok { background: var(--dsw-alias-bg-layer-2, #f0f7f2); border-color: var(--dsw-alias-state-success-primary, #2f9e5b); color: var(--dsw-alias-state-success-primary, #237a45); }
.dsh-ir-notice-error { background: var(--dsw-alias-bg-layer-2, #fdf2f2); border-color: var(--dsw-alias-state-error-primary, #d0342c); color: var(--dsw-alias-state-error-primary, #b42318); }
.dsh-ir-errors { margin: 0; padding-left: 18px; }
.dsh-ir-errors li { margin: 2px 0; }
.dsh-ir-empty { color: var(--dsw-alias-label-tertiary, #8b919c); }
.dsh-ir-sql { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.5; white-space: pre; overflow-x: auto; }
`

    const styles = {
      root: {},
    }

    function text(value) {
      return typeof value === 'string' ? value.trim() : ''
    }

    function emptyScene() {
      return { id: '', name: '', purpose: '', whenToUse: '', params: [], template: '', solution: '' }
    }

    function emptyParam() {
      return { name: '', type: 'string', required: false, description: '' }
    }

    function toDraft(value) {
      const source = value !== null && typeof value === 'object' ? value : {}
      const scenes = Array.isArray(source.scenes) ? source.scenes : []
      return {
        enabled: source.enabled !== false,
        scenes: scenes.map(scene => ({
          id: text(scene && scene.id),
          name: text(scene && scene.name),
          purpose: text(scene && scene.purpose),
          whenToUse: text(scene && scene.whenToUse),
          params: (Array.isArray(scene && scene.params) ? scene.params : []).map(param => ({
            name: text(param && param.name),
            type: PARAM_TYPES.includes(param && param.type) ? param.type : 'string',
            required: Boolean(param && param.required),
            description: text(param && param.description),
          })),
          template: typeof (scene && scene.template) === 'string' ? scene.template : '',
          solution: typeof (scene && scene.solution) === 'string' ? scene.solution : '',
        })),
      }
    }

    function cleanDraft(draft) {
      return {
        enabled: draft.enabled !== false,
        scenes: draft.scenes.map(scene => ({
          id: text(scene.id),
          name: text(scene.name),
          purpose: text(scene.purpose),
          whenToUse: text(scene.whenToUse),
          params: scene.params.map(param => ({
            name: text(param.name),
            type: PARAM_TYPES.includes(param.type) ? param.type : 'string',
            required: param.required === true,
            description: text(param.description),
          })),
          template: typeof scene.template === 'string' ? scene.template.replace(/\r\n?/g, '\n').trim() : '',
          solution: typeof scene.solution === 'string' ? scene.solution.replace(/\r\n?/g, '\n').trim() : '',
        })),
      }
    }

    function validateDraft(draft, t) {
      const errors = []
      if (!Array.isArray(draft.scenes) || draft.scenes.length === 0) {
        errors.push(t('errNoScenes'))
        return errors
      }
      const sceneIds = new Set()
      draft.scenes.forEach((scene, index) => {
        const label = `${t('scene')} ${index + 1}`
        const id = text(scene.id)
        if (id === '') errors.push(`${label}: ${t('errSceneIdRequired')}`)
        else if (!ID_PATTERN.test(id)) errors.push(`${label}: ${t('errSceneIdFormat')}`)
        else if (sceneIds.has(id)) errors.push(`${label}: ${t('errSceneIdDuplicate')}${id}`)
        else sceneIds.add(id)

        if (text(scene.name) === '') errors.push(`${label}: ${t('errSceneNameRequired')}`)
        if (text(scene.purpose) === '') errors.push(`${label}: ${t('errScenePurposeRequired')}`)
        if (text(scene.whenToUse) === '') errors.push(`${label}: ${t('errSceneWhenRequired')}`)

        const paramNames = new Set()
        scene.params.forEach((param, paramIndex) => {
          const paramLabel = `${label} / ${t('param')} ${paramIndex + 1}`
          const paramName = text(param.name)
          if (paramName === '') errors.push(`${paramLabel}: ${t('errParamNameRequired')}`)
          else if (/\s/.test(paramName)) errors.push(`${paramLabel}: ${t('errParamNameFormat')}`)
          else if (paramNames.has(paramName)) errors.push(`${paramLabel}: ${t('errParamNameDuplicate')}${paramName}`)
          else paramNames.add(paramName)
          if (!PARAM_TYPES.includes(param.type)) errors.push(`${paramLabel}: ${t('errParamTypeInvalid')}`)
        })

        const template = typeof scene.template === 'string' ? scene.template : ''
        if (template.trim() !== '') {
          const declared = paramNames
          const reportedUnknown = new Set()
          for (const match of template.matchAll(TEMPLATE_PLACEHOLDER)) {
            const name = match[1].trim()
            if (name === '' || declared.has(name) || reportedUnknown.has(name)) continue
            reportedUnknown.add(name)
            errors.push(`${label}: ${t('errTemplateUnknownParam')}${name}`)
          }
          const reportedQuoted = new Set()
          for (const match of template.matchAll(TEMPLATE_QUOTED_PLACEHOLDER)) {
            const name = match[1].trim()
            if (name === '' || reportedQuoted.has(name)) continue
            reportedQuoted.add(name)
            errors.push(`${label}: ${t('errTemplateQuoted')}${name}`)
          }
        }

        const solution = typeof scene.solution === 'string' ? scene.solution : ''
        if (solution.trim() !== '') {
          const reportedUnknown = new Set()
          for (const match of solution.matchAll(TEMPLATE_PLACEHOLDER)) {
            const name = match[1].trim()
            if (name === '' || paramNames.has(name) || reportedUnknown.has(name)) continue
            reportedUnknown.add(name)
            errors.push(`${label}: ${t('errSolutionUnknownParam')}${name}`)
          }
        }
      })
      return errors
    }

    function makeTranslator(t) {
      const fallback = (key) => DICT.en[key] !== undefined ? DICT.en[key] : key
      if (typeof t !== 'function') return fallback
      return (key) => {
        try {
          const value = t(key)
          return typeof value === 'string' && value !== key ? value : fallback(key)
        } catch (_error) {
          return fallback(key)
        }
      }
    }

    function Editor(props) {
      const form = props.form
      const tr = useMemo(() => makeTranslator(props.t), [props.t])
      const subscribe = useCallback((listener) => form.subscribe(listener), [form])
      const getSnapshot = useCallback(() => form.getSnapshot(), [form])
      const snapshot = useSyncExternalStore(subscribe, getSnapshot)

      const [draft, setDraft] = useState(null)
      const [dirty, setDirty] = useState(false)
      const [errors, setErrors] = useState([])
      const [notice, setNotice] = useState(null)
      const [saving, setSaving] = useState(false)
      const syncedKey = useRef(null)

      const ready = snapshot.status === 'ready' && snapshot.value !== undefined
      const readOnly = snapshot.status === 'ready' && snapshot.writable === false

      useEffect(() => {
        if (!ready || dirty) return
        const key = String(snapshot.revision) + ':' + String(snapshot.value && snapshot.value.scenes ? snapshot.value.scenes.length : 0)
        if (syncedKey.current === key && draft !== null) return
        syncedKey.current = key
        setDraft(toDraft(snapshot.value))
      }, [ready, dirty, snapshot.revision, snapshot.value])

      const updateDraft = (updater) => {
        setDraft(prev => prev === null ? prev : updater(prev))
        setDirty(true)
        setNotice(null)
      }
      const patchScene = (sceneIndex, patch) => updateDraft(prev => ({
        ...prev,
        scenes: prev.scenes.map((scene, index) => index === sceneIndex ? { ...scene, ...patch } : scene),
      }))
      const patchParam = (sceneIndex, paramIndex, patch) => updateDraft(prev => ({
        ...prev,
        scenes: prev.scenes.map((scene, index) => index !== sceneIndex ? scene : {
          ...scene,
          params: scene.params.map((param, pIndex) => pIndex === paramIndex ? { ...param, ...patch } : param),
        }),
      }))
      const addScene = () => updateDraft(prev => ({ ...prev, scenes: [...prev.scenes, emptyScene()] }))
      const removeScene = (sceneIndex) => {
        updateDraft(prev => ({ ...prev, scenes: prev.scenes.filter((_scene, index) => index !== sceneIndex) }))
      }
      const addParam = (sceneIndex) => updateDraft(prev => ({
        ...prev,
        scenes: prev.scenes.map((scene, index) => index === sceneIndex ? { ...scene, params: [...scene.params, emptyParam()] } : scene),
      }))
      const removeParam = (sceneIndex, paramIndex) => updateDraft(prev => ({
        ...prev,
        scenes: prev.scenes.map((scene, index) => index === sceneIndex ? { ...scene, params: scene.params.filter((_param, pIndex) => pIndex !== paramIndex) } : scene),
      }))
      const importPreset = () => {
        setDraft({ enabled: draft ? draft.enabled : true, scenes: toDraft({ scenes: EXAMPLE_SCENES }).scenes })
        setDirty(true)
        setErrors([])
        setNotice({ kind: 'info', text: tr('imported') })
      }
      const discard = () => {
        setDraft(toDraft(ready ? snapshot.value : {}))
        setDirty(false)
        setErrors([])
        setNotice(null)
        syncedKey.current = null
      }
      const save = async () => {
        if (saving || draft === null || readOnly) return
        const found = validateDraft(draft, tr)
        if (found.length > 0) {
          setErrors(found)
          setNotice({ kind: 'error', text: tr('fixErrors') })
          return
        }
        setErrors([])
        setNotice(null)
        setSaving(true)
        const clean = cleanDraft(draft)
        try {
          const ok = await form.mutate([
            { op: 'set', path: ['enabled'], value: clean.enabled },
            { op: 'set', path: ['scenes'], value: clean.scenes },
          ], snapshot.revision)
          if (ok) {
            setDirty(false)
            setDraft(clean)
            setNotice({ kind: 'ok', text: tr('saved') })
          } else {
            setNotice({ kind: 'error', text: tr('saveRejected') })
          }
        } catch (error) {
          const detail = error && typeof error.message === 'string' ? error.message : String(error)
          setNotice({ kind: 'error', text: tr('saveFailed') + detail })
        } finally {
          setSaving(false)
        }
      }

      const disabled = readOnly || saving || draft === null
      const noticeClass = notice && notice.kind === 'error'
        ? 'dsh-ir-notice dsh-ir-notice-error'
        : notice && notice.kind === 'ok'
          ? 'dsh-ir-notice dsh-ir-notice-ok'
          : 'dsh-ir-notice'

      return h('div', { className: 'dsh-ir-root', style: styles.root },
        h('style', null, CSS),
        h('div', { className: 'dsh-ir-header' },
          h('div', null,
            h('h3', { className: 'dsh-ir-title' }, tr('title')),
            h('p', { className: 'dsh-ir-subtitle' }, tr('subtitle')),
          ),
          h('div', { className: 'dsh-ir-switch-row' },
            h('span', { className: 'dsh-ir-label' }, tr('enabled')),
            h('button', {
              type: 'button',
              role: 'switch',
              className: 'dsh-ir-switch',
              'aria-checked': draft ? draft.enabled : 'false',
              'aria-label': tr('enabled'),
              disabled: disabled,
              onClick: () => updateDraft(prev => ({ ...prev, enabled: !prev.enabled })),
            }, h('span', { className: 'dsh-ir-switch-knob' })),
          ),
        ),
        h('p', { className: 'dsh-ir-hint', style: { margin: 0 } }, tr('enabledHint')),
        snapshot.status === 'loading' ? h('p', { className: 'dsh-ir-empty' }, tr('loading')) : null,
        snapshot.status === 'unavailable' ? h('div', { className: 'dsh-ir-notice dsh-ir-notice-error' }, tr('unavailable')) : null,
        readOnly ? h('div', { className: 'dsh-ir-notice dsh-ir-notice-error' }, tr('readOnly')) : null,
        draft !== null ? h(React.Fragment, null,
          h('div', { className: 'dsh-ir-toolbar' },
            h('button', { type: 'button', className: 'dsh-ir-btn', disabled: disabled, onClick: addScene }, tr('addScene')),
            h('button', { type: 'button', className: 'dsh-ir-btn', disabled: disabled, onClick: importPreset }, tr('importPreset')),
            h('span', { className: 'dsh-ir-hint' }, `${draft.scenes.length} ${tr('sceneCount')}`),
          ),
          draft.scenes.length === 0
            ? h('div', { className: 'dsh-ir-card dsh-ir-empty' }, tr('noScenes'))
            : draft.scenes.map((scene, sceneIndex) => h('section', { key: sceneIndex, className: 'dsh-ir-card' },
                h('div', { className: 'dsh-ir-card-head' },
                  h('span', { className: 'dsh-ir-card-title' }, `${tr('scene')} ${sceneIndex + 1}${scene.name ? ' · ' + scene.name : ''}`),
                  h('button', {
                    type: 'button', className: 'dsh-ir-btn dsh-ir-btn-ghost dsh-ir-btn-danger', disabled: disabled,
                    onClick: () => removeScene(sceneIndex),
                  }, tr('removeScene')),
                ),
                h('div', { className: 'dsh-ir-grid' },
                  h('label', { className: 'dsh-ir-field' },
                    h('span', { className: 'dsh-ir-label' }, tr('sceneId')),
                    h('input', {
                      className: 'dsh-ir-input', type: 'text', disabled: disabled, value: scene.id,
                      placeholder: 'bind_contract_credit',
                      onChange: (event) => patchScene(sceneIndex, { id: event.target.value }),
                    }),
                    h('span', { className: 'dsh-ir-hint' }, tr('sceneIdHint')),
                  ),
                  h('label', { className: 'dsh-ir-field' },
                    h('span', { className: 'dsh-ir-label' }, tr('sceneName')),
                    h('input', {
                      className: 'dsh-ir-input', type: 'text', disabled: disabled, value: scene.name,
                      onChange: (event) => patchScene(sceneIndex, { name: event.target.value }),
                    }),
                  ),
                ),
                h('label', { className: 'dsh-ir-field' },
                  h('span', { className: 'dsh-ir-label' }, tr('purpose')),
                  h('textarea', {
                    className: 'dsh-ir-textarea', rows: 2, disabled: disabled, value: scene.purpose,
                    onChange: (event) => patchScene(sceneIndex, { purpose: event.target.value }),
                  }),
                ),
                h('label', { className: 'dsh-ir-field' },
                  h('span', { className: 'dsh-ir-label' }, tr('whenToUse')),
                  h('textarea', {
                    className: 'dsh-ir-textarea', rows: 2, disabled: disabled, value: scene.whenToUse,
                    onChange: (event) => patchScene(sceneIndex, { whenToUse: event.target.value }),
                  }),
                ),
                h('div', { className: 'dsh-ir-field' },
                  h('span', { className: 'dsh-ir-label' }, tr('template')),
                  h('textarea', {
                    className: 'dsh-ir-textarea dsh-ir-sql', rows: 3, disabled: disabled, spellCheck: false,
                    value: scene.template || '', placeholder: tr('templatePlaceholder'),
                    'aria-label': tr('template'),
                    onChange: (event) => patchScene(sceneIndex, { template: event.target.value }),
                  }),
                  h('span', { className: 'dsh-ir-hint' }, tr('templateHint')),
                ),
                h('div', { className: 'dsh-ir-field' },
                  h('span', { className: 'dsh-ir-label' }, tr('solution')),
                  h('textarea', {
                    className: 'dsh-ir-textarea', rows: 3, disabled: disabled,
                    value: scene.solution || '', placeholder: tr('solutionPlaceholder'),
                    'aria-label': tr('solution'),
                    onChange: (event) => patchScene(sceneIndex, { solution: event.target.value }),
                  }),
                  h('span', { className: 'dsh-ir-hint' }, tr('solutionHint')),
                  scene.params.some(param => text(param.name) !== '')
                    ? h('span', { className: 'dsh-ir-hint' },
                        `${tr('templateParams')}: ${scene.params.map(param => text(param.name)).filter(name => name !== '').map(name => '{{' + name + '}}').join(', ')}`)
                    : null,
                ),
                h('div', { className: 'dsh-ir-field' },
                  h('div', { className: 'dsh-ir-card-head' },
                    h('span', { className: 'dsh-ir-label' }, tr('params')),
                    h('button', {
                      type: 'button', className: 'dsh-ir-btn', disabled: disabled,
                      onClick: () => addParam(sceneIndex),
                    }, tr('addParam')),
                  ),
                  scene.params.length === 0
                    ? h('div', { className: 'dsh-ir-empty' }, tr('emptyParams'))
                    : h('div', { className: 'dsh-ir-params' },
                        h('div', { className: 'dsh-ir-param-row dsh-ir-param-head' },
                          h('span', null, tr('paramName')),
                          h('span', null, tr('paramType')),
                          h('span', { className: 'dsh-ir-required' }, tr('paramRequired')),
                          h('span', null, tr('paramDescription')),
                          h('span', null, ''),
                        ),
                        scene.params.map((param, paramIndex) => h('div', { key: paramIndex, className: 'dsh-ir-param-row' },
                          h('input', {
                            className: 'dsh-ir-input', type: 'text', disabled: disabled, value: param.name,
                            'aria-label': tr('paramName'),
                            onChange: (event) => patchParam(sceneIndex, paramIndex, { name: event.target.value }),
                          }),
                          h('select', {
                            className: 'dsh-ir-select', disabled: disabled, value: param.type,
                            'aria-label': tr('paramType'),
                            onChange: (event) => patchParam(sceneIndex, paramIndex, { type: event.target.value }),
                          }, PARAM_TYPES.map(type => h('option', { key: type, value: type }, tr(
                            type === 'string' ? 'typeString' : type === 'number' ? 'typeNumber' : 'typeBoolean',
                          )))),
                          h('span', { className: 'dsh-ir-required' },
                            h('input', {
                              className: 'dsh-ir-checkbox', type: 'checkbox', disabled: disabled,
                              checked: param.required === true, 'aria-label': tr('paramRequired'),
                              onChange: (event) => patchParam(sceneIndex, paramIndex, { required: event.target.checked }),
                            }),
                          ),
                          h('input', {
                            className: 'dsh-ir-input', type: 'text', disabled: disabled, value: param.description,
                            'aria-label': tr('paramDescription'),
                            onChange: (event) => patchParam(sceneIndex, paramIndex, { description: event.target.value }),
                          }),
                          h('button', {
                            type: 'button', className: 'dsh-ir-btn dsh-ir-btn-ghost dsh-ir-btn-danger',
                            disabled: disabled, 'aria-label': tr('removeParam'), title: tr('removeParam'),
                            onClick: () => removeParam(sceneIndex, paramIndex),
                          }, '×'),
                        )),
                      ),
                ),
              )),
          errors.length > 0
            ? h('div', { className: 'dsh-ir-notice dsh-ir-notice-error' },
                h('div', null, tr('errTitle')),
                h('ul', { className: 'dsh-ir-errors' }, errors.map((message, index) => h('li', { key: index }, message))),
              )
            : null,
          notice !== null
            ? h('div', { className: noticeClass, role: notice.kind === 'error' ? 'alert' : 'status' }, notice.text)
            : null,
          h('div', { className: 'dsh-ir-footer' },
            h('span', { className: 'dsh-ir-status' },
              saving ? tr('saving') : dirty ? tr('unsaved') : snapshot.status === 'ready' ? tr('saved') : '',
            ),
            h('button', { type: 'button', className: 'dsh-ir-btn', disabled: disabled || !dirty, onClick: discard }, tr('discard')),
            h('button', { type: 'button', className: 'dsh-ir-btn dsh-ir-btn-primary', disabled: disabled || !dirty, onClick: save }, tr('save')),
          ),
        ) : null,
      )
    }

    function Summary(props) {
      const tr = useMemo(() => makeTranslator(props.t), [props.t])
      return h('span', null, tr('subtitle'))
    }

    return {
      inject: ['slots', 'configForms', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICT), 'dsh-intent-recognition: locale dictionaries')
        const form = ctx.configForms.get(ROW_ID)
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PKG,
          locale: NS,
        }, (props) => h(Editor, { form, t: props.t })))
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: `${PKG}#${ROW_ID}`,
          locale: NS,
        }, (props) => props.view === 'summary'
          ? h(Summary, { t: props.t })
          : h(Editor, { form, t: props.t })))
      },
    }
  },
})
