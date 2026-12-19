import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

/** Load client.js with a minimal module-loader shim and a tiny hooks runtime. */
function loadClient() {
  let loaded = null
  const previousWindow = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(definition) { loaded = definition } } }
  try {
    vm.runInThisContext(fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { filename: 'client.js' })
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  return loaded
}

function createRuntime() {
  const hooks = []
  let cursor = 0
  let pendingEffects = []
  let needsRender = false
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children })
  const React = {
    createElement,
    Fragment: Symbol('Fragment'),
    useState(init) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = { value: typeof init === 'function' ? init() : init }
      const slot = hooks[index]
      return [slot.value, (next) => {
        const value = typeof next === 'function' ? next(slot.value) : next
        if (value !== slot.value) {
          slot.value = value
          needsRender = true
        }
      }]
    },
    useEffect(fn, deps) {
      const index = cursor++
      const prev = hooks[index]
      const changed = !prev || !deps || deps.length !== prev.deps.length || deps.some((dep, i) => dep !== prev.deps[i])
      if (changed) pendingEffects.push(() => { hooks[index] = { deps } ; return fn() })
    },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
    useRef(init) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = { current: init }
      return hooks[index]
    },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
  }
  return {
    React,
    resetCursor() { cursor = 0; pendingEffects = [] },
    flushEffects() { const list = pendingEffects; pendingEffects = []; for (const effect of list) effect() },
    consumeRenderFlag() { const value = needsRender; needsRender = false; return value },
  }
}

function findButtons(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (node.type === 'button') out.push(node)
  for (const child of node.children ?? []) findButtons(child, out)
  return out
}

function labelOf(button) {
  return (button.children ?? []).map(child => (typeof child === 'string' ? child : '')).join('')
}

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children ?? []).map(textOf).join('')
}

test('client registers both configuration slots and complete zh/en dictionaries', () => {
  const loaded = loadClient()
  assert.equal(loaded.id, 'dsh-plugin-intent-recognition')
  const runtime = createRuntime()
  const mod = loaded.factory(name => {
    if (name === 'react') return runtime.React
    throw new Error(`unexpected require ${name}`)
  })
  assert.deepEqual(mod.inject, ['slots', 'configForms', 'locale'])

  const dicts = {}
  const registered = []
  const form = { getSnapshot: () => ({ status: 'loading' }), subscribe: () => () => {}, mutate: async () => true }
  mod.apply({
    effect(fn) { fn() },
    locale: { register(ns, value) { dicts[ns] = value; return () => {} } },
    configForms: { get(id) { assert.equal(id, 'dsh-intent-recognition'); return form } },
    slots: {
      inject(_key, callback) { callback() },
      register(options, component) { registered.push({ options, component }); return () => {} },
    },
  })

  assert.deepEqual(registered.map(entry => entry.options.name), ['plugins.bundle.config', 'plugins.row.config'])
  assert.equal(registered[0].options.key, 'dsh-plugin-intent-recognition')
  assert.equal(registered[1].options.key, 'dsh-plugin-intent-recognition#dsh-intent-recognition')
  assert.equal(registered[0].options.locale, 'dsh-plugin-intent-recognition')

  const zh = dicts['dsh-plugin-intent-recognition'].zh
  const en = dicts['dsh-plugin-intent-recognition'].en
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  assert.ok(Object.keys(zh).length > 30)
})

test('configuration page imports the example preset and saves through form.mutate', async () => {
  const loaded = loadClient()
  const runtime = createRuntime()
  const mod = loaded.factory(name => {
    if (name === 'react') return runtime.React
    throw new Error(`unexpected require ${name}`)
  })

  const snapshot = { status: 'ready', value: { enabled: true, scenes: [] }, base: {}, user: {}, revision: 7, writable: true }
  const mutations = []
  const form = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    mutate: async (ops, revision) => { mutations.push({ ops, revision }); return true },
  }
  const registered = []
  mod.apply({
    effect(fn) { fn() },
    locale: { register() { return () => {} } },
    configForms: { get: () => form },
    slots: {
      inject(_key, callback) { callback() },
      register(options, component) { registered.push({ options, component }); return () => {} },
    },
  })

  const page = registered[0].component
  // Unknown keys render their English fallback through makeTranslator, giving stable labels here.
  const t = key => key

  const render = () => {
    runtime.resetCursor()
    let node = page({ view: 'page', t })
    while (typeof node.type === 'function') node = node.type(node.props)
    runtime.flushEffects()
    return node
  }

  let tree = render()
  while (runtime.consumeRenderFlag()) tree = render()
  assert.match(textOf(tree), /No scenes yet/)
  assert.ok(findButtons(tree).some(button => labelOf(button) === 'Import example preset'))

  const importButton = findButtons(tree).find(button => labelOf(button) === 'Import example preset')
  importButton.props.onClick()
  while (runtime.consumeRenderFlag()) tree = render()
  assert.match(textOf(tree), /Bind contract to credit limit/)

  const saveButton = findButtons(tree).find(button => labelOf(button) === 'Save')
  assert.equal(saveButton.props.disabled, false)
  await saveButton.props.onClick()
  while (runtime.consumeRenderFlag()) tree = render()

  assert.equal(mutations.length, 1)
  assert.equal(mutations[0].revision, 7)
  assert.deepEqual(mutations[0].ops.map(op => op.path), [['enabled'], ['scenes']])
  assert.equal(mutations[0].ops[0].value, true)
  const scenes = mutations[0].ops[1].value
  assert.equal(scenes.length, 3)
  assert.deepEqual(Object.keys(scenes[0]), ['id', 'name', 'purpose', 'whenToUse', 'params', 'template', 'solution'])
  assert.match(scenes[0].template, /\{\{contractNo\}\}/)
  assert.match(textOf(tree), /Saved and active now/)
})
