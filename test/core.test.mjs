import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  MAX_CANDIDATES,
  buildPromptSection,
  formatResult,
  normalizeScenes,
  validateSubmission,
} from '../lib/core.js'

const SCENES = [
  {
    id: 'bind_contract_credit',
    name: 'Bind contract to credit limit',
    purpose: 'Bind an existing contract to a credit limit.',
    whenToUse: 'When the user asks to bind a contract to a credit limit.',
    params: [
      { name: 'contractNo', type: 'string', required: true, description: 'Contract number' },
      { name: 'creditNo', type: 'string', required: true, description: 'Credit limit number' },
      { name: 'note', type: 'string', required: false, description: '' },
    ],
  },
  {
    id: 'create_credit_limit',
    name: 'Create credit limit',
    purpose: 'Create a credit limit.',
    whenToUse: 'When the user asks to create a credit limit.',
    params: [
      { name: 'customerName', type: 'string', required: true, description: '' },
      { name: 'amount', type: 'number', required: true, description: '' },
      { name: 'urgent', type: 'boolean', required: false, description: '' },
    ],
  },
]

test('normalizeScenes trims, drops invalid entries and duplicate params', () => {
  const scenes = normalizeScenes([
    null,
    { id: '  a ', name: ' A ', purpose: ' p ', whenToUse: ' w ', params: [{ name: 'x' }, { name: 'x' }, { name: '  ' }, { name: 'y', type: 'weird', required: true }] },
    { id: '', name: 'nameless' },
    { id: 'no-name', name: '   ' },
  ])
  assert.equal(scenes.length, 1)
  assert.deepEqual(scenes[0], {
    id: 'a',
    name: 'A',
    purpose: 'p',
    whenToUse: 'w',
    params: [
      { name: 'x', type: 'string', required: false, description: '' },
      { name: 'y', type: 'string', required: true, description: '' },
    ],
  })
})

test('exact match extracts params and reports missing required fields', () => {
  const result = validateSubmission(SCENES, {
    candidates: [{ sceneId: 'bind_contract_credit', reason: 'User asks to bind.', params: { contractNo: ' CON-001 ' } }],
  })
  assert.equal(result.ok, true)
  assert.equal(result.value.status, 'recognized')
  assert.equal(result.value.scenesConfigured, 2)
  assert.deepEqual(result.value.candidates[0], {
    sceneId: 'bind_contract_credit',
    sceneName: 'Bind contract to credit limit',
    reason: 'User asks to bind.',
    params: { contractNo: 'CON-001' },
    missingRequired: [{ name: 'creditNo', type: 'string', description: 'Credit limit number' }],
  })
})

test('empty-string and null values count as not provided', () => {
  const result = validateSubmission(SCENES, {
    candidates: [{ sceneId: 'bind_contract_credit', reason: 'r', params: { contractNo: '  ', creditNo: null, note: '' } }],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.candidates[0].params, {})
  assert.deepEqual(result.value.candidates[0].missingRequired.map(p => p.name), ['contractNo', 'creditNo'])
})

test('multiple candidates are kept in submitted order', () => {
  const result = validateSubmission(SCENES, {
    candidates: [
      { sceneId: 'create_credit_limit', reason: 'Most likely', params: { customerName: 'Acme', amount: 100 } },
      { sceneId: 'bind_contract_credit', reason: 'Less likely', params: {} },
    ],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.candidates.map(c => c.sceneId), ['create_credit_limit', 'bind_contract_credit'])
  assert.deepEqual(result.value.candidates[0].missingRequired, [])
})

test('empty candidates is a valid unrecognized result', () => {
  const result = validateSubmission(SCENES, { candidates: [] })
  assert.equal(result.ok, true)
  assert.equal(result.value.status, 'unrecognized')
  assert.equal(result.value.candidates.length, 0)
  assert.match(result.value.message, /No configured scene/)
  assert.match(formatResult(result.value), /unrecognized/)
})

test('more than MAX_CANDIDATES is rejected', () => {
  const many = Array.from({ length: MAX_CANDIDATES + 1 }, (_v, i) => ({
    sceneId: 'bind_contract_credit',
    reason: `r${i}`,
    params: {},
  }))
  const result = validateSubmission(SCENES, { candidates: many })
  assert.equal(result.ok, false)
  assert.match(result.errors.join(' '), /Too many candidates/)
})

test('unknown scene id is rejected and lists configured ids', () => {
  const result = validateSubmission(SCENES, { candidates: [{ sceneId: 'nope', reason: 'r', params: {} }] })
  assert.equal(result.ok, false)
  assert.match(result.errors.join(' '), /not a configured scene/)
  assert.match(result.errors.join(' '), /bind_contract_credit/)
})

test('duplicate candidate scene ids are rejected', () => {
  const result = validateSubmission(SCENES, {
    candidates: [
      { sceneId: 'bind_contract_credit', reason: 'a', params: {} },
      { sceneId: 'bind_contract_credit', reason: 'b', params: {} },
    ],
  })
  assert.equal(result.ok, false)
  assert.match(result.errors.join(' '), /duplicated/)
})

test('fabricated parameters are rejected', () => {
  const result = validateSubmission(SCENES, {
    candidates: [{ sceneId: 'bind_contract_credit', reason: 'r', params: { contractNo: 'CON-1', invented: 'x' } }],
  })
  assert.equal(result.ok, false)
  assert.match(result.errors.join(' '), /not a defined parameter/)
  assert.match(result.errors.join(' '), /Do not invent parameters/)
})

test('parameter type mismatches are rejected', () => {
  const numberAsString = validateSubmission(SCENES, {
    candidates: [{ sceneId: 'create_credit_limit', reason: 'r', params: { customerName: 'Acme', amount: '100' } }],
  })
  assert.equal(numberAsString.ok, false)
  assert.match(numberAsString.errors.join(' '), /must be of type number, got string/)

  const badBoolean = validateSubmission(SCENES, {
    candidates: [{ sceneId: 'create_credit_limit', reason: 'r', params: { customerName: 'Acme', amount: 1, urgent: 'yes' } }],
  })
  assert.equal(badBoolean.ok, false)
  assert.match(badBoolean.errors.join(' '), /must be of type boolean/)

  const okBoolean = validateSubmission(SCENES, {
    candidates: [{ sceneId: 'create_credit_limit', reason: 'r', params: { customerName: 'Acme', amount: 1, urgent: true } }],
  })
  assert.equal(okBoolean.ok, true)
  assert.equal(okBoolean.value.candidates[0].params.urgent, true)
})

test('malformed submissions are rejected', () => {
  assert.equal(validateSubmission(SCENES, null).ok, false)
  assert.equal(validateSubmission(SCENES, {}).ok, false)
  assert.equal(validateSubmission(SCENES, { candidates: [{ sceneId: 'bind_contract_credit', reason: '', params: {} }] }).ok, false)
  assert.equal(validateSubmission(SCENES, { candidates: [{ sceneId: 'bind_contract_credit', reason: 'r', params: [] }] }).ok, false)
  assert.equal(validateSubmission([], { candidates: [] }).ok, false)
})

test('prompt section includes rules and scene catalog, and is empty when disabled or without scenes', () => {
  const prompt = buildPromptSection(SCENES, { enabled: true })
  assert.match(prompt, /recognize_intent/)
  assert.match(prompt, /id: bind_contract_credit/)
  assert.match(prompt, /contractNo \(string, required\) — Contract number/)
  assert.match(prompt, /amount \(number, required\)/)
  assert.match(prompt, /Never force a match/)
  assert.equal(buildPromptSection(SCENES, { enabled: false }), '')
  assert.equal(buildPromptSection([], { enabled: true }), '')
})

test('formatResult renders recognized candidates with params and missing fields', () => {
  const result = validateSubmission(SCENES, {
    candidates: [{ sceneId: 'bind_contract_credit', reason: 'User asks to bind.', params: { contractNo: 'CON-001' } }],
  })
  const rendered = formatResult(result.value)
  assert.match(rendered, /Status: recognized/)
  assert.match(rendered, /contractNo = "CON-001"/)
  assert.match(rendered, /Missing required parameters: creditNo \(string — Credit limit number\)/)
})

test('example preset file and client-embedded preset agree on scene ids', async () => {
  const preset = JSON.parse(await readFile(new URL('../presets/example-scenes.json', import.meta.url), 'utf8'))
  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.ok(preset.scenes.length >= 2)
  for (const scene of preset.scenes) {
    assert.ok(client.includes(`id: '${scene.id}'`), `client.js should embed preset scene ${scene.id}`)
  }
})
