import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import plugin, {
  parseModel,
  configPaths,
  readConfig,
  presetNames,
  presetEntries,
  activePreset,
  applyPreset,
} from './index.js'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-presets-'))
}

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}

function makeEditor(agents) {
  return {
    get: (id) => agents.get(id),
    update: (id, fn) => {
      if (!agents.has(id)) agents.set(id, { id })
      fn(agents.get(id))
    },
  }
}

// Mirrors the real registry: reload resets the agents, then replays the
// registered transforms in order.
function makeCtx(directory, agentIDs) {
  // setup() falls back to the real home for the global file. Point that
  // fallback at a scratch directory so a developer's own presets never leak
  // into a test run.
  process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'presets-home-'))
  const agents = new Map(agentIDs.map((id) => [id, { id }]))
  const transforms = []
  const commands = []
  const replies = []
  const store = new Map()
  const ctx = {
    location: { directory },
    storage: {
      get: async (key) => store.get(key),
      set: async (key, value) => {
        store.set(key, value)
      },
    },
    agent: {
      reloadCount: 0,
      transform: async (callback) => {
        transforms.push(callback)
        callback(makeEditor(agents))
      },
      reload: async () => {
        ctx.agent.reloadCount += 1
        for (const agent of agents.values()) agent.model = undefined
        for (const callback of transforms) callback(makeEditor(agents))
      },
    },
    command: {
      transform: async (callback) => {
        callback({ add: (definition) => commands.push(definition) })
      },
    },
    session: {
      synthetic: async ({ text }) => replies.push(text),
    },
  }
  return { ctx, agents, store, replies, commands }
}

test('parseModel reads a provider and a model id', () => {
  assert.deepEqual(parseModel('opencode-go/deepseek-v4.1-flash'), {
    providerID: 'opencode-go',
    id: 'deepseek-v4.1-flash',
  })
})

test('parseModel reads a variant after the hash', () => {
  assert.deepEqual(parseModel('opencode-go/deepseek-v4.1-flash#fast'), {
    providerID: 'opencode-go',
    id: 'deepseek-v4.1-flash',
    variant: 'fast',
  })
})

test('parseModel splits on the first slash only', () => {
  assert.deepEqual(parseModel('openrouter/anthropic/claude-sonnet'), {
    providerID: 'openrouter',
    id: 'anthropic/claude-sonnet',
  })
})

test('parseModel rejects a value without a provider or a model', () => {
  assert.equal(parseModel('deepseek'), null)
  assert.equal(parseModel('opencode-go/'), null)
  assert.equal(parseModel('/flash'), null)
  assert.equal(parseModel(''), null)
  assert.equal(parseModel(undefined), null)
  assert.equal(parseModel(42), null)
})

test('parseModel ignores an empty variant', () => {
  assert.deepEqual(parseModel('go/flash#'), { providerID: 'go', id: 'flash' })
})

test('configPaths prefers the project, then .opencode, then the global config', () => {
  assert.deepEqual(configPaths('/work', '/home/me', {}), [
    '/work/agent-presets.json',
    '/work/.opencode/agent-presets.json',
    '/home/me/.config/opencode/agent-presets.json',
  ])
})

test('configPaths honours XDG_CONFIG_HOME', () => {
  assert.equal(
    configPaths('/work', '/home/me', { XDG_CONFIG_HOME: '/xdg' })[2],
    '/xdg/opencode/agent-presets.json',
  )
})

test('readConfig returns the first existing file', () => {
  const dir = tempDir()
  write(path.join(dir, 'a.json'), { presets: { one: {} } })
  write(path.join(dir, 'b.json'), { presets: { two: {} } })
  const found = readConfig([path.join(dir, 'a.json'), path.join(dir, 'b.json')])
  assert.equal(found.config.presets.one !== undefined, true)
  assert.equal(found.config.presets.two, undefined)
})

test('readConfig returns null when no file exists', () => {
  assert.equal(readConfig([path.join(tempDir(), 'missing.json')]), null)
})

test('readConfig reports invalid JSON and stops', () => {
  const dir = tempDir()
  const broken = path.join(dir, 'broken.json')
  write(broken, '{ not json')
  const messages = []
  assert.equal(readConfig([broken], (message) => messages.push(message)), null)
  assert.equal(messages.length, 1)
  assert.match(messages[0], /not valid JSON/)
})

test('readConfig reports a file without presets', () => {
  const dir = tempDir()
  const file = path.join(dir, 'agent-presets.json')
  write(file, { preset: 'cheap' })
  const messages = []
  assert.equal(readConfig([file], (message) => messages.push(message)), null)
  assert.match(messages[0], /no "presets" object/)
})

test('activePreset prefers the stored choice, then the file, then the first', () => {
  const config = { preset: 'cheap', presets: { cheap: {}, pro: {} } }
  assert.equal(activePreset(config, 'pro'), 'pro')
  assert.equal(activePreset(config, 'gone'), 'cheap')
  assert.equal(activePreset({ presets: { first: {}, second: {} } }, undefined), 'first')
  assert.equal(activePreset({}, undefined), undefined)
  assert.equal(activePreset(null, 'pro'), undefined)
})

test('presetEntries returns an empty object for an unknown preset', () => {
  assert.deepEqual(presetEntries({ presets: { cheap: { explore: 'go/flash' } } }, 'cheap'), {
    explore: 'go/flash',
  })
  assert.deepEqual(presetEntries({ presets: {} }, 'cheap'), {})
  assert.deepEqual(presetEntries(undefined, 'cheap'), {})
})

test('presetNames lists the presets in file order', () => {
  assert.deepEqual(presetNames({ presets: { cheap: {}, pro: {} } }), ['cheap', 'pro'])
  assert.deepEqual(presetNames(undefined), [])
})

test('applyPreset updates the listed agents only', () => {
  const agents = new Map([
    ['explore', { id: 'explore' }],
    ['build', { id: 'build' }],
  ])
  applyPreset(makeEditor(agents), { presets: { cheap: { explore: 'go/flash#fast' } } }, 'cheap')
  assert.deepEqual(agents.get('explore').model, { providerID: 'go', id: 'flash', variant: 'fast' })
  assert.equal(agents.get('build').model, undefined)
})

test('applyPreset never creates an agent', () => {
  const agents = new Map([['explore', { id: 'explore' }]])
  applyPreset(makeEditor(agents), { presets: { cheap: { ghost: 'go/flash' } } }, 'cheap')
  assert.equal(agents.has('ghost'), false)
})

test('applyPreset updates an agent known from ctx.agent.list before the editor lists it', () => {
  const agent = { id: 'executor' }
  const editor = {
    get: () => undefined,
    update: (_id, fn) => fn(agent),
  }
  applyPreset(
    editor,
    { presets: { cheap: { executor: 'go/flash' } } },
    'cheap',
    new Set(['executor']),
  )
  assert.deepEqual(agent.model, { providerID: 'go', id: 'flash' })
})

test('applyPreset skips invalid model values', () => {
  const agents = new Map([['explore', { id: 'explore' }]])
  applyPreset(makeEditor(agents), { presets: { cheap: { explore: 'flash' } } }, 'cheap')
  assert.equal(agents.get('explore').model, undefined)
})

test('applyPreset keeps going when one agent update throws', () => {
  const first = { id: 'first' }
  const second = { id: 'second' }
  const editor = {
    get: (id) => (id === 'first' ? first : id === 'second' ? second : undefined),
    update: (id, fn) => {
      if (id === 'first') throw new Error('nope')
      fn(second)
    },
  }
  applyPreset(editor, { presets: { cheap: { first: 'go/a', second: 'go/b' } } }, 'cheap')
  assert.deepEqual(second.model, { providerID: 'go', id: 'b' })
})

test('setup applies the project preset to existing agents', async () => {
  const dir = tempDir()
  write(path.join(dir, 'agent-presets.json'), {
    preset: 'cheap',
    presets: { cheap: { explore: 'go/flash#fast', oracle: 'go/pro' } },
  })
  const { ctx, agents } = makeCtx(dir, ['explore', 'oracle', 'build'])
  await plugin.setup(ctx)
  assert.deepEqual(agents.get('explore').model, { providerID: 'go', id: 'flash', variant: 'fast' })
  assert.deepEqual(agents.get('oracle').model, { providerID: 'go', id: 'pro' })
  assert.equal(agents.get('build').model, undefined)
})

test('setup applies the preset to agents listed later by ctx.agent.list', async () => {
  const dir = tempDir()
  write(path.join(dir, 'agent-presets.json'), { presets: { cheap: { executor: 'go/flash' } } })
  const { ctx, agents } = makeCtx(dir, ['explore'])
  ctx.agent.list = async () => ({ data: [{ id: 'explore' }, { id: 'executor' }] })
  await plugin.setup(ctx)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(agents.get('executor')?.model, { providerID: 'go', id: 'flash' })
})

test('setup lets a stored choice win over the file', async () => {
  const dir = tempDir()
  write(path.join(dir, 'agent-presets.json'), {
    preset: 'cheap',
    presets: { cheap: { explore: 'go/cheap' }, pro: { explore: 'go/pro' } },
  })
  const { ctx, agents, store } = makeCtx(dir, ['explore'])
  store.set('preset', 'pro')
  await plugin.setup(ctx)
  assert.equal(agents.get('explore').model.id, 'pro')
})

test('setup survives a broken file', async () => {
  const dir = tempDir()
  write(path.join(dir, 'agent-presets.json'), '{ oops')
  const { ctx, agents } = makeCtx(dir, ['explore'])
  await plugin.setup(ctx)
  assert.equal(agents.get('explore').model, undefined)
})

test('/preset without an argument lists the presets and the active one', async () => {
  const dir = tempDir()
  write(path.join(dir, 'agent-presets.json'), {
    presets: { cheap: {}, pro: {} },
  })
  const { ctx, replies, commands } = makeCtx(dir, ['explore'])
  await plugin.setup(ctx)
  await commands[0].execute({ sessionID: 'ses_1', prompt: { text: ' ' } })
  assert.equal(replies.length, 1)
  assert.match(replies[0], /cheap, pro/)
  assert.match(replies[0], /Active: cheap/)
  assert.equal(ctx.agent.reloadCount, 0)
})

test('/preset switches the preset, saves it, and reloads the agents', async () => {
  const dir = tempDir()
  write(path.join(dir, 'agent-presets.json'), {
    presets: { cheap: { explore: 'go/cheap' }, pro: { explore: 'go/pro#fast' } },
  })
  const { ctx, agents, store, replies, commands } = makeCtx(dir, ['explore'])
  await plugin.setup(ctx)
  await commands[0].execute({ sessionID: 'ses_1', prompt: { text: 'pro' } })
  assert.equal(store.get('preset'), 'pro')
  assert.equal(ctx.agent.reloadCount, 1)
  assert.equal(agents.get('explore').model.id, 'pro')
  assert.equal(agents.get('explore').model.variant, 'fast')
  assert.match(replies[0], /Preset pro: explore=go\/pro#fast/)
})

test('/preset refuses an unknown name without reloading', async () => {
  const dir = tempDir()
  write(path.join(dir, 'agent-presets.json'), { presets: { cheap: {} } })
  const { ctx, replies, commands } = makeCtx(dir, ['explore'])
  await plugin.setup(ctx)
  await commands[0].execute({ sessionID: 'ses_1', prompt: { text: 'gone' } })
  assert.equal(ctx.agent.reloadCount, 0)
  assert.match(replies[0], /Unknown preset gone/)
})

test('/preset applies an edited file without a restart', async () => {
  const dir = tempDir()
  const file = path.join(dir, 'agent-presets.json')
  write(file, { presets: { cheap: { explore: 'go/old' } } })
  const { ctx, agents, commands } = makeCtx(dir, ['explore'])
  await plugin.setup(ctx)
  assert.equal(agents.get('explore').model.id, 'old')
  write(file, { presets: { cheap: { explore: 'go/new' } } })
  await commands[0].execute({ sessionID: 'ses_1', prompt: { text: 'cheap' } })
  assert.equal(agents.get('explore').model.id, 'new')
})

test('/preset explains a missing file', async () => {
  const { ctx, replies, commands } = makeCtx(tempDir(), ['explore'])
  await plugin.setup(ctx)
  await commands[0].execute({ sessionID: 'ses_1', prompt: { text: '' } })
  assert.match(replies[0], /No agent-presets\.json found/)
})

test('a preset entry with no valid model applies nothing', async () => {
  const dir = tempDir()
  write(path.join(dir, 'agent-presets.json'), {
    presets: { cheap: { explore: 'invalid', oracle: 3 } },
  })
  const { ctx, agents } = makeCtx(dir, ['explore', 'oracle'])
  await plugin.setup(ctx)
  assert.equal(agents.get('explore').model, undefined)
  assert.equal(agents.get('oracle').model, undefined)
})

test('the plugin declares its id', () => {
  assert.equal(plugin.id, 'vasilvestre.opencode-agent-presets')
})
