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
  })
  lines.push(
    'Present only this validated result to the user, in the user\'s language. Reproduce any generated SQL exactly as returned; never write, rewrite, or complete SQL yourself.',
  )
  return lines.join('\n')
}

/**
 * Build the fixed system-prompt section for the current scene catalog.
 * Returns an empty string when disabled or when no scene is configured.
 * @param {Array} rawScenes configured scenes
 * @param {{ enabled?: boolean }} [options]
 * @returns {string}
 */
export function buildPromptSection(rawScenes, options = {}) {
  if (options.enabled === false) return ''
  const scenes = normalizeScenes(rawScenes)
  if (scenes.length === 0) return ''

  const catalog = scenes
    .map(scene => {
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
    })
    .join('\n')

  return [
    '## Intent recognition (dsh-intent-recognition)',
    '',
    'The deployment provides a scene catalog for intent recognition. When the user describes an operation or request, determine whether it matches a configured scene below, then submit your analysis by calling the `recognize_intent` tool.',
    '',
    'Rules:',
    '- Call `recognize_intent` once with your structured result: up to 3 candidate scenes ordered from most likely to least likely. Prefer the most specific scene.',
    '- Extract only parameter values the user explicitly stated. Never invent values or parameters, and never fill in missing values.',
    '- If no scene matches, call `recognize_intent` with an empty `candidates` array. Never force a match.',
    '- If the tool rejects the submission, read its error, correct the submission, and call the tool again.',
    '- Present only the result returned by the tool, in the user\'s language. Never present a rejected submission.',
    '- Reproduce any generated SQL exactly as the tool returned it. Never write, rewrite, or complete SQL yourself, and do not invent SQL when the tool returned none.',
    '- Generated SQL is shown for review only and is never executed by this plugin. Do not claim that any SQL or operation was executed.',
    '- If the tool reports missing required parameters or missing template parameters, ask the user to provide them instead of guessing.',
    '',
    'Configured scenes:',
    catalog,
  ].join('\n')
}
