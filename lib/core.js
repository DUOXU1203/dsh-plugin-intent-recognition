/**
 * Pure recognition core shared by the Host plugin.
 *
 * The DSH model does the understanding; this module holds the deterministic
 * rules that check its structured submission against the user's scene catalog
 * and builds the fixed system-prompt section. No Cordis or Node APIs here.
 */

/** Parameter value types accepted in scene definitions. */
export const PARAM_TYPES = ['string', 'number', 'boolean']

/** Maximum number of candidate scenes a submission may contain. */
export const MAX_CANDIDATES = 3

/** Placeholder syntax inside a scene SQL template: {{paramName}}. */
export const TEMPLATE_PLACEHOLDER_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g

/** A placeholder wrapped in single quotes, e.g. '{{name}}'. */
export const TEMPLATE_QUOTED_PLACEHOLDER_PATTERN = /'\s*\{\{\s*([^{}]+?)\s*\}\}\s*'/g

/** Allowed scene id format. */
export const SCENE_ID_PATTERN = /^[A-Za-z0-9_.-]+$/

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function templateText(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/\r\n?/g, '\n').trim()
}

/**
 * List the unique parameter names referenced by a SQL template, in order.
 * @param {string} template
 * @returns {string[]}
 */
export function templatePlaceholders(template) {
  if (typeof template !== 'string' || template === '') return []
  const names = []
  const seen = new Set()
  for (const match of template.matchAll(TEMPLATE_PLACEHOLDER_PATTERN)) {
    const name = match[1].trim()
    if (name !== '' && !seen.has(name)) {
      seen.add(name)
      names.push(name)
    }
  }
  return names
}

/** Render a parameter value as a SQL literal for its declared type. */
export function sqlLiteral(type, value) {
  if (type === 'number') return String(value)
  if (type === 'boolean') return value ? 'TRUE' : 'FALSE'
  return `'${String(value).replaceAll("'", "''")}'`
}

/**
 * Fill a scene's SQL template with validated parameter values.
 *
 * Only parameters the template references matter. When any referenced
 * parameter has no value, no SQL is returned and the missing names are
 * reported so the caller can ask the user. Placeholders that are not declared
 * parameters of the scene are reported as a template error. The generated SQL
 * is text for display only; nothing here connects to or executes on a database.
 *
 * @param {string} template
 * @param {{params?: Array<{name:string,type:string}>}} scene
 * @param {Record<string, unknown>} params provided values (already type-checked)
 * @returns {{ sql?: string, missing: string[], error?: string }}
 */
export function renderSqlTemplate(template, scene, params) {
  const source = templateText(template)
  if (source === '') return { missing: [] }
  const definitions = new Map((Array.isArray(scene && scene.params) ? scene.params : []).map(param => [param.name, param]))
  const provided = params !== null && typeof params === 'object' ? params : {}
  const missing = []
  const unknown = []
  const replace = (match, rawName) => {
    const name = rawName.trim()
    const definition = definitions.get(name)
    if (definition === undefined) {
      if (!unknown.includes(name)) unknown.push(name)
      return match
    }
    const value = provided[name]
    if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
      if (!missing.includes(name)) missing.push(name)
      return match
    }
    return sqlLiteral(definition.type, value)
  }
  const sql = source.replace(TEMPLATE_PLACEHOLDER_PATTERN, replace)
  if (unknown.length > 0) {
    return {
      missing,
      error: `SQL template references undefined parameter(s): ${unknown.join(', ')}.`,
    }
  }
  if (missing.length > 0) return { missing }
  return { sql, missing: [] }
}

/**
 * Fill a scene's solution/steps text with raw display values.
 *
 * Unlike SQL templates, values are substituted as plain text (no quoting).
 * Every placeholder must reference a declared parameter; a missing referenced
 * value prevents rendering and is reported.
 *
 * @param {string} solution
 * @param {{params?: Array<{name:string,type:string}>}} scene
 * @param {Record<string, unknown>} params
 * @returns {{ text?: string, missing: string[], error?: string }}
 */
export function renderSolutionTemplate(solution, scene, params) {
  const source = templateText(solution)
  if (source === '') return { missing: [] }
  const definitions = new Map((Array.isArray(scene && scene.params) ? scene.params : []).map(param => [param.name, param]))
  const provided = params !== null && typeof params === 'object' ? params : {}
  const missing = []
  const unknown = []
  const replace = (match, rawName) => {
    const name = rawName.trim()
    if (!definitions.has(name)) {
      if (!unknown.includes(name)) unknown.push(name)
      return match
    }
    const value = provided[name]
    if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
      if (!missing.includes(name)) missing.push(name)
      return match
    }
    return String(value)
  }
  const rendered = source.replace(TEMPLATE_PLACEHOLDER_PATTERN, replace)
  if (unknown.length > 0) {
    return {
      missing,
      error: `Solution text references undefined parameter(s): ${unknown.join(', ')}.`,
    }
  }
  if (missing.length > 0) return { missing }
  return { text: rendered, missing: [] }
}

/**
 * Validate a model-proposed new scene draft against the current scene list.
 * @param {unknown} draft model-submitted scene definition
 * @param {unknown} rawExistingScenes currently configured scenes
 * @returns {{ ok: true, value: object } | { ok: false, errors: string[] }}
 */
export function validateSceneDraft(draft, rawExistingScenes) {
  const existing = normalizeScenes(rawExistingScenes)
  if (draft === null || typeof draft !== 'object' || Array.isArray(draft)) {
    return { ok: false, errors: ['Scene draft must be an object.'] }
  }
  const errors = []

  const id = text(draft.id)
  if (id === '') errors.push('Scene id is required.')
  else if (!SCENE_ID_PATTERN.test(id)) {
    errors.push(`Scene id "${id}" may contain only letters, digits, underscore, dot, and hyphen, with no spaces.`)
  } else if (existing.some(scene => scene.id === id)) {
    errors.push(`Scene id "${id}" already exists. Choose a different id or edit the existing scene on the plugin page.`)
  }
  const name = text(draft.name)
  if (name === '') errors.push('Scene name is required.')
  const purpose = text(draft.purpose)
  if (purpose === '') errors.push('Scene purpose ("what it does") is required.')
  const whenToUse = text(draft.whenToUse)
  if (whenToUse === '') errors.push('Scene "when to use" is required.')

  const params = []
  if (!Array.isArray(draft.params)) {
    errors.push('Scene params must be an array of parameter definitions.')
  } else {
    const seen = new Set()
    draft.params.forEach((param, index) => {
      const at = `params[${index}]`
      if (param === null || typeof param !== 'object' || Array.isArray(param)) {
        errors.push(`${at} must be an object.`)
        return
      }
      const paramName = text(param.name)
      if (paramName === '') errors.push(`${at}.name is required.`)
      else if (/\s/.test(paramName)) errors.push(`${at}.name "${paramName}" cannot contain spaces.`)
      else if (seen.has(paramName)) errors.push(`${at}.name "${paramName}" is duplicated.`)
      else seen.add(paramName)
      const type = param.type
      if (!PARAM_TYPES.includes(type)) {
        errors.push(`${at}.type must be one of: ${PARAM_TYPES.join(', ')}.`)
      }
      params.push({
        name: paramName,
        type: PARAM_TYPES.includes(type) ? type : 'string',
        required: param.required === true,
        description: text(param.description),
      })
    })
  }

  const declared = new Set(params.map(param => param.name).filter(paramName => paramName !== ''))
  const checkPlaceholders = (source, label, { rejectQuoted }) => {
    if (typeof source !== 'string' || source.trim() === '') return
    const reportedUnknown = new Set()
    for (const match of source.matchAll(TEMPLATE_PLACEHOLDER_PATTERN)) {
      const placeholder = match[1].trim()
      if (placeholder === '' || declared.has(placeholder) || reportedUnknown.has(placeholder)) continue
      reportedUnknown.add(placeholder)
      errors.push(`${label} references undefined parameter "${placeholder}".`)
    }
    if (rejectQuoted) {
      const reportedQuoted = new Set()
      for (const match of source.matchAll(TEMPLATE_QUOTED_PLACEHOLDER_PATTERN)) {
        const placeholder = match[1].trim()
        if (placeholder === '' || reportedQuoted.has(placeholder)) continue
        reportedQuoted.add(placeholder)
        errors.push(`${label} must not wrap placeholder "${placeholder}" in single quotes; the plugin adds quotes by type.`)
      }
    }
  }
  checkPlaceholders(draft.template, 'SQL template', { rejectQuoted: true })
  checkPlaceholders(draft.solution, 'Solution text', { rejectQuoted: false })

  if (errors.length > 0) return { ok: false, errors }

  return {
    ok: true,
    value: {
      id,
      name,
      purpose,
      whenToUse,
      params,
      template: templateText(draft.template),
      solution: templateText(draft.solution),
    },
  }
}

const UPDATABLE_SCENE_FIELDS = ['name', 'purpose', 'whenToUse', 'params', 'template', 'solution']

function normalizeUpdateParams(rawParams, errors) {
  const params = []
  if (!Array.isArray(rawParams)) {
    errors.push('changes.params must be an array of parameter definitions.')
    return params
  }
  const seen = new Set()
  rawParams.forEach((param, index) => {
    const at = `changes.params[${index}]`
    if (param === null || typeof param !== 'object' || Array.isArray(param)) {
      errors.push(`${at} must be an object.`)
      return
    }
    const paramName = text(param.name)
    if (paramName === '') errors.push(`${at}.name is required.`)
    else if (/\s/.test(paramName)) errors.push(`${at}.name "${paramName}" cannot contain spaces.`)
    else if (seen.has(paramName)) errors.push(`${at}.name "${paramName}" is duplicated.`)
    else seen.add(paramName)
    const type = param.type
    if (!PARAM_TYPES.includes(type)) errors.push(`${at}.type must be one of: ${PARAM_TYPES.join(', ')}.`)
    params.push({
      name: paramName,
      type: PARAM_TYPES.includes(type) ? type : 'string',
      required: param.required === true,
      description: text(param.description),
    })
  })
  return params
}

function checkScenePlaceholders(template, solution, params, errors) {
  const declared = new Set(params.map(param => param.name).filter(paramName => paramName !== ''))
  const check = (source, label, { rejectQuoted }) => {
    if (typeof source !== 'string' || source.trim() === '') return
    const reportedUnknown = new Set()
    for (const match of source.matchAll(TEMPLATE_PLACEHOLDER_PATTERN)) {
      const placeholder = match[1].trim()
      if (placeholder === '' || declared.has(placeholder) || reportedUnknown.has(placeholder)) continue
      reportedUnknown.add(placeholder)
      errors.push(`${label} references undefined parameter "${placeholder}".`)
    }
    if (rejectQuoted) {
      const reportedQuoted = new Set()
      for (const match of source.matchAll(TEMPLATE_QUOTED_PLACEHOLDER_PATTERN)) {
        const placeholder = match[1].trim()
        if (placeholder === '' || reportedQuoted.has(placeholder)) continue
        reportedQuoted.add(placeholder)
        errors.push(`${label} must not wrap placeholder "${placeholder}" in single quotes; the plugin adds quotes by type.`)
      }
    }
  }
  check(template, 'SQL template', { rejectQuoted: true })
  check(solution, 'Solution text', { rejectQuoted: false })
}

/**
 * Validate a proposed update to an existing scene. Only the fields present in
 * `changes` are modified; the scene id is immutable. Validation mirrors scene
 * creation and also checks placeholders against the final merged scene.
 * @param {unknown} patch `{ sceneId, changes }` from the model
 * @param {unknown} rawExistingScenes currently configured scenes
 * @returns {{ ok: true, value: { scene: object, changedFields: string[] } } | { ok: false, errors: string[] }}
 */
export function validateSceneUpdate(patch, rawExistingScenes) {
  const existing = normalizeScenes(rawExistingScenes)
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, errors: ['Scene update must be an object with sceneId and changes.'] }
  }
  const sceneId = text(patch.sceneId)
  if (sceneId === '') return { ok: false, errors: ['sceneId is required.'] }
  const current = existing.find(scene => scene.id === sceneId)
  if (current === undefined) {
    const ids = existing.map(scene => scene.id).join(', ') || '(none)'
    return { ok: false, errors: [`Scene id "${sceneId}" does not exist. Existing scene ids: ${ids}.`] }
  }
  const changes = patch.changes
  if (changes === null || typeof changes !== 'object' || Array.isArray(changes)) {
    return { ok: false, errors: ['changes must be an object containing the fields to modify.'] }
  }
  const errors = []
  for (const key of Object.keys(changes)) {
    if (!UPDATABLE_SCENE_FIELDS.includes(key)) {
      errors.push(`changes.${key} is not an updatable field. Updatable fields: ${UPDATABLE_SCENE_FIELDS.join(', ')}. The scene id cannot be changed.`)
    }
  }

  const merged = {
    id: current.id,
    name: current.name,
    purpose: current.purpose,
    whenToUse: current.whenToUse,
    params: current.params.map(param => ({ ...param })),
    template: current.template,
    solution: current.solution,
  }
  const provided = UPDATABLE_SCENE_FIELDS.filter(field => Object.hasOwn(changes, field) && changes[field] !== undefined)
  if (provided.length === 0 && errors.length === 0) {
    errors.push(`No fields provided to change for scene "${sceneId}". Provide at least one of: ${UPDATABLE_SCENE_FIELDS.join(', ')}.`)
  }
  for (const field of ['name', 'purpose', 'whenToUse']) {
    if (!provided.includes(field)) continue
    const value = text(changes[field])
    if (value === '') errors.push(`changes.${field} must be a non-empty string.`)
    else merged[field] = value
  }
  if (provided.includes('params')) merged.params = normalizeUpdateParams(changes.params, errors)
  if (provided.includes('template')) merged.template = templateText(changes.template)
  if (provided.includes('solution')) merged.solution = templateText(changes.solution)
  checkScenePlaceholders(merged.template, merged.solution, merged.params, errors)

  const changedFields = provided.filter(field => {
    if (field === 'params') return JSON.stringify(merged.params) !== JSON.stringify(current.params)
    return merged[field] !== current[field]
  })
  if (errors.length === 0 && changedFields.length === 0) {
    errors.push(`No effective changes would be made to scene "${sceneId}".`)
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: { scene: merged, changedFields } }
}

/**
 * Normalize a raw scene list from plugin configuration into a stable shape.
 * Entries without an id or name, and duplicate parameter names, are dropped.
 * @param {unknown} rawScenes
 * @returns {Array<{id:string,name:string,purpose:string,whenToUse:string,params:Array<{name:string,type:string,required:boolean,description:string}>}>}
 */
export function normalizeScenes(rawScenes) {
  if (!Array.isArray(rawScenes)) return []
  const scenes = []
  for (const raw of rawScenes) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
    const id = text(raw.id)
    const name = text(raw.name)
    if (id === '' || name === '') continue
    const params = []
    const seen = new Set()
    for (const rawParam of Array.isArray(raw.params) ? raw.params : []) {
      if (rawParam === null || typeof rawParam !== 'object' || Array.isArray(rawParam)) continue
      const paramName = text(rawParam.name)
      if (paramName === '' || seen.has(paramName)) continue
      seen.add(paramName)
      params.push({
        name: paramName,
        type: PARAM_TYPES.includes(rawParam.type) ? rawParam.type : 'string',
        required: rawParam.required === true,
        description: text(rawParam.description),
      })
    }
    scenes.push({
      id,
      name,
      purpose: text(raw.purpose),
      whenToUse: text(raw.whenToUse),
      params,
      template: templateText(raw.template),
      solution: templateText(raw.solution),
    })
  }
  return scenes
}

function typeOfValue(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/**
 * Check one model submission against the configured scenes.
 *
 * Rules enforced here (the rest are prompt instructions):
 * - at most 3 candidates, no duplicate scene ids;
 * - every candidate sceneId must exist in the configured scenes;
 * - a candidate must carry a non-empty reason;
 * - every submitted parameter must be defined on that scene and match its type;
 * - missing required parameters are reported, never invented;
 * - an empty candidates array is a valid "unrecognized" result.
 *
 * @param {unknown} rawScenes configured scenes
 * @param {unknown} submission model-submitted `{ candidates }` payload
 * @returns {{ ok: true, value: object } | { ok: false, errors: string[] }}
 */
export function validateSubmission(rawScenes, submission) {
  const scenes = normalizeScenes(rawScenes)
  const byId = new Map(scenes.map(scene => [scene.id, scene]))

  if (submission === null || typeof submission !== 'object' || Array.isArray(submission)) {
    return { ok: false, errors: ['Submission must be an object with a "candidates" array.'] }
  }
  if (!Array.isArray(submission.candidates)) {
    return { ok: false, errors: ['"candidates" must be an array; pass an empty array when no scene matches.'] }
  }
  if (scenes.length === 0) {
    return { ok: false, errors: ['No scenes are configured. Configure scenes on the plugin page before recognizing intent.'] }
  }

  const errors = []
  const candidatesInput = submission.candidates
  if (candidatesInput.length > MAX_CANDIDATES) {
    errors.push(`Too many candidates: received ${candidatesInput.length}, at most ${MAX_CANDIDATES} are allowed.`)
  }

  const seenSceneIds = new Set()
  const candidates = []
  const configuredIds = scenes.map(scene => scene.id).join(', ')

  candidatesInput.forEach((candidate, index) => {
    const at = `candidates[${index}]`
    if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
      errors.push(`${at} must be an object.`)
      return
    }

    const sceneId = text(candidate.sceneId)
    const scene = byId.get(sceneId)
    if (sceneId === '') {
      errors.push(`${at}.sceneId is required. Configured scene ids: ${configuredIds}.`)
    } else if (scene === undefined) {
      errors.push(`${at}.sceneId "${sceneId}" is not a configured scene. Configured scene ids: ${configuredIds}.`)
    } else if (seenSceneIds.has(sceneId)) {
      errors.push(`${at}.sceneId "${sceneId}" is duplicated; submit each scene at most once.`)
    } else {
      seenSceneIds.add(sceneId)
    }

    const reason = text(candidate.reason)
    if (reason === '') {
      errors.push(`${at}.reason is required and must be a short non-empty explanation.`)
    }

    const rawParams = candidate.params === undefined || candidate.params === null ? {} : candidate.params
    if (typeof rawParams !== 'object' || Array.isArray(rawParams)) {
      errors.push(`${at}.params must be an object mapping parameter names to values.`)
      return
    }
    if (scene === undefined) return

    const allowed = new Map(scene.params.map(param => [param.name, param]))
    const provided = {}
    for (const [paramName, rawValue] of Object.entries(rawParams)) {
      // Absent values are "not provided", not a fabricated value; missingRequired reports them.
      if (rawValue === null || rawValue === undefined) continue
      if (typeof rawValue === 'string' && rawValue.trim() === '') continue

      const def = allowed.get(paramName)
      if (def === undefined) {
        const allowedNames = scene.params.map(param => param.name).join(', ') || '(none)'
        errors.push(
          `${at}.params.${paramName} is not a defined parameter of scene "${scene.id}". Allowed parameters: ${allowedNames}. Do not invent parameters.`,
        )
        continue
      }

      const value = typeof rawValue === 'string' ? rawValue.trim() : rawValue
      const valid =
        (def.type === 'string' && typeof value === 'string') ||
        (def.type === 'number' && typeof value === 'number' && Number.isFinite(value)) ||
        (def.type === 'boolean' && typeof value === 'boolean')
      if (!valid) {
        errors.push(
          `${at}.params.${paramName} for scene "${scene.id}" must be of type ${def.type}, got ${typeOfValue(rawValue)}.`,
        )
        continue
      }
      provided[paramName] = value
    }

    const missingRequired = scene.params
      .filter(param => param.required && !Object.hasOwn(provided, param.name))
      .map(param => ({ name: param.name, type: param.type, description: param.description }))

    const entry = {
      sceneId: scene.id,
      sceneName: scene.name,
      reason,
      params: provided,
      missingRequired,
    }
    if (scene.template !== '') {
      const rendered = renderSqlTemplate(scene.template, scene, provided)
      if (rendered.error !== undefined) entry.templateError = rendered.error
      else if (rendered.missing.length > 0) entry.templateMissing = rendered.missing
      else entry.sql = rendered.sql
    }
    if (scene.solution !== '') {
      const renderedSolution = renderSolutionTemplate(scene.solution, scene, provided)
      if (renderedSolution.error !== undefined) entry.solutionError = renderedSolution.error
      else if (renderedSolution.missing.length > 0) entry.solutionMissing = renderedSolution.missing
      else entry.solution = renderedSolution.text
    }
    candidates.push(entry)
  })

  if (errors.length > 0) return { ok: false, errors }

  if (candidates.length === 0) {
    return {
      ok: true,
      value: {
        status: 'unrecognized',
        scenesConfigured: scenes.length,
        candidates: [],
        message: 'No configured scene matches this request.',
      },
    }
  }

  return {
    ok: true,
    value: {
      status: 'recognized',
      scenesConfigured: scenes.length,
      candidates,
    },
  }
}

function describeParamValue(value) {
  if (typeof value === 'string') return JSON.stringify(value)
  return JSON.stringify(value)
}

/**
 * Render a validated result as model-facing text the model can relay.
 * @param {object} value validated result from {@link validateSubmission}
 * @returns {string}
 */
export function formatResult(value) {
  const lines = ['Intent recognition result (validated by local rules):']
  if (value.status === 'unrecognized') {
    lines.push('Status: unrecognized')
    lines.push(
      'Reason: no configured scene matches this request. Tell the user no configured scene matches; do not guess a scene.',
    )
    return lines.join('\n')
  }
  lines.push('Status: recognized')
  lines.push('Candidates (most likely first):')
  value.candidates.forEach((candidate, index) => {
    lines.push(`${index + 1}. Scene: ${candidate.sceneName} [id: ${candidate.sceneId}]`)
    lines.push(`   Reason: ${candidate.reason}`)
    const entries = Object.entries(candidate.params)
    lines.push(
      `   Extracted parameters: ${entries.length === 0 ? 'none' : entries.map(([name, v]) => `${name} = ${describeParamValue(v)}`).join('; ')}`,
    )
    const missing = candidate.missingRequired
    lines.push(
      `   Missing required parameters: ${
        missing.length === 0
          ? 'none'
          : missing
              .map(param => `${param.name} (${param.type}${param.description ? ` — ${param.description}` : ''})`)
              .join('; ')
      }`,
    )
    if (typeof candidate.sql === 'string') {
      lines.push('   Generated SQL (display only, NOT executed):')
      lines.push('   ```sql')
      for (const sqlLine of candidate.sql.split('\n')) lines.push(`   ${sqlLine}`)
      lines.push('   ```')
    } else if (Array.isArray(candidate.templateMissing) && candidate.templateMissing.length > 0) {
      lines.push(
        `   SQL not generated: missing template parameters: ${candidate.templateMissing.join(', ')}. Ask the user for them; do not write SQL yourself.`,
      )
    } else if (typeof candidate.templateError === 'string') {
      lines.push(`   SQL not generated: ${candidate.templateError}`)
    }
    if (typeof candidate.solution === 'string') {
      lines.push('   Solution / steps (display only, NOT executed):')
      for (const solutionLine of candidate.solution.split('\n')) lines.push(`   ${solutionLine}`)
    } else if (Array.isArray(candidate.solutionMissing) && candidate.solutionMissing.length > 0) {
      lines.push(
        `   Solution not rendered: missing parameters: ${candidate.solutionMissing.join(', ')}. Ask the user for them; do not invent a solution.`,
      )
    } else if (typeof candidate.solutionError === 'string') {
      lines.push(`   Solution not rendered: ${candidate.solutionError}`)
    }
  })
  lines.push(
    'Present only this validated result to the user, in the user\'s language. Reproduce any generated SQL and solution text exactly as returned; never write, rewrite, or complete SQL or solution steps yourself.',
  )
  return lines.join('\n')
}

function sceneCatalogLine(scene) {
  const params =
    scene.params.length === 0
      ? 'none'
      : scene.params
          .map(
            param =>
              `${param.name} (${param.type}, ${param.required ? 'required' : 'optional'})${
                param.description ? ` — ${param.description}` : ''
              }`,
          )
          .join('; ')
  return `- id: ${scene.id} | name: ${scene.name} | purpose: ${scene.purpose || '(not stated)'} | when to use: ${
    scene.whenToUse || '(not stated)'
  } | parameters: ${params}`
}

/**
 * Format a scene draft preview for the model to show the user before saving.
 * @param {object} scene validated scene from {@link validateSceneDraft}
 * @returns {string}
 */
export function formatSceneDraft(scene) {
  const lines = [
    'Proposed new scene (draft — NOT saved yet):',
    `Scene id: ${scene.id}`,
    `Scene name: ${scene.name}`,
    `What it does: ${scene.purpose}`,
    `When to choose it: ${scene.whenToUse}`,
    'Parameters:',
  ]
  if (scene.params.length === 0) lines.push('- none')
  for (const param of scene.params) {
    lines.push(
      `- ${param.name} (${param.type}, ${param.required ? 'required' : 'optional'})${param.description ? ` — ${param.description}` : ''}`,
    )
  }
  if (scene.template !== '') {
    lines.push('SQL template (display only):')
    lines.push('```sql')
    lines.push(scene.template)
    lines.push('```')
  }
  if (scene.solution !== '') {
    lines.push('Solution / steps (display only):')
    lines.push(scene.solution)
  }
  lines.push(
    'Show this draft to the user and ask whether to save it (they can edit it later on the plugin page). Call save_scene only after the user explicitly confirms. Do not call save_scene unconfirmed.',
  )
  return lines.join('\n')
}

function appendSceneDefinition(lines, scene) {
  lines.push(`Scene id: ${scene.id}`)
  lines.push(`Scene name: ${scene.name}`)
  lines.push(`What it does: ${scene.purpose}`)
  lines.push(`When to choose it: ${scene.whenToUse}`)
  lines.push('Parameters:')
  if (scene.params.length === 0) lines.push('- none')
  for (const param of scene.params) {
    lines.push(
      `- ${param.name} (${param.type}, ${param.required ? 'required' : 'optional'})${param.description ? ` — ${param.description}` : ''}`,
    )
  }
  if (scene.template !== '') {
    lines.push('SQL template (display only):')
    lines.push('```sql')
    lines.push(scene.template)
    lines.push('```')
  } else {
    lines.push('SQL template: (none)')
  }
  if (scene.solution !== '') {
    lines.push('Solution / steps (display only):')
    lines.push(scene.solution)
  } else {
    lines.push('Solution / steps: (none)')
  }
}

/**
 * Format the full current definition of one scene for the model.
 * @param {object} scene normalized scene
 * @returns {string}
 */
export function formatSceneDefinition(scene) {
  const lines = ['Current scene definition:']
  appendSceneDefinition(lines, scene)
  lines.push(
    'To change it, call propose_scene_update with sceneId and a changes object containing only the fields to modify. The scene id cannot be changed.',
  )
  return lines.join('\n')
}

/**
 * Format a proposed update to an existing scene for the model to show the user.
 * @param {object} scene the full updated scene
 * @param {string[]} changedFields names of the fields that change
 * @returns {string}
 */
export function formatSceneUpdatePreview(scene, changedFields) {
  const lines = [
    'Proposed update to existing scene (draft — NOT saved yet):',
    `Changed fields: ${changedFields.join(', ')}`,
  ]
  appendSceneDefinition(lines, scene)
  lines.push(
    'Show this update to the user and ask whether to save it. Call save_scene_update only after the user explicitly confirms. Do not call save_scene_update unconfirmed.',
  )
  return lines.join('\n')
}

/**
 * Build the fixed system-prompt section for the current scene catalog.
 * Returns an empty string only when disabled. When no scene is configured the
 * rules still explain how to propose a new scene.
 * @param {Array} rawScenes configured scenes
 * @param {{ enabled?: boolean }} [options]
 * @returns {string}
 */
export function buildPromptSection(rawScenes, options = {}) {
  if (options.enabled === false) return ''
  const scenes = normalizeScenes(rawScenes)
  const catalog = scenes.length === 0 ? '(no scenes configured yet)' : scenes.map(sceneCatalogLine).join('\n')

  const recognitionRules = scenes.length === 0
    ? [
        '- No scenes are configured yet. If the user describes an operation, you may draft a new scene with `propose_scene` as described under "Proposing a new scene".',
      ]
    : [
        '- Call `recognize_intent` once with your structured result: up to 3 candidate scenes ordered from most likely to least likely. Prefer the most specific scene.',
        '- Extract only parameter values the user explicitly stated. Never invent values or parameters, and never fill in missing values.',
        '- If no scene matches, call `recognize_intent` with an empty `candidates` array. Never force a match.',
        '- If the tool rejects the submission, read its error, correct the submission, and call the tool again.',
        '- Present only the result returned by the tool, in the user\'s language. Never present a rejected submission.',
        '- Reproduce any generated SQL and solution text exactly as the tool returned them. Never write, rewrite, or complete SQL or solution steps yourself, and do not invent them when the tool returned none.',
        '- Generated SQL and solution text are shown for review only and are never executed by this plugin. Do not claim that any SQL or operation was executed.',
        '- If the tool reports missing required parameters, missing template parameters, or missing solution parameters, ask the user to provide them instead of guessing.',
        '- When `recognize_intent` returns unrecognized, do not force a match. You may then propose a new scene as described under "Proposing a new scene".',
      ]

  return [
    '## Intent recognition (dsh-intent-recognition)',
    '',
    'The deployment provides a scene catalog for intent recognition. When the user describes an operation or request, determine whether it matches a configured scene below, then submit your analysis by calling the `recognize_intent` tool.',
    '',
    'Rules:',
    ...recognitionRules,
    '',
    'Proposing a new scene:',
    '- When recognition returns unrecognized, or the user explicitly asks to add a new scene, you may draft one from the user\'s description and call `propose_scene` with the scene id, name, purpose, when to use, parameter definitions, and optional SQL template and solution/steps text.',
    '- A proposed scene is a draft only. Show the draft returned by `propose_scene` to the user and ask whether to save it. Do not claim it is saved yet.',
    '- Call `save_scene` with the same draft only after the user explicitly confirms. The user also sees an approval dialog and can reject it.',
    '- If the user declines, or saving is rejected or cancelled, tell the user the scene was not saved. Do not retry automatically.',
    '- A saved scene is active immediately as a configured scene and can be edited later on the plugin page.',
    '- For SQL templates and solution text in a draft, use only parameters defined for that scene and the {{name}} placeholder syntax. Never include single quotes around SQL template placeholders.',
    '',
    'Adjusting an existing scene:',
    '- When the user asks to modify an existing scene (rename it, change purpose or when-to-use, add/remove/change parameters, or change its SQL template or solution text), first call `get_scene` if you need its current definition, then call `propose_scene_update` with the scene id and only the fields to change.',
    '- `changes.params`, when provided, replaces the complete parameter list; include all parameters that should remain.',
    '- The scene id cannot be changed. Do not edit a scene without showing the proposed update to the user and receiving explicit confirmation.',
    '- Call `save_scene_update` with the same update only after the user explicitly confirms. The user also sees an approval dialog and can reject it.',
    '- If the user declines, or saving is rejected or cancelled, tell the user the scene was not changed. Do not retry automatically.',
    '- A saved update is active immediately and can be further edited on the plugin page.',
    '',
    'Configured scenes:',
    catalog,
  ].join('\n')
}
