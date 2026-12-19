/**
 * Host half of dsh-plugin-intent-recognition.
 *
 * - Declares the volatile `enabled` and `scenes` config fields so the plugin
 *   page can read and save them through DSH's settings service.
 * - Adds a fixed recognition-rules section to the system prompt, generated
 *   from the current scene catalog on every assembly.
 * - Registers `recognize_intent` (submit model analysis; validate it and fill
 *   the scene's optional SQL template / solution text for display only),
 *   `propose_scene` (validate a new-scene draft with no side effects), and
 *   `save_scene` (save a confirmed draft after the user approves it in DSH's
 *   tool approval dialog).
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import {
  buildPromptSection,
  formatResult,
  formatSceneDefinition,
  formatSceneDraft,
  formatSceneUpdatePreview,
  normalizeScenes,
  validateSceneDraft,
  validateSceneUpdate,
  validateSubmission,
} from './lib/core.js'

export const name = 'dsh-intent-recognition'
export const inject = ['tools', 'systemPrompt']

const ROW_ID = 'dsh-intent-recognition'

const ParamSchema = z.object({
  name: z.string().required(),
  type: z.union(['string', 'number', 'boolean']).default('string'),
  required: z.boolean().default(false),
  description: z.string().default(''),
})

const SceneSchema = z.object({
  id: z.string().required(),
  name: z.string().required(),
  purpose: z.string().default(''),
  whenToUse: z.string().default(''),
  params: z.array(ParamSchema).default([]),
  template: z.string().default(''),
  solution: z.string().default(''),
})

// Volatile fields are handed to apply() as live references and persist in the
// user's profile when edited through the settings form, without remounting.
export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  scenes: z.array(SceneSchema).default([]).volatile(),
  // Session ids where /intent off disabled the plugin; persisted per profile.
  disabledSessions: z.array(z.string()).default([]).volatile(),
})

function readVolatile(value, fallback) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    const resolved = value.get()
    return resolved === undefined ? fallback : resolved
  }
  return value === undefined ? fallback : value
}

function currentConfig(config) {
  const disabled = readVolatile(config.disabledSessions, [])
  return {
    enabled: readVolatile(config.enabled, true) !== false,
    scenes: normalizeScenes(readVolatile(config.scenes, [])),
    disabledSessions: Array.isArray(disabled) ? disabled.filter(id => typeof id === 'string' && id !== '') : [],
  }
}

function sessionIdOf(agent) {
  if (agent === null || typeof agent !== 'object') return ''
  const id = agent.id !== undefined ? agent.id : agent.session !== null && typeof agent.session === 'object' ? agent.session.id : undefined
  return typeof id === 'string' ? id : ''
}

function sessionDisabled(config, agent) {
  const id = sessionIdOf(agent)
  return id !== '' && currentConfig(config).disabledSessions.includes(id)
}

function createRecognizeTool(getConfig) {
  return defineTool({
    name: 'recognize_intent',
    description:
      'Submit your intent-recognition analysis for the user request against the configured scenes. Call once per request with up to 3 candidate scenes ordered most likely first; pass an empty candidates array when no scene matches. The tool validates scene ids, parameter names and types against the configuration, reports missing required parameters, and fills each scene\'s configured SQL template and solution text when all parameters they reference are present. Returned SQL and solution text are for display only and are never executed. A rejected submission returns an error you must correct.',
    parameters: {
      candidates: {
        type: 'array',
        required: true,
        description:
          'Candidate scenes ordered from most likely to least likely, at most 3. Pass an empty array when no configured scene matches.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            sceneId: {
              type: 'string',
              required: true,
              description: 'Exact id of a configured scene.',
            },
            reason: {
              type: 'string',
              required: true,
              description: 'One short sentence explaining why this scene fits the request.',
            },
            params: {
              type: 'object',
              additionalProperties: true,
              description:
                'Parameter values the user explicitly stated, as a name-to-value object using only parameters defined for the scene. Omit values that were not stated.',
            },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['recognized', 'unrecognized'] },
          scenesConfigured: { type: 'integer' },
          message: { type: 'string' },
          candidates: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                sceneId: { type: 'string' },
                sceneName: { type: 'string' },
                reason: { type: 'string' },
                params: { type: 'object', additionalProperties: true },
                sql: { type: 'string' },
                templateMissing: { type: 'array', items: { type: 'string' } },
                templateError: { type: 'string' },
                solution: { type: 'string' },
                solutionMissing: { type: 'array', items: { type: 'string' } },
                solutionError: { type: 'string' },
                missingRequired: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      name: { type: 'string' },
                      type: { type: 'string' },
                      description: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: formatResult(value) }]
      },
    },
    async execute(args) {
      const { scenes } = getConfig()
      const result = validateSubmission(scenes, args)
      if (!result.ok) {
        throw new Error(`Intent recognition submission rejected: ${result.errors.join(' ')}`)
      }
      return result.value
    },
  })
}

function sceneDraftParameters() {
  const placeholderHint =
    'Optional. Use {{parameterName}} placeholders that reference parameters defined for this scene.'
  return {
    id: {
      type: 'string',
      required: true,
      description: 'Unique scene id: letters, digits, underscore, dot, and hyphen only, no spaces; must not match an existing scene.',
    },
    name: {
      type: 'string',
      required: true,
      description: 'Short display name of the scene.',
    },
    purpose: {
      type: 'string',
      required: true,
      description: 'What this scene does.',
    },
    whenToUse: {
      type: 'string',
      required: true,
      description: 'Under what conditions this scene should be chosen.',
    },
    params: {
      type: 'array',
      required: true,
      description: 'Core parameters the scene needs, as parameter definitions.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true, description: 'Parameter name, no spaces.' },
          type: { type: 'string', required: true, enum: ['string', 'number', 'boolean'], description: 'Parameter value type.' },
          required: { type: 'boolean', required: true, description: 'Whether the parameter is required.' },
          description: { type: 'string', description: 'What the parameter means.' },
        },
      },
    },
    template: {
      type: 'string',
      description: `${placeholderHint} SQL template for this scene; never wrap placeholders in single quotes. Shown for review only, never executed.`,
    },
    solution: {
      type: 'string',
      description: `${placeholderHint} Solution or operation steps text for this scene; values are substituted as plain text. Shown for review only.`,
    },
  }
}

const sceneObjectOutputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    purpose: { type: 'string' },
    whenToUse: { type: 'string' },
    params: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          type: { type: 'string' },
          required: { type: 'boolean' },
          description: { type: 'string' },
        },
      },
    },
    template: { type: 'string' },
    solution: { type: 'string' },
  },
}

const sceneDraftOutputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['proposed'] },
    scene: sceneObjectOutputSchema,
  },
}

function sceneUpdateParameters() {
  const placeholderHint =
    'Optional. Use {{parameterName}} placeholders that reference parameters defined for the resulting scene.'
  return {
    sceneId: {
      type: 'string',
      required: true,
      description: 'Exact id of the existing scene to update. The scene id cannot be changed.',
    },
    changes: {
      type: 'object',
      required: true,
      additionalProperties: false,
      description: 'Only the fields to modify; omitted fields keep their current value.',
      properties: {
        name: { type: 'string', description: 'New scene name.' },
        purpose: { type: 'string', description: 'New description of what the scene does.' },
        whenToUse: { type: 'string', description: 'New condition for choosing the scene.' },
        params: {
          type: 'array',
          description: 'Complete replacement parameter list; include every parameter that should remain.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              name: { type: 'string', required: true, description: 'Parameter name, no spaces.' },
              type: { type: 'string', required: true, enum: ['string', 'number', 'boolean'], description: 'Parameter value type.' },
              required: { type: 'boolean', required: true, description: 'Whether the parameter is required.' },
              description: { type: 'string', description: 'What the parameter means.' },
            },
          },
        },
        template: {
          type: 'string',
          description: `${placeholderHint} New SQL template; never wrap placeholders in single quotes. Shown for review only, never executed.`,
        },
        solution: {
          type: 'string',
          description: `${placeholderHint} New solution or operation steps text; values are substituted as plain text. Shown for review only.`,
        },
      },
    },
  }
}

function createGetSceneTool(getConfig) {
  return defineTool({
    name: 'get_scene',
    description:
      'Read the full current definition of one configured intent-recognition scene by id, including its parameters, SQL template, and solution text. Use before proposing an update when you need current values.',
    parameters: {
      sceneId: { type: 'string', required: true, description: 'Exact id of the configured scene to read.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['found'] },
          scene: sceneObjectOutputSchema,
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: formatSceneDefinition(value.scene) }]
      },
    },
    async execute(args) {
      const sceneId = typeof args.sceneId === 'string' ? args.sceneId.trim() : ''
      const { scenes } = getConfig()
      const scene = scenes.find(item => item.id === sceneId)
      if (scene === undefined) {
        const ids = scenes.map(item => item.id).join(', ') || '(none)'
        throw new Error(`Scene "${sceneId}" not found. Existing scene ids: ${ids}.`)
      }
      return { status: 'found', scene }
    },
  })
}

function createProposeSceneUpdateTool(getConfig) {
  return defineTool({
    name: 'propose_scene_update',
    description:
      'Validate a proposed modification to an existing intent-recognition scene without saving anything. Pass the scene id and only the fields to change. Show the returned updated scene to the user and ask whether to save it; call save_scene_update only after explicit confirmation.',
    parameters: sceneUpdateParameters(),
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['proposed'] },
          scene: sceneObjectOutputSchema,
          changedFields: { type: 'array', items: { type: 'string' } },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: formatSceneUpdatePreview(value.scene, value.changedFields) }]
      },
    },
    async execute(args) {
      const { scenes } = getConfig()
      const result = validateSceneUpdate(args, scenes)
      if (!result.ok) {
        throw new Error(`Scene update draft rejected: ${result.errors.join(' ')}`)
      }
      return { status: 'proposed', scene: result.value.scene, changedFields: result.value.changedFields }
    },
  })
}

function createSaveSceneUpdateTool(getConfig, getSettings) {
  return defineTool({
    name: 'save_scene_update',
    description:
      'Save a modification to an existing intent-recognition scene after the user has explicitly confirmed the update returned by propose_scene_update. The user also sees an approval dialog; the updated scene is active immediately when approved.',
    parameters: sceneUpdateParameters(),
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['saved'] },
          sceneId: { type: 'string' },
          sceneName: { type: 'string' },
          changedFields: { type: 'array', items: { type: 'string' } },
          scenesCount: { type: 'integer' },
        },
      },
      render(_args, value) {
        return [{
          type: 'text',
          text: `Scene updated and active immediately: ${value.sceneName} (${value.sceneId}). Changed fields: ${value.changedFields.join(', ')}. Total configured scenes: ${value.scenesCount}.`,
        }]
      },
    },
    async execute(args) {
      const { scenes } = getConfig()
      const result = validateSceneUpdate(args, scenes)
      if (!result.ok) {
        throw new Error(`Scene not updated: ${result.errors.join(' ')}`)
      }
      const settings = getSettings()
      if (settings === null || settings === undefined) {
        throw new Error('Scene not updated: the settings service is unavailable in this profile.')
      }
      const updated = result.value.scene
      const nextScenes = scenes.map(scene => scene.id === updated.id ? updated : scene)
      try {
        await settings.mutate(ROW_ID, [{ op: 'set', path: ['scenes'], value: nextScenes }])
      } catch (error) {
        const detail = error && typeof error.message === 'string' ? error.message : String(error)
        throw new Error(`Scene not updated: ${detail}`)
      }
      return {
        status: 'saved',
        sceneId: updated.id,
        sceneName: updated.name,
        changedFields: result.value.changedFields,
        scenesCount: nextScenes.length,
      }
    },
  })
}

function createProposeSceneTool(getConfig) {
  return defineTool({
    name: 'propose_scene',
    description:
      'Validate a draft for a new intent-recognition scene without saving anything. Call this when recognition returns unrecognized or the user asks to add a scene. Show the returned draft to the user and ask whether to save it; call save_scene only after explicit confirmation.',
    parameters: sceneDraftParameters(),
    output: {
      schema: sceneDraftOutputSchema,
      render(_args, value) {
        return [{ type: 'text', text: formatSceneDraft(value.scene) }]
      },
    },
    async execute(args) {
      const { scenes } = getConfig()
      const result = validateSceneDraft(args, scenes)
      if (!result.ok) {
        throw new Error(`Scene draft rejected: ${result.errors.join(' ')}`)
      }
      return { status: 'proposed', scene: result.value }
    },
  })
}

function createSaveSceneTool(getConfig, getSettings) {
  return defineTool({
    name: 'save_scene',
    description:
      'Save a new intent-recognition scene after the user has explicitly confirmed the draft returned by propose_scene. The user also sees an approval dialog; the scene becomes active immediately when approved.',
    parameters: sceneDraftParameters(),
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['saved'] },
          sceneId: { type: 'string' },
          sceneName: { type: 'string' },
          scenesCount: { type: 'integer' },
        },
      },
      render(_args, value) {
        return [{
          type: 'text',
          text: `Scene saved and active immediately: ${value.sceneName} (${value.sceneId}). Total configured scenes: ${value.scenesCount}.`,
        }]
      },
    },
    async execute(args) {
      const { scenes } = getConfig()
      const result = validateSceneDraft(args, scenes)
      if (!result.ok) {
        throw new Error(`Scene not saved: ${result.errors.join(' ')}`)
      }
      const settings = getSettings()
      if (settings === null || settings === undefined) {
        throw new Error('Scene not saved: the settings service is unavailable in this profile.')
      }
      const nextScenes = [...scenes, result.value]
      try {
        await settings.mutate(ROW_ID, [{ op: 'set', path: ['scenes'], value: nextScenes }])
      } catch (error) {
        const detail = error && typeof error.message === 'string' ? error.message : String(error)
        throw new Error(`Scene not saved: ${detail}`)
      }
      return {
        status: 'saved',
        sceneId: result.value.id,
        sceneName: result.value.name,
        scenesCount: nextScenes.length,
      }
    },
  })
}

export function apply(ctx, config) {
  let settingsService = null

  // This plugin ships its own configuration page; tell the settings service not
  // to also generate a generic schema form for it. Keep the service reference
  // for save_scene writes (through the same validated settings document).
  ctx.inject(['settings'], (sctx) => {
    settingsService = sctx.settings
    sctx.effect(
      () => () => {
        if (settingsService === sctx.settings) settingsService = null
      },
      'dsh-intent-recognition: settings reference',
    )
    sctx.effect(
      () => sctx.settings.configure({ auto: false }, ctx.fiber),
      'dsh-intent-recognition: custom settings page policy',
    )
  })

  // Fixed recognition rules plus the live scene catalog. The text provider is
  // evaluated at every assembly; returning '' contributes nothing, which hides
  // the rules while the plugin is disabled or for a session turned off by
  // /intent off.
  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'dsh-intent-recognition:rules',
        order: 950,
        interpolate: false,
        text: context => {
          const { enabled, scenes } = currentConfig(config)
          if (!enabled) return ''
          if (context && context.agent && sessionDisabled(config, context.agent)) return ''
          return buildPromptSection(scenes, { enabled })
        },
      }),
    'dsh-intent-recognition: system prompt section',
  )

  // Recognize intent while the plugin is enabled, this session is not turned
  // off, and at least one scene exists.
  const recognizeTool = createRecognizeTool(() => currentConfig(config))
  ctx.effect(
    () =>
      ctx.tools.register(recognizeTool, {
        when: ({ agent } = {}) => {
          const { enabled, scenes } = currentConfig(config)
          if (!enabled || sessionDisabled(config, agent)) return false
          return scenes.length > 0
        },
      }),
    'dsh-intent-recognition: recognize_intent tool',
  )

  // Scene creation tools are available whenever the plugin is enabled and the
  // session is not turned off.
  const proposeTool = createProposeSceneTool(() => currentConfig(config))
  const saveTool = createSaveSceneTool(() => currentConfig(config), () => settingsService)
  ctx.effect(
    () => ctx.tools.register(proposeTool, {
      when: ({ agent } = {}) => currentConfig(config).enabled && !sessionDisabled(config, agent),
    }),
    'dsh-intent-recognition: propose_scene tool',
  )
  ctx.effect(
    () => ctx.tools.register(saveTool, {
      when: ({ agent } = {}) => currentConfig(config).enabled && !sessionDisabled(config, agent),
    }),
    'dsh-intent-recognition: save_scene tool',
  )

  // Scene update tools: read one scene, propose a modification, save it after
  // explicit confirmation and approval.
  const getSceneTool = createGetSceneTool(() => currentConfig(config))
  const proposeSceneUpdateTool = createProposeSceneUpdateTool(() => currentConfig(config))
  const saveSceneUpdateTool = createSaveSceneUpdateTool(() => currentConfig(config), () => settingsService)
  const sceneToolWhen = ({ agent } = {}) => currentConfig(config).enabled && !sessionDisabled(config, agent)
  ctx.effect(
    () => ctx.tools.register(getSceneTool, { when: sceneToolWhen }),
    'dsh-intent-recognition: get_scene tool',
  )
  ctx.effect(
    () => ctx.tools.register(proposeSceneUpdateTool, { when: sceneToolWhen }),
    'dsh-intent-recognition: propose_scene_update tool',
  )
  ctx.effect(
    () => ctx.tools.register(saveSceneUpdateTool, { when: sceneToolWhen }),
    'dsh-intent-recognition: save_scene_update tool',
  )

  // /intent [on|off|status] toggles the plugin for the receiving session only.
  ctx.inject(['commands'], (commandCtx) => {
    commandCtx.effect(
      () => commandCtx.commands.register({
        name: 'intent',
        description: 'Turn intent recognition on or off for this session',
        input: { hint: '[on|off|status]' },
        handler: async ({ agent, rawInput }) => {
          const sessionId = sessionIdOf(agent)
          if (sessionId === '') {
            return { kind: 'error', text: '无法确定当前会话 ID，意图识别设置未更改。' }
          }
          const action = typeof rawInput === 'string' ? rawInput.trim().toLowerCase() : ''
          const { enabled, disabledSessions } = currentConfig(config)
          const isDisabled = disabledSessions.includes(sessionId)
          if (action === '' || action === 'status') {
            return {
              kind: 'success',
              text: `意图识别：全局${enabled ? '已开启' : '已关闭'}；本会话${isDisabled ? '已关闭' : '已开启'}。使用 /intent off 或 /intent on 仅切换本会话（Intent recognition ${enabled ? 'enabled' : 'disabled'} globally; ${isDisabled ? 'disabled' : 'enabled'} for this session).`,
            }
          }
          if (action !== 'on' && action !== 'off') {
            return { kind: 'error', text: `用法：/intent [on|off|status]（收到 "${rawInput.trim()}"）` }
          }
          const wantDisabled = action === 'off'
          if (isDisabled === wantDisabled) {
            return {
              kind: 'success',
              text: wantDisabled ? '意图识别在本会话已经是关闭状态。' : '意图识别在本会话已经是开启状态。',
            }
          }
          const settings = settingsService
          if (settings === null || settings === undefined) {
            return { kind: 'error', text: '无法保存会话开关：当前 profile 的设置服务不可用。' }
          }
          const next = wantDisabled
            ? [...disabledSessions, sessionId]
            : disabledSessions.filter(id => id !== sessionId)
          try {
            await settings.mutate(ROW_ID, [{ op: 'set', path: ['disabledSessions'], value: next }])
          } catch (error) {
            const detail = error && typeof error.message === 'string' ? error.message : String(error)
            return { kind: 'error', text: `无法保存会话开关：${detail}` }
          }
          return {
            kind: 'success',
            text: wantDisabled
              ? '意图识别已在本会话关闭，其它会话不受影响。恢复请执行 /intent on。'
              : '意图识别已在本会话重新开启。',
          }
        },
      }),
      'dsh-intent-recognition: /intent command',
    )
  })

  // Require explicit user approval before save_scene / save_scene_update write configuration.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next()
    if ((exec.name !== 'save_scene' && exec.name !== 'save_scene_update') || decision.kind !== 'allow') return decision
    const args = exec.arguments !== null && typeof exec.arguments === 'object' ? exec.arguments : {}
    if (exec.name === 'save_scene_update') {
      const sceneId = typeof args.sceneId === 'string' ? args.sceneId.trim() : 'scene'
      const fields = args.changes !== null && typeof args.changes === 'object' ? Object.keys(args.changes).join(', ') : ''
      return {
        kind: 'ask',
        reason: `Update intent-recognition scene "${sceneId}"${fields ? ` (fields: ${fields})` : ''} in this profile's configuration`,
        displayReason: {
          en: `Save changes to scene "${sceneId}"${fields ? ` (${fields})` : ''} in intent recognition configuration?`,
          zh: `将场景“${sceneId}”的修改${fields ? `（${fields}）` : ''}保存到意图识别配置？`,
        },
      }
    }
    const sceneId = typeof args.id === 'string' ? args.id.trim() : ''
    const sceneName = typeof args.name === 'string' ? args.name.trim() : ''
    const label = sceneName !== '' && sceneId !== '' ? `${sceneName} (${sceneId})` : sceneName || sceneId || 'scene'
    return {
      kind: 'ask',
      reason: `Save a new intent-recognition scene "${sceneId || sceneName || 'scene'}" into this profile's configuration`,
      displayReason: {
        en: `Save new scene "${label}" to intent recognition configuration?`,
        zh: `将新场景“${label}”保存到意图识别配置？`,
      },
    }
  })
}
