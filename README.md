# opencode-narrate

An OpenCode plugin that reads each assistant reply aloud.

By default it speaks the reply itself, cleaned of markdown and code, with no model call in the way. That is the fast path: the text goes straight to the speech backend, so the only delay is synthesis. Optional modes rewrite the reply into tighter spoken prose through a second model, which sounds better and costs about a second more.

Built for OpenCode v2 (`@opencode/plugin`, `Plugin.define` plus `setup(ctx)`).

This is a local plugin. It is not published to npm, and `package.json` sets `"private": true` so it cannot be published by accident.

## Install

Clone the repo somewhere permanent, then point OpenCode at that path.

```sh
git clone https://github.com/shohaull/opencode-narrate.git ~/.config/opencode/plugins/narrate
```

Install its one dependency:

```sh
cd ~/.config/opencode/plugins/narrate
npm install
```

Add it to `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": [
    {
      "package": "file:///home/YOU/.config/opencode/plugins/narrate",
      "options": {
        "voice": "en-US-AvaNeural"
      }
    }
  ]
}
```

Use an absolute path. `~` is not expanded here. Restart OpenCode afterwards.

To update, `git pull` inside that checkout and restart. There is no build step: OpenCode loads `src/index.ts` directly.

You need `python3` and one audio player, either `afplay` on macOS or `ffplay`, `mpg123`, `mpv`, `paplay`, `aplay` elsewhere.

## What you hear

Given this reply:

```
## Result

I fixed the login bug in `src/auth.ts` and added a regression test.
Next: run `npm test`, then deploy.
```

In the default `read` mode you hear the reply itself: "Result. I fixed the login bug in auth dot t s and added a regression test. Next, run npm test, then deploy."

`summary` mode speaks something tighter instead: "Fixed the login bug and added a regression test. Next, run the tests and deploy."

Either way, code blocks, diffs, file paths, and tables never reach the voice. Paths collapse to the filename, links become "link", and fenced blocks become "code block omitted".

## Using the commands

Plugin commands are listed in the command palette and run when you submit the line. They take no autocompletion, and the palette cannot suggest their arguments. Type the argument after the command name and press Enter.

```sh
/tts-mode brief
/tts-speak the build finished
```

Each command answers with one short message in the session, so you can see it ran. If a command fails, the failure is shown the same way rather than disappearing into the log.

## Modes

A mode decides whether a model rewrites the reply before it is spoken, and how long the result may be.

| Mode | Model call | What you hear |
| --- | --- | --- |
| `read` (default) | No | The reply as written, with markdown, code, and paths reduced to speech |
| `summary` | Yes | Two or three sentences with the decisions, facts, and next action |
| `full` | Yes | The whole reply, with code and paths replaced by short spoken phrases |
| `brief` | Yes | One sentence with the main outcome |

`read` is the default because it is fast. The reply goes to the speech backend the moment it lands, with no round trip to a model first.

```sh
/tts-mode read      # fastest, speaks the reply itself
/tts-mode summary   # one model call, tighter prose
```

Run `/tts-mode` with no argument to list what is available.

### Speed

Measured on this machine against edge-tts, time from a finished reply to the first word of audio:

| Path | Time to first audio |
| --- | --- |
| `read` mode, first sentence played while the rest synthesizes | ~1.3 s |
| `read` mode, whole reply in one request | ~1.6 s |
| `summary` mode | adds one model round trip |

Nearly all of that second is the edge-tts service itself: a request costs about 1.3 s before it returns any audio, and that cost barely changes with the length of the text. A 7-character request and a 300-character request both take about 1.3 s. The plugin therefore sends the first sentence alone and the remainder as a second request in parallel, then plays them in order, so sound starts after one request instead of all of them.

A local speech engine is the only way to go faster. `narrate` will use one if you point a backend at it.

### Custom modes

Add your own under `options.modes`. Each key becomes a `/tts-mode` target. A key that matches a built-in replaces it and keeps that mode's `maxChars` unless you set one.

Set `"raw": true` to make a mode skip the model entirely and speak the reply as written. A raw mode ignores `prompt`.

```jsonc
{
  "package": "file:///home/YOU/.config/opencode/plugins/narrate",
  "options": {
    "mode": "commits",
    "modes": {
      "commits": {
        "prompt": "Summarize this reply as if reading a changelog aloud: one sentence per user-visible change, no file names, no code.",
        "maxChars": 500
      },
      "risks": {
        "prompt": "Speak only the risks and broken assumptions the developer must fix. Say there is nothing to flag if there is not."
      },
      "terse": {
        "raw": true,
        "maxChars": 400
      }
    }
  }
}
```

## Commands

| Command | Effect |
| --- | --- |
| `/tts-on` | Speak replies automatically (default) |
| `/tts-off` | Stop speaking automatically |
| `/tts-mode <name>` | Switch mode. No argument lists the available modes |
| `/tts-speak <text>` | Speak arbitrary text now |
| `/tts-repeat` | Speak the last reply again |
| `/tts-voices` | List voices the active backend offers |
| `/tts-test` | Speak a short sample through the active backend |

On/off state and the active mode persist across restarts.

## Backends

### edge-tts

The default. Microsoft Edge neural voices through the free `edge-tts` CLI. Default voice `en-US-AvaNeural`, and any voice from `edge-tts --list-voices` works in any language.

On first use the plugin creates a venv at `~/.config/opencode/narrate-venv` and installs `edge-tts` there once. To use an install you already have, set `edge.command`.

```jsonc
{
  "backend": "edge-tts",
  "voice": "en-US-AvaNeural",
  "edge": { "rate": "+10%", "volume": "+0%", "pitch": "+0Hz" }
}
```

### OpenAI-compatible speech

Any server that implements `POST /v1/audio/speech`: OpenAI, LocalAI, openedai-speech, or a router such as [9router](https://github.com/decolua/9router) on `http://localhost:20128/v1`.

```jsonc
{
  "backend": "openai",
  "voice": "alloy",
  "openai": {
    "baseURL": "http://localhost:20128/v1",
    "model": "tts-1",
    "voice": "alloy",
    "apiKeyEnv": "OPENAI_API_KEY",
    "extra": { "response_format": "mp3" }
  }
}
```

`apiKey` works inline, but `apiKeyEnv` keeps secrets out of config files. `extra` merges into the request body for provider-specific fields. If the route needs an upstream credential, that belongs on the server: point `baseURL` at a route that is already authenticated.

## Configuration

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Start with automatic narration on |
| `mode` | `"read"` | Mode name from the resolved mode table |
| `model` | session model | Summarizer as `"providerID/modelID"` |
| `backend` | `"edge-tts"` | `"edge-tts"` or `"openai"` |
| `voice` | `"en-US-AvaNeural"` | Voice for the active backend |
| `debug` | `false` | Log each step to the OpenCode log |
| `modes` | built-ins | Custom or overriding modes |
| `player` | auto | Player argv, for example `["ffplay", "-nodisp", "-autoexit", "-loglevel", "quiet"]` |
| `edge.command` | managed venv | edge-tts argv, for example `["python3", "-m", "edge_tts"]` |
| `edge.rate` | `+0%` | edge-tts speaking rate |
| `edge.volume` | `+0%` | edge-tts volume |
| `edge.pitch` | `+0Hz` | edge-tts pitch |
| `openai.baseURL` | `http://localhost:20128/v1` | Speech endpoint base |
| `openai.model` | `"tts-1"` | Speech model name |
| `openai.voice` | `"alloy"` | Voice name |
| `openai.apiKey` | none | Inline key |
| `openai.apiKeyEnv` | none | Name of an env var holding the key |
| `openai.extra` | none | Extra request body fields |

## How it works

1. `ctx.session.hook("experimental.idle")` fires when a session finishes a reply.
2. The last assistant message is read with `ctx.session.context`.
3. The text is cleaned of markdown, code, and paths. A `raw` mode stops here; a prompt mode sends it through `ctx.experimental.generate.text` first, using `model` or the session's own model.
4. The text is split into two chunks, the first sentence and the rest. Both are synthesized in parallel and played in order, so sound starts after one request instead of after all of them.

If the rewriter fails, the reply is spoken truncated rather than dropped. If speech fails, the plugin logs one line and stays silent instead of interrupting your session.

Commands live in `src/commands.ts` as a table of name, description, and a function over the arguments after the name. `src/index.ts` wires that table to session state.

## Troubleshooting

Set `debug` to `true` and check the OpenCode log.

| Symptom | Fix |
| --- | --- |
| No sound, no error | No player found. Set `player` to one that exists |
| edge-tts install fails | Install `edge-tts` yourself and set `edge.command` to `["edge-tts"]` |
| Wrong language or accent | Set `voice`, and run `/tts-voices` for the list |
| Replies feel too long | Lower `maxChars` on the mode, or use `brief` |
| Speech request returns 4xx | The endpoint needs credentials on the server side |
| Commands are not listed | The `package` path in `opencode.jsonc` is wrong or not absolute. Restart OpenCode |

## Development

```sh
npm install
npm run typecheck   # tsc --noEmit
npm run check       # drives every command handler and asserts what the user sees
npm run bench       # proves the default mode makes no model call, and times text cleanup
npm run latency     # times time-to-first-audio against the live speech backend
```

`npm run check` runs without OpenCode: it builds a minimal host, registers the commands, and fails if any command answers with an empty or missing message. `npm run latency` needs the edge-tts environment, so it is the one to run after changing the speech path.

## License

MIT
