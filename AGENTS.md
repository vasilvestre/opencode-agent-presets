# AGENTS.md — maintainer instructions

Instructions for agents working in this repository.

## What this repo ships

One OpenCode v2 plugin: `@vasilvestre/opencode-agent-presets`.

It registers two things:

| Registration | What it does |
| --- | --- |
| `agent.transform` | writes `model` on the agents listed in the active preset |
| `command.transform` | adds `/preset`, which lists, switches, and reloads |

The plugin is one file, `index.js`, with no build step and one dependency: `@vasilvestre/opencode-plugin-kit`.

## Layout

| Path | Role |
| --- | --- |
| `index.js` | the plugin, and the only runtime file |
| `index.test.mjs` | 28 tests, `node:test`, no dependency |
| `.github/workflows/ci.yml` | tests on pull request and push |
| `.github/workflows/release.yml` | publishes on version bump |
| `README.md` | public usage, file format, limits |

## Hard rules

- **Fail silent.** Every handler body sits in `try/catch`. A preset that
  breaks a session is worse than no preset.
- **Never invent an agent.** `applyPreset` writes to ids the editor returns,
  or to ids `ctx.agent.list()` reports after the location loads. OpenCode
  loads config agents after plugin transforms, so the plugin refreshes known
  ids and reloads once. A preset entry that matches neither is ignored.
- **Touch `model` only.** Prompts, tools, permissions, modes, and instructions
  belong to the user's agent files.
- **The first existing file wins.** A project file overrides the global one. A
  file that exists but is broken stops the search and warns, so the typo is
  visible instead of hidden behind a silent fallback.
- **A `/preset` choice wins over the file.** The choice lives in
  `ctx.storage` under `preset`, never in the user's file.
- **Never write to the config file.** The plugin reads
  `agent-presets.json`. It never edits it.
- **Only the kit dependency.** The plugin imports `node:fs`, `node:os`,
  `node:path`, and `@vasilvestre/opencode-plugin-kit`. Adding another package
  to a small plugin is a cost the user pays on every install.

## API shapes

Verified against the OpenCode v2 plugin documentation
(<https://opencode.ai/docs/build/plugins/server>) and the installed
`opencode v2.4.3` binary.

```js
// setup receives the plugin context.
{ location: { directory }, options, storage, agent, command, session }

// agent.transform calls its callback with a synchronous editor.
editor.get(id)                  // AgentInfo or undefined
editor.update(id, (agent) => {}) // writes in place, only for an existing id
ctx.agent.reload()               // replays every transform

// command.transform calls its callback with an editor.
editor.add({ name, description, execute })
// execute({ sessionID, prompt, delivery })

// The agent model shape.
{ providerID, id, variant? }

// Session reply without a model call.
ctx.session.synthetic({ sessionID, text })
```

`/preset` switches the current preset in memory, saves it, calls
`ctx.agent.reload()`, and only then replies.

## Before you commit

```bash
npm test
node --check index.js
```

Every change to `index.js` needs a test. The fake context in
`index.test.mjs` mirrors the real registry: `reload` resets the agents, then
replays every transform in order.

## Release

Published to npm. `.github/workflows/release.yml` publishes on every push to
`main` when the version in `package.json` is not on npm yet.

```bash
npm version patch   # or minor, or major
git push --follow-tags
```

A new package needs its trusted publisher set to
`vasilvestre/opencode-agent-presets`, workflow `release.yml`, on npmjs.com. With
no trusted publisher, the workflow fails and npm keeps the version number, so
bump again after the fix.

## Commits

Imperative subject, 72 characters or fewer, no trailing period. Say what
changed and why, not how.
