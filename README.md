# @vasilvestre/opencode-agent-presets

Set the model of each OpenCode subagent from one JSON file. Switch every
subagent at once with `/preset cheap`, without editing an agent Markdown file
and without restarting OpenCode.

This project is not built by the OpenCode team and is not affiliated with it in any way.

Only OpenCode v2 is supported. OpenCode v1 is not.

Agent files stay model-free: the model belongs to the machine and to the task,
not to the prompt.

## Install

```bash
opencode plugin add @vasilvestre/opencode-agent-presets
```

To run it from a clone instead, point the config at the folder:

```bash
git clone https://github.com/vasilvestre/opencode-agent-presets
```

```jsonc
{
  "plugins": ["./opencode-agent-presets"]
}
```

## Configure

Create `agent-presets.json`. The plugin reads the first file it finds, in this
order:

1. the project root
2. `.opencode/` in the project
3. `~/.config/opencode/`, or `$XDG_CONFIG_HOME/opencode/`

Example:

```json
{
  "preset": "cheap",
  "presets": {
    "cheap": {
      "explore": "opencode-go/deepseek-v4.1-flash#low",
      "librarian": "opencode-go/deepseek-v4.1-flash#low"
    },
    "deep": {
      "explore": "anthropic/claude-haiku-4-5",
      "oracle": "anthropic/claude-opus-4-5"
    }
  }
}
```

A value is `provider/model`, with an optional `#variant` when the provider
defines variants. A key is an agent id. To list the ids OpenCode knows:

```bash
opencode api get /api/agent
```

`"preset"` names the preset applied at startup. Without it, the first preset in
the file applies.

## Switch

```
/preset          list the presets and the active one
/preset deep     apply deep now
```

`/preset` re-reads the file, saves the choice in the plugin storage, and reloads
the agents. A choice made with `/preset` wins over `"preset"` in the file, so
you can edit the file while OpenCode runs and apply the change with
`/preset <name>`.

## What it changes

- `agent.model` only. Prompts, tools, permissions, modes, and instructions stay
  as they are.
- Only agents that already exist. A wrong agent id changes nothing and creates
  nothing. OpenCode loads Markdown and `agents` entries after plugin
  transforms, so the plugin refreshes ids from `ctx.agent.list()` briefly
  after load and reloads once to reach them.
- Not the model of the current session. Set `model` in `opencode.jsonc` for
  that one.

## Limits

- The plugin reads the file at load and on `/preset`. After editing the file,
  run `/preset <name>`, or run `/reload` to reload the plugin.
- A file with invalid JSON, or without a `presets` object, applies nothing and
  writes a warning to the log. It never stops an agent from loading.
- Variants come from the provider. The plugin passes an unknown variant
  through, and the provider decides what to do with it.
- Prefer a reasoning-effort variant such as `#low` over one that turns thinking
  off. On a small model, a thinking-off variant repeats the same tool call
  until the turn limit.

## Test

```bash
npm test
```

Next:

```bash
opencode plugin add @vasilvestre/opencode-agent-presets
mkdir -p ~/.config/opencode
printf '%s\n' '{"preset":"cheap","presets":{"cheap":{"explore":"opencode-go/deepseek-v4.1-flash#low"}}}' > ~/.config/opencode/agent-presets.json
```

Then run `/preset` in OpenCode to confirm the plugin sees the file.
