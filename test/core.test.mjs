import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  MAX_CANDIDATES,
  buildPromptSection,
  formatResult,
  formatSceneDefinition,
  formatSceneDraft,
  formatSceneUpdatePreview,
  normalizeScenes,
  renderSolutionTemplate,
  renderSqlTemplate,
  sqlLiteral,
  templatePlaceholders,
  validateSceneDraft,
  validateSceneUpdate,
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
    template: '',
    solution: '',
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

test('prompt section includes rules and scene catalog, and is empty when disabled', () => {
  const prompt = buildPromptSection(SCENES, { enabled: true })
  assert.match(prompt, /recognize_intent/)
  assert.match(prompt, /id: bind_contract_credit/)
  assert.match(prompt, /contractNo \(string, required\) — Contract number/)
  assert.match(prompt, /amount \(number, required\)/)
  assert.match(prompt, /Never force a match/)
  assert.equal(buildPromptSection(SCENES, { enabled: false }), '')
  assert.match(buildPromptSection([], { enabled: true }), /no scenes configured yet/)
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

const TEMPLATED_SCENES = [
  {
    id: 'bind_contract_credit',
    name: 'Bind contract to credit limit',
    purpose: 'Bind.',
    whenToUse: 'Bind.',
    params: [
      { name: 'contractNo', type: 'string', required: true, description: '' },
      { name: 'creditNo', type: 'string', required: true, description: '' },
      { name: 'amount', type: 'number', required: false, description: '' },
      { name: 'urgent', type: 'boolean', required: false, description: '' },
    ],
    template: "UPDATE credit_limit SET contract_no = {{contractNo}}, amount = {{amount}}, urgent = {{urgent}} WHERE credit_no = {{creditNo}}",
    solution: '1. Check contract {{contractNo}} exists.\n2. Bind it to credit limit {{creditNo}} for amount {{amount}} (urgent={{urgent}}).',
  },
  {
    id: 'note_only',
    name: 'No template',
    purpose: 'Recognition only.',
    whenToUse: 'When no SQL is wanted.',
    params: [{ name: 'text', type: 'string', required: true, description: '' }],
    template: '',
  },
]

test('templatePlaceholders lists unique names in order', () => {
  assert.deepEqual(templatePlaceholders('a {{ x }} b {{y}} c {{ x }}'), ['x', 'y'])
  assert.deepEqual(templatePlaceholders(''), [])
})

test('sqlLiteral quotes strings, escapes single quotes, and renders numbers and booleans', () => {
  assert.equal(sqlLiteral('string', "O'Brien"), "'O''Brien'")
  assert.equal(sqlLiteral('string', 'CON-001'), "'CON-001'")
  assert.equal(sqlLiteral('number', 123.5), '123.5')
  assert.equal(sqlLiteral('boolean', true), 'TRUE')
  assert.equal(sqlLiteral('boolean', false), 'FALSE')
})

test('renderSqlTemplate fills all placeholders when values are present', () => {
  const scene = normalizeScenes(TEMPLATED_SCENES)[0]
  const rendered = renderSqlTemplate(scene.template, scene, {
    contractNo: "CON'1",
    creditNo: 'CRE-1',
    amount: 500,
    urgent: true,
  })
  assert.equal(rendered.error, undefined)
  assert.deepEqual(rendered.missing, [])
  assert.equal(
    rendered.sql,
    "UPDATE credit_limit SET contract_no = 'CON''1', amount = 500, urgent = TRUE WHERE credit_no = 'CRE-1'",
  )
})

test('renderSqlTemplate reports missing referenced parameters and generates no SQL', () => {
  const scene = normalizeScenes(TEMPLATED_SCENES)[0]
  const rendered = renderSqlTemplate(scene.template, scene, { contractNo: 'CON-1' })
  assert.equal(rendered.sql, undefined)
  assert.deepEqual(rendered.missing, ['amount', 'urgent', 'creditNo'])
})

test('renderSqlTemplate reports placeholders not defined by the scene', () => {
  const scene = normalizeScenes(TEMPLATED_SCENES)[0]
  const rendered = renderSqlTemplate('SELECT {{contractNo}}, {{missing}}', scene, { contractNo: 'CON-1' })
  assert.equal(rendered.sql, undefined)
  assert.match(rendered.error, /undefined parameter\(s\): missing/)
})

test('validateSubmission adds sql when template params are complete and templateMissing when not', () => {
  const complete = validateSubmission(TEMPLATED_SCENES, {
    candidates: [{
      sceneId: 'bind_contract_credit',
      reason: 'Bind.',
      params: { contractNo: 'CON-1', creditNo: 'CRE-1', amount: 100, urgent: false },
    }],
  })
  assert.equal(complete.ok, true)
  const candidate = complete.value.candidates[0]
  assert.equal(candidate.sql, "UPDATE credit_limit SET contract_no = 'CON-1', amount = 100, urgent = FALSE WHERE credit_no = 'CRE-1'")
  assert.equal(candidate.templateMissing, undefined)

  const incomplete = validateSubmission(TEMPLATED_SCENES, {
    candidates: [{ sceneId: 'bind_contract_credit', reason: 'Bind.', params: { contractNo: 'CON-1' } }],
  })
  assert.equal(incomplete.ok, true)
  const partial = incomplete.value.candidates[0]
  assert.equal(partial.sql, undefined)
  assert.deepEqual(partial.templateMissing, ['amount', 'urgent', 'creditNo'])

  const noTemplate = validateSubmission(TEMPLATED_SCENES, {
    candidates: [{ sceneId: 'note_only', reason: 'No SQL.', params: { text: 'hi' } }],
  })
  assert.equal(noTemplate.value.candidates[0].sql, undefined)
  assert.equal(noTemplate.value.candidates[0].templateMissing, undefined)
  assert.equal(noTemplate.value.candidates[0].templateError, undefined)
})

test('formatResult and prompt describe SQL as display-only and forbid model-written SQL', () => {
  const result = validateSubmission(TEMPLATED_SCENES, {
    candidates: [{
      sceneId: 'bind_contract_credit',
      reason: 'Bind.',
      params: { contractNo: 'CON-1', creditNo: 'CRE-1', amount: 100, urgent: false },
    }],
  })
  const rendered = formatResult(result.value)
  assert.match(rendered, /Generated SQL \(display only, NOT executed\)/)
  assert.match(rendered, /UPDATE credit_limit SET contract_no = 'CON-1'/)
  assert.match(rendered, /never write, rewrite, or complete SQL or solution steps yourself/)

  const partial = validateSubmission(TEMPLATED_SCENES, {
    candidates: [{ sceneId: 'bind_contract_credit', reason: 'Bind.', params: { contractNo: 'CON-1' } }],
  })
  const partialText = formatResult(partial.value)
  assert.match(partialText, /SQL not generated: missing template parameters: amount, urgent, creditNo/)

  const prompt = buildPromptSection(TEMPLATED_SCENES, { enabled: true })
  assert.match(prompt, /Never write, rewrite, or complete SQL or solution steps yourself/)
  assert.match(prompt, /never executed by this plugin/)
})

test('renderSolutionTemplate substitutes raw values without quoting and reports missing params', () => {
  const scene = normalizeScenes(TEMPLATED_SCENES)[0]
  const rendered = renderSolutionTemplate(scene.solution, scene, {
    contractNo: "CON'1",
    creditNo: 'CRE-1',
    amount: 500,
    urgent: true,
  })
  assert.equal(rendered.error, undefined)
  assert.deepEqual(rendered.missing, [])
  assert.equal(
    rendered.text,
    "1. Check contract CON'1 exists.\n2. Bind it to credit limit CRE-1 for amount 500 (urgent=true).",
  )

  const partial = renderSolutionTemplate(scene.solution, scene, { contractNo: 'CON-1', creditNo: 'CRE-1' })
  assert.equal(partial.text, undefined)
  assert.deepEqual(partial.missing, ['amount', 'urgent'])

  const unknown = renderSolutionTemplate('Step {{contractNo}} {{nope}}', scene, { contractNo: 'CON-1' })
  assert.equal(unknown.text, undefined)
  assert.match(unknown.error, /undefined parameter\(s\): nope/)
})

test('validateSubmission adds solution text and reports solutionMissing when incomplete', () => {
  const complete = validateSubmission(TEMPLATED_SCENES, {
    candidates: [{
      sceneId: 'bind_contract_credit',
      reason: 'Bind.',
      params: { contractNo: 'CON-1', creditNo: 'CRE-1', amount: 100, urgent: false },
    }],
  })
  assert.equal(complete.ok, true)
  const candidate = complete.value.candidates[0]
  assert.match(candidate.solution, /Bind it to credit limit CRE-1 for amount 100/)
  assert.equal(candidate.solutionMissing, undefined)

  const partial = validateSubmission(TEMPLATED_SCENES, {
    candidates: [{ sceneId: 'bind_contract_credit', reason: 'Bind.', params: { contractNo: 'CON-1', creditNo: 'CRE-1' } }],
  })
  assert.equal(partial.value.candidates[0].solution, undefined)
  assert.deepEqual(partial.value.candidates[0].solutionMissing, ['amount', 'urgent'])

  const rendered = formatResult(complete.value)
  assert.match(rendered, /Solution \/ steps \(display only, NOT executed\):/)
  const partialText = formatResult(partial.value)
  assert.match(partialText, /Solution not rendered: missing parameters: amount, urgent/)
})

const VALID_DRAFT = {
  id: 'new_scene',
  name: 'New scene',
  purpose: 'Does something.',
  whenToUse: 'When the user asks for the new thing.',
  params: [
    { name: 'orderNo', type: 'string', required: true, description: 'Order number' },
    { name: 'amount', type: 'number', required: false, description: 'Amount' },
  ],
  template: 'UPDATE orders SET amount = {{amount}} WHERE order_no = {{orderNo}}',
  solution: '1. Find order {{orderNo}}.\n2. Update amount to {{amount}}.',
}

test('validateSceneDraft accepts a valid draft and normalizes it', () => {
  const result = validateSceneDraft(VALID_DRAFT, SCENES)
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, VALID_DRAFT)

  const minimal = validateSceneDraft({ id: 'x', name: 'X', purpose: 'p', whenToUse: 'w', params: [] }, SCENES)
  assert.equal(minimal.ok, true)
  assert.equal(minimal.value.template, '')
  assert.equal(minimal.value.solution, '')
})

test('validateSceneDraft rejects invalid ids, duplicates, params, and placeholders', () => {
  const duplicate = validateSceneDraft({ ...VALID_DRAFT, id: 'bind_contract_credit' }, SCENES)
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.errors.join(' '), /already exists/)

  const badId = validateSceneDraft({ ...VALID_DRAFT, id: 'has space' }, SCENES)
  assert.equal(badId.ok, false)
  assert.match(badId.errors.join(' '), /may contain only/)

  const missingFields = validateSceneDraft({ id: 'x', name: '', purpose: '', whenToUse: '', params: [] }, SCENES)
  assert.equal(missingFields.ok, false)
  assert.equal(missingFields.errors.length >= 3, true)

  const badParams = validateSceneDraft({
    ...VALID_DRAFT,
    params: [
      { name: 'a', type: 'string', required: true },
      { name: 'a', type: 'number', required: false },
      { name: 'bad name', type: 'weird', required: false },
    ],
  }, SCENES)
  assert.equal(badParams.ok, false)
  const joined = badParams.errors.join(' ')
  assert.match(joined, /duplicated/)
  assert.match(joined, /cannot contain spaces/)
  assert.match(joined, /type must be one of/)

  const unknownTemplate = validateSceneDraft({ ...VALID_DRAFT, template: 'UPDATE t SET a = {{nope}}' }, SCENES)
  assert.equal(unknownTemplate.ok, false)
  assert.match(unknownTemplate.errors.join(' '), /SQL template references undefined parameter "nope"/)

  const quotedTemplate = validateSceneDraft({ ...VALID_DRAFT, template: "UPDATE t SET a = '{{orderNo}}'" }, SCENES)
  assert.equal(quotedTemplate.ok, false)
  assert.match(quotedTemplate.errors.join(' '), /must not wrap placeholder "orderNo" in single quotes/)

  const unknownSolution = validateSceneDraft({ ...VALID_DRAFT, solution: 'Use {{nope}}' }, SCENES)
  assert.equal(unknownSolution.ok, false)
  assert.match(unknownSolution.errors.join(' '), /Solution text references undefined parameter "nope"/)

  const quotedSolution = validateSceneDraft({ ...VALID_DRAFT, solution: "Use '{{orderNo}}'" }, SCENES)
  assert.equal(quotedSolution.ok, true)
})

test('formatSceneDraft shows the draft, is marked not saved, and asks for confirmation', () => {
  const draft = validateSceneDraft(VALID_DRAFT, SCENES).value
  const text = formatSceneDraft(draft)
  assert.match(text, /NOT saved yet/)
  assert.match(text, /Scene id: new_scene/)
  assert.match(text, /orderNo \(string, required\) — Order number/)
  assert.match(text, /UPDATE orders SET amount = \{\{amount\}\}/)
  assert.match(text, /Find order \{\{orderNo\}\}/)
  assert.match(text, /Call save_scene only after the user explicitly confirms/)
})

test('prompt explains scene proposal and confirmation, and is non-empty without scenes', () => {
  const emptyPrompt = buildPromptSection([], { enabled: true })
  assert.match(emptyPrompt, /no scenes configured yet/)
  assert.match(emptyPrompt, /propose_scene/)
  assert.match(emptyPrompt, /only after the user explicitly confirms/)

  const prompt = buildPromptSection(SCENES, { enabled: true })
  assert.match(prompt, /When `recognize_intent` returns unrecognized/)
  assert.match(prompt, /approval dialog/)
  assert.equal(buildPromptSection([], { enabled: false }), '')
})

test('validateSceneUpdate updates only provided fields and reports changed fields', () => {
  const result = validateSceneUpdate({
    sceneId: 'bind_contract_credit',
    changes: { name: '绑定合同授信', solution: 'New steps for {{contractNo}}' },
  }, TEMPLATED_SCENES)
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.changedFields.sort(), ['name', 'solution'])
  const scene = result.value.scene
  assert.equal(scene.id, 'bind_contract_credit')
  assert.equal(scene.name, '绑定合同授信')
  assert.equal(scene.purpose, 'Bind.')
  assert.equal(scene.template, TEMPLATED_SCENES[0].template)
  assert.equal(scene.solution, 'New steps for {{contractNo}}')
  assert.equal(scene.params.length, 4)

  const normalized = validateSceneDraft({ ...scene, id: 'another' }, []).value
  assert.deepEqual(scene, { ...normalized, id: 'bind_contract_credit' })
})

test('validateSceneUpdate validates params, placeholders, and conflicts against the merged scene', () => {
  const missingScene = validateSceneUpdate({ sceneId: 'nope', changes: { name: 'x' } }, TEMPLATED_SCENES)
  assert.equal(missingScene.ok, false)
  assert.match(missingScene.errors.join(' '), /does not exist/)
  assert.match(missingScene.errors.join(' '), /bind_contract_credit/)

  const unknownField = validateSceneUpdate({ sceneId: 'bind_contract_credit', changes: { id: 'new_id' } }, TEMPLATED_SCENES)
  assert.equal(unknownField.ok, false)
  assert.match(unknownField.errors.join(' '), /not an updatable field/)

  const noFields = validateSceneUpdate({ sceneId: 'bind_contract_credit', changes: {} }, TEMPLATED_SCENES)
  assert.equal(noFields.ok, false)
  assert.match(noFields.errors.join(' '), /No fields provided/)

  const noop = validateSceneUpdate({ sceneId: 'bind_contract_credit', changes: { name: TEMPLATED_SCENES[0].name } }, TEMPLATED_SCENES)
  assert.equal(noop.ok, false)
  assert.match(noop.errors.join(' '), /No effective changes/)

  const emptyName = validateSceneUpdate({ sceneId: 'bind_contract_credit', changes: { name: '  ' } }, TEMPLATED_SCENES)
  assert.equal(emptyName.ok, false)
  assert.match(emptyName.errors.join(' '), /changes.name must be a non-empty string/)

  // Removing a parameter still referenced by the existing SQL template is rejected.
  const removeParam = validateSceneUpdate({
    sceneId: 'bind_contract_credit',
    changes: { params: [{ name: 'contractNo', type: 'string', required: true }] },
  }, TEMPLATED_SCENES)
  assert.equal(removeParam.ok, false)
  assert.match(removeParam.errors.join(' '), /SQL template references undefined parameter "creditNo"/)

  // New template referencing a parameter that does not exist yet, published together with new params, is accepted.
  const addParamTemplate = validateSceneUpdate({
    sceneId: 'bind_contract_credit',
    changes: {
      params: [
        { name: 'contractNo', type: 'string', required: true },
        { name: 'note', type: 'string', required: false },
      ],
      template: 'UPDATE t SET note = {{note}} WHERE c = {{contractNo}}',
      solution: 'Handle {{contractNo}} with note {{note}}',
    },
  }, TEMPLATED_SCENES)
  assert.equal(addParamTemplate.ok, true)
  assert.deepEqual(addParamTemplate.value.changedFields.sort(), ['params', 'solution', 'template'])

  // Quoted SQL placeholder rejected; quoted solution placeholder allowed.
  const quotedSql = validateSceneUpdate({
    sceneId: 'bind_contract_credit',
    changes: { template: "UPDATE t SET c = '{{contractNo}}'" },
  }, TEMPLATED_SCENES)
  assert.equal(quotedSql.ok, false)
  assert.match(quotedSql.errors.join(' '), /must not wrap placeholder "contractNo" in single quotes/)

  const quotedSolution = validateSceneUpdate({
    sceneId: 'bind_contract_credit',
    changes: { solution: "Use '{{contractNo}}'" },
  }, TEMPLATED_SCENES)
  assert.equal(quotedSolution.ok, true)

  const invalidParams = validateSceneUpdate({
    sceneId: 'bind_contract_credit',
    changes: { params: [{ name: 'a', type: 'bad', required: true }, { name: 'a', type: 'string', required: true }] },
  }, TEMPLATED_SCENES)
  assert.equal(invalidParams.ok, false)
  const joined = invalidParams.errors.join(' ')
  assert.match(joined, /type must be one of/)
  assert.match(joined, /duplicated/)
})

test('formatSceneDefinition and formatSceneUpdatePreview show full scene and confirmation instructions', () => {
  const scene = normalizeScenes(TEMPLATED_SCENES)[0]
  const definition = formatSceneDefinition(scene)
  assert.match(definition, /Current scene definition:/)
  assert.match(definition, /contractNo \(string, required\)/)
  assert.match(definition, /UPDATE credit_limit SET contract_no/)
  assert.match(definition, /Check contract \{\{contractNo\}\} exists/)
  assert.match(definition, /scene id cannot be changed/)

  const preview = formatSceneUpdatePreview({ ...scene, name: 'Renamed' }, ['name'])
  assert.match(preview, /NOT saved yet/)
  assert.match(preview, /Changed fields: name/)
  assert.match(preview, /Scene name: Renamed/)
  assert.match(preview, /save_scene_update only after the user explicitly confirms/)
})

test('prompt explains adjusting an existing scene through get_scene / propose_scene_update / save_scene_update', () => {
  const prompt = buildPromptSection(SCENES, { enabled: true })
  assert.match(prompt, /Adjusting an existing scene:/)
  assert.match(prompt, /get_scene/)
  assert.match(prompt, /propose_scene_update/)
  assert.match(prompt, /save_scene_update/)
  assert.match(prompt, /scene id cannot be changed/i)
})

test('example preset file and client-embedded preset agree on scene ids', async () => {
  const preset = JSON.parse(await readFile(new URL('../presets/example-scenes.json', import.meta.url), 'utf8'))
  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.ok(preset.scenes.length >= 2)
  for (const scene of preset.scenes) {
    assert.ok(client.includes(`id: '${scene.id}'`), `client.js should embed preset scene ${scene.id}`)
  }
})
