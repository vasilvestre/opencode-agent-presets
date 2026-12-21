// agent-presets — OpenCode v2 plugin.
//
// One JSON file maps preset names to agent models. The plugin applies the
// active preset when it loads, and /preset <name> switches it without editing
// any Markdown agent file.
//
// Every handler swallows its own errors. A preset that breaks a session is
// worse than no preset.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeLogger } from '@vasilvestre/opencode-plugin-kit'

const CONFIG_NAME = 'agent-presets.json'
const STORAGE_KEY = 'preset'

// "provider/model" or "provider/model#variant". The provider is the first
// path segment: an OpenRouter model id contains slashes of its own.
function parseModel(value) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  const hash = raw.lastIndexOf('#')
  const variant = hash > 0 ? raw.slice(hash + 1) : ''
  const base = hash > 0 ? raw.slice(0, hash) : raw
  const slash = base.indexOf('/')
  if (slash < 1 || slash === base.length - 1) return null
  const model = { providerID: base.slice(0, slash), id: base.slice(slash + 1) }
  if (variant) model.variant = variant
  return model
}

// A project file wins over the global one, so a repository can pin its own
// models without touching the user's config.
function configPaths(directory, home, env = process.env) {
  const xdg = env.XDG_CONFIG_HOME || path.join(home, '.config')
  return [
    path.join(directory, CONFIG_NAME),
    path.join(directory, '.opencode', CONFIG_NAME),
    path.join(xdg, 'opencode', CONFIG_NAME),
  ]
}

// First existing file wins. A file that exists but is broken stops the search
// instead of falling back: the user must see the typo, not a silent default.
function readConfig(files, warn = console.warn) {
  for (const file of files) {
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      warn(`agent-presets: ${file} is not valid JSON, no preset applied.`)
      return null
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      !parsed.presets ||
      typeof parsed.presets !== 'object' ||
      Array.isArray(parsed.presets)
    ) {
      warn(`agent-presets: ${file} has no "presets" object, no preset applied.`)
      return null
    }
    return { file, config: parsed }
  }
  return null
}

function presetNames(config) {
  const presets = config?.presets
  return presets && typeof presets === 'object' ? Object.keys(presets) : []
}

function presetEntries(config, name) {
  const preset = config?.presets?.[name]
  return preset && typeof preset === 'object' && !Array.isArray(preset) ? preset : {}
}

// A choice made with /preset wins, then the file's "preset", then the first
// preset in the file.
function activePreset(config, stored) {
  const names = presetNames(config)
  if (!names.length) return undefined
  if (typeof stored === 'string' && names.includes(stored)) return stored
  if (typeof config.preset === 'string' && names.includes(config.preset)) return config.preset
  return names[0]
}

// Agents from user config load after plugin transforms in OpenCode v2.6, so
// editor.get misses them. `known` holds ids from ctx.agent.list() and lets the
// preset update those agents before the config layer merges over them.
function applyPreset(editor, config, name, known) {
  for (const [agentID, value] of Object.entries(presetEntries(config, name))) {
    const model = parseModel(value)
    if (!model) continue
    if (!editor.get(agentID) && !(known && known.has(agentID))) continue
    try {
      editor.update(agentID, (agent) => {
        agent.model = model
      })
    } catch {
      // One bad agent must not stop the others.
    }
  }
}

async function refreshKnown(ctx, known) {
  if (typeof ctx?.agent?.list !== 'function') return false
  try {
    const result = await ctx.agent.list()
    const agents = Array.isArray(result) ? result : result?.data ?? []
    let changed = false
    for (const agent of agents) {
      if (agent?.id && !known.has(agent.id)) {
        known.add(agent.id)
        changed = true
      }
    }
    return changed
  } catch {
    return false
  }
}

function wantedAgentIDs(config) {
  const ids = new Set()
  for (const name of presetNames(config)) {
    for (const id of Object.keys(presetEntries(config, name))) ids.add(id)
  }
  return ids
}

function describePreset(config, name) {
  const entries = Object.entries(presetEntries(config, name)).filter(([, value]) => parseModel(value))
  if (!entries.length) return 'no agent models'
  return entries.map(([agentID, value]) => `${agentID}=${value}`).join(', ')
}

export {
  parseModel,
  configPaths,
  readConfig,
  presetNames,
  presetEntries,
  activePreset,
  applyPreset,
  refreshKnown,
  wantedAgentIDs,
}

export default {
  id: 'vasilvestre.opencode-agent-presets',
  async setup(ctx) {
    const log = makeLogger('opencode-agent-presets', ctx.options ?? ctx?.options)
    const directory = ctx.location?.directory ?? process.cwd()
    const files = configPaths(directory, os.homedir(), process.env)
    const warn = (message) => {
      try {
        console.warn(message)
      } catch {
        // No console is still a working plugin.
      }
    }

    let loaded = readConfig(files, warn)
    let stored
    try {
      stored = await ctx.storage.get(STORAGE_KEY)
    } catch {
      stored = undefined
    }
    let current = activePreset(loaded?.config, stored)
    const known = new Set()

    await ctx.agent.transform((editor) => {
      try {
        applyPreset(editor, loaded?.config, current, known)
      } catch {
        // A broken preset must not break agent loading.
      }
    })

    // Config agents (Markdown files) appear in ctx.agent.list() after plugin
    // setup. Refresh until they do so the preset reaches them too.
    if (loaded && typeof ctx?.agent?.list === 'function') {
      const wanted = wantedAgentIDs(loaded.config)
      let attempts = 0
      const refresh = async () => {
        try {
          const changed = await refreshKnown(ctx, known)
          if (changed) await ctx.agent.reload()
        } catch {
          // Keep the preset that already applied.
        }
        attempts += 1
        const missing = [...wanted].some((id) => !known.has(id))
        if (missing && attempts < 12) setTimeout(() => void refresh(), 250)
      }
      setTimeout(() => void refresh(), 0)
    }

    await ctx.command.transform((editor) => {
      editor.add({
        name: 'preset',
        description: 'List agent model presets, or apply one: /preset cheap',
        execute: async ({ sessionID, prompt }) => {
          try {
            // Re-read the file so an edited preset applies without a restart.
            loaded = readConfig(files, warn)
            const names = presetNames(loaded?.config)
            const arg = String(prompt?.text ?? '').trim().split(/\s+/)[0]
            let text
            if (!arg) {
              text = names.length
                ? `Presets: ${names.join(', ')}. Active: ${current ?? 'none'}.`
                : `No ${CONFIG_NAME} found. Create one, then run /preset <name>.`
            } else if (!names.includes(arg)) {
              text = `Unknown preset ${arg}. Known: ${names.join(', ') || 'none'}.`
            } else {
              await refreshKnown(ctx, known)
              await ctx.storage.set(STORAGE_KEY, arg)
              current = arg
              await ctx.agent.reload()
              log('apply', { preset: arg })
              text = `Preset ${arg}: ${describePreset(loaded.config, arg)}.`
            }
            await ctx.session.synthetic({ sessionID, text })
          } catch (error) {
            warn(`agent-presets: ${error?.message ?? error}`)
          }
        },
      })
    })
  },
}
