# opencode-narrate

An OpenCode plugin that directly reads each completed assistant reply aloud.

The plugin cleans markdown, code blocks, tables, links, and paths into speakable prose, then sends the result straight to the selected speech backend. It never makes a second model call or rewrites a reply. Use the global [`sybau` skill](#better-tts-writing-with-sybau) when you want the model's original response to be especially natural to hear.

Built for OpenCode v2 (`@opencode/plugin`, `Plugin.define` plus `setup(ctx)`). This is a local plugin, not an npm package.

## Install

Clone the repository somewhere permanent and point OpenCode at that absolute path:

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

OpenCode watches configuration changes and reloads the plugin automatically. You need `python3` and an audio player: `ffplay`, `mpg123`, `mpv`, `paplay`, or `aplay` on Linux, or `afplay` on macOS.

## What you hear

Given:

```md
## Result

I fixed the login bug in `src/auth.ts` and added a regression test.
Next: run `npm test`, then deploy.
```

You hear: “Result. I fixed the login bug in auth dot t s and added a regression test. Next, run npm test, then deploy.”

Code blocks and tables are omitted. Paths collapse to their filename, links retain their label, and formatting becomes natural sentence pauses.

## Better TTS writing with sybau

The global manual-only `sybau` skill tells the model to write its *normal answer* in concise, conversational prose designed to sound good aloud. Invoke it with `@sybau` or by saying `sybau` in your request. Say `sybau off` to stop using it and return to ordinary output.

`sybau` changes the response the model writes; this plugin simply reads that response directly. Keeping those concerns separate preserves fast narration and avoids a second model call.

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

With edge-tts, the plugin keeps a Python worker alive, pre-warms its WebSocket when a reply starts, and streams MP3 frames directly into `ffplay`, `mpv`, or `mpg123`. On this machine the direct path reaches its first audio frame in roughly 200–230 ms after a finished reply.

Players that cannot stream MP3 from standard input (`afplay`, `paplay`, `aplay`, or a custom `player`) use a temporary file instead. OpenAI-compatible speech endpoints also use a temporary file.

## Backends

### edge-tts

The default backend uses Microsoft Edge neural voices. The default voice is `en-US-AvaNeural`. On first use, the plugin creates `~/.config/opencode/narrate-venv` and installs `edge-tts` there. To use an existing installation, set `edge.command`.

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

Any endpoint that implements `POST /v1/audio/speech` works, including OpenAI, LocalAI, openedai-speech, and a router such as [9router](https://github.com/decolua/9router).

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

`apiKey` also works inline, but `apiKeyEnv` keeps a credential out of config files.

## Configuration

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Start with automatic narration on |
| `maxChars` | `1200` | Maximum cleaned reply length spoken |
| `backend` | `"edge-tts"` | `"edge-tts"` or `"openai"` |
| `voice` | `"en-US-AvaNeural"` | Voice for the active backend |
| `debug` | `false` | Log narration diagnostics |
| `player` | auto | Player argv, e.g. `['ffplay', '-nodisp', '-autoexit', '-loglevel', 'quiet']` |
| `edge.command` | managed venv | edge-tts argv, e.g. `['python3', '-m', 'edge_tts']` |
| `edge.rate` | `+0%` | Speaking rate |
| `edge.volume` | `+0%` | Voice volume; signed percent required, e.g. `-50%` |
| `edge.pitch` | `+0Hz` | Voice pitch |
| `openai.baseURL` | `http://localhost:20128/v1` | Speech endpoint base URL |
| `openai.model` | `"tts-1"` | Speech model name |
| `openai.voice` | `"alloy"` | Voice name |
| `openai.apiKey` | none | Inline API key |
| `openai.apiKeyEnv` | none | Environment variable containing an API key |
| `openai.extra` | none | Extra request body fields |

## How it works

1. `session.text.started` pre-warms the edge-tts WebSocket while the model is generating.
2. `experimental.idle` reads the last assistant reply when the session finishes.
3. The reply is cleaned locally and cut at a sentence boundary if it exceeds `maxChars`.
4. The active backend synthesizes it and plays it in order.

If speech fails, the plugin logs one error and stays silent rather than interrupting the session.

## Troubleshooting

Set `debug` to `true` and inspect the OpenCode log.

| Symptom | Fix |
| --- | --- |
| No sound, no error | Install `ffplay` or set `player` to an installed player |
| edge-tts install fails | Install `edge-tts` yourself and set `edge.command` to `["edge-tts"]` |
| Wrong language or accent | Set `voice`, then run `/tts-voices` |
| Replies are too long | Lower `maxChars` or invoke `@sybau` for naturally concise prose |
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

`npm run check` exercises every command without an OpenCode service. `npm run bench` confirms direct narration never makes a model call. `npm run latency` measures the live edge-tts path.

## License

MIT
