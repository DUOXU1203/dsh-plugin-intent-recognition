/**
 * Host half of dsh-plugin-intent-recognition.
 *
 * - Declares the volatile `enabled` and `scenes` config fields so the plugin
 *   page can read and save them through DSH's settings service.
 * - Adds a fixed recognition-rules section to the system prompt, generated
 *   from the current scene catalog on every assembly.
 * - Registers the `recognize_intent` tool; the model submits its structured
 *   analysis and this plugin validates it against the configured scenes.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { buildPromptSection, formatResult, normalizeScenes, validateSubmission } from './lib/core.js'

export const name = 'dsh-intent-recognition'
export const inject = ['tools', 'systemPrompt']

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
      'Submit your intent-recognition analysis for the user request against the configured scenes. Call once per request with up to 3 candidate scenes ordered most likely first; pass an empty candidates array when no scene matches. The tool validates scene ids, parameter names and types against the configuration, reports missing required parameters, and fills each scene\'s configured SQL template when all parameters the template references are present. Returned SQL is for display only and is never executed. A rejected submission returns an error you must correct.',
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

export function apply(ctx, config) {
  // This plugin ships its own configuration page; tell the settings service not
  // to also generate a generic schema form for it.
  ctx.inject(['settings'], (sctx) => {
    sctx.effect(
      () => sctx.settings.configure({ auto: false }, ctx.fiber),
      'dsh-intent-recognition: custom settings page policy',
    )
  })

  // Fixed recognition rules plus the live scene catalog. The text provider is
  // evaluated at every assembly; returning '' contributes nothing, which also
  // hides the rules while disabled or before any scene is configured.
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

  // The tool is visible only while the plugin is enabled and has scenes.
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
}
