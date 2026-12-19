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
  formatSceneDraft,
  normalizeScenes,
  validateSceneDraft,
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
})

function readVolatile(value, fallback) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    const resolved = value.get()
    return resolved === undefined ? fallback : resolved
  }
  return value === undefined ? fallback : value
}

function currentConfig(config) {
  return {
    enabled: readVolatile(config.enabled, true) !== false,
    scenes: normalizeScenes(readVolatile(config.scenes, [])),
  }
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

const sceneDraftOutputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['proposed'] },
    scene: {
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
    },
  },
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
  // the rules while the plugin is disabled.
  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'dsh-intent-recognition:rules',
        order: 950,
        interpolate: false,
        text: () => {
          const { enabled, scenes } = currentConfig(config)
          return buildPromptSection(scenes, { enabled })
        },
      }),
    'dsh-intent-recognition: system prompt section',
  )

  // Recognize intent while the plugin is enabled and at least one scene exists.
  const recognizeTool = createRecognizeTool(() => currentConfig(config))
  ctx.effect(
    () =>
      ctx.tools.register(recognizeTool, {
        when: () => {
          const { enabled, scenes } = currentConfig(config)
          return enabled && scenes.length > 0
        },
      }),
    'dsh-intent-recognition: recognize_intent tool',
  )

  // Scene creation tools are available whenever the plugin is enabled.
  const proposeTool = createProposeSceneTool(() => currentConfig(config))
  const saveTool = createSaveSceneTool(() => currentConfig(config), () => settingsService)
  ctx.effect(
    () => ctx.tools.register(proposeTool, { when: () => currentConfig(config).enabled }),
    'dsh-intent-recognition: propose_scene tool',
  )
  ctx.effect(
    () => ctx.tools.register(saveTool, { when: () => currentConfig(config).enabled }),
    'dsh-intent-recognition: save_scene tool',
  )

  // Require explicit user approval before save_scene writes configuration.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next()
    if (exec.name !== 'save_scene' || decision.kind !== 'allow') return decision
    const args = exec.arguments !== null && typeof exec.arguments === 'object' ? exec.arguments : {}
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
