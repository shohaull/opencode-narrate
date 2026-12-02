# opencode-narrate

An OpenCode plugin that directly reads each completed assistant reply aloud.

The plugin cleans markdown, code blocks, tables, links, and paths before it sends the reply to the speech backend. It makes no second model call. Use the global [`sybau` skill](#better-tts-writing-with-sybau) when you want the model to write a response that sounds natural aloud.

Built for OpenCode v2. This is a local plugin, not an npm package.

## Install

Clone the repository and add its absolute path to OpenCode:

```sh
git clone https://github.com/shohaull/opencode-narrate.git ~/.config/opencode/plugins/narrate
cd ~/.config/opencode/plugins/narrate
npm install
```

Add the plugin to `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": [
    {
      "package": "file:///home/YOU/.config/opencode/plugins/narrate",
      "options": {
        "voice": "en-US-AvaNeural",
        "edge": { "volume": "-50%" }
      }
    }
  ]
}
```

OpenCode reloads the plugin when the configuration changes. You need `python3` and an audio player. On Linux, install `ffplay`, `mpg123`, `mpv`, `paplay`, or `aplay`. On macOS, use `afplay`.

## What you hear

Given:

```md
## Result

I fixed the login bug in `src/auth.ts` and added a regression test.
Next: run `npm test`, then deploy.
```

You hear: "Result. I fixed the login bug in auth dot t s and added a regression test. Next, run npm test, then deploy."

Code blocks and tables are omitted. Paths collapse to their filename, links retain their label, and formatting becomes natural sentence pauses.

## Better TTS writing with sybau

The global `sybau` skill writes a concise response that sounds natural aloud. OpenCode only loads it when you invoke `@sybau` or say `sybau`. Say `sybau off` to return to ordinary output.

`sybau` changes the model response. This plugin reads it without another model call.

## Commands

| Command | Effect |
| --- | --- |
| `/tts-on` | Speak completed replies automatically (default) |
| `/tts-off` | Stop speaking completed replies automatically |
| `/tts-speak <text>` | Speak arbitrary text now |
| `/tts-repeat` | Speak the last reply again |
| `/tts-voices` | List voices the active backend offers |
| `/tts-test` | Speak a short sample through the active backend |

Automatic narration state persists across restarts.

## Speed

With edge-tts, the plugin keeps a Python worker and a WebSocket ready. It streams MP3 frames into `ffplay`, `mpv`, or `mpg123`. On this machine, the first frame arrives about 200 milliseconds after the reply ends.

`afplay`, `paplay`, `aplay`, custom players, and OpenAI-compatible endpoints use a temporary file.

## Backends

### edge-tts

The default backend uses Microsoft Edge neural voices. The default voice is `en-US-AvaNeural`. On first use, the plugin creates `~/.config/opencode/narrate-venv` and installs `edge-tts`. Set `edge.command` to use an existing installation.

```jsonc
{
  "backend": "edge-tts",
  "voice": "en-US-AvaNeural",
  "edge": {
    "rate": "+0%",
    "volume": "-50%",
    "pitch": "+0Hz"
  }
}
```

### OpenAI-compatible speech

Any endpoint with `POST /v1/audio/speech` works. This includes OpenAI, LocalAI, openedai-speech, and [9router](https://github.com/decolua/9router).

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

`apiKey` works inline. Use `apiKeyEnv` to keep a credential out of the configuration file.

## Configuration

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Start with automatic narration on |
| `maxChars` | `1200` | Maximum cleaned reply length spoken |
| `backend` | `"edge-tts"` | `"edge-tts"` or `"openai"` |
| `voice` | `"en-US-AvaNeural"` | Voice for the active backend |
| `debug` | `false` | Log narration diagnostics |
| `player` | auto | Player arguments, for example `['ffplay', '-nodisp', '-autoexit', '-loglevel', 'quiet']` |
| `edge.command` | managed venv | edge-tts arguments, for example `['python3', '-m', 'edge_tts']` |
| `edge.rate` | `+0%` | Speech rate |
| `edge.volume` | `+0%` | Voice volume. Use a signed percent, for example `-50%` |
| `edge.pitch` | `+0Hz` | Voice pitch |
| `openai.baseURL` | `http://localhost:20128/v1` | Speech endpoint base URL |
| `openai.model` | `"tts-1"` | Speech model name |
| `openai.voice` | `"alloy"` | Voice name |
| `openai.apiKey` | none | Inline API key |
| `openai.apiKeyEnv` | none | Environment variable containing an API key |
| `openai.extra` | none | Extra request body fields |

## How it works

1. `session.text.started` opens the edge-tts WebSocket while the model writes.
2. `experimental.idle` reads the last assistant reply when the session finishes.
3. The reply is cleaned locally and cut at a sentence boundary if it exceeds `maxChars`.
4. The active backend synthesizes it and plays it in order.

If speech fails, the plugin logs one error and does not interrupt the session.

## Troubleshooting

Set `debug` to `true` and inspect the OpenCode log.

| Symptom | Fix |
| --- | --- |
| No sound, no error | Install `ffplay` or set `player` to an installed player |
| edge-tts install fails | Install `edge-tts` yourself and set `edge.command` to `["edge-tts"]` |
| Wrong language or accent | Set `voice`, then run `/tts-voices` |
| Replies are too long | Lower `maxChars` or invoke `@sybau` |
| Speech endpoint returns 4xx | Configure credentials on the endpoint or through `openai.apiKeyEnv` |
| Commands are missing | Check the absolute `package` path in `opencode.jsonc` |

## Development

```sh
npm install
npm run typecheck
npm run check
npm run bench
npm run latency
```

`npm run check` exercises every command without OpenCode. `npm run bench` confirms that narration makes no model call. `npm run latency` measures edge-tts.

## License

MIT
