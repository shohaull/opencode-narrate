"""Persistent edge-tts WebSocket worker.

Kept alive across replies so we pay Python import and TLS/WebSocket setup
once instead of on every turn. One pre-warmed WebSocket stays ready for 20s
(Microsoft closes idle sockets around 30-40s); each synthesis request consumes
it, streams audio frames immediately as base64 JSON lines, and opens the next
warm socket in the background while audio plays.
"""

import asyncio
import base64
import json
import sys
import time
from typing import Optional

import aiohttp
from edge_tts.config import TTSConfig
from edge_tts.constants import SEC_MS_GEC_VERSION, WSS_HEADERS, WSS_URL
from edge_tts.drm import DRM
from edge_tts.network import SSL_CTX, ws_receive_timeout
from edge_tts.protocol import (
    connect_id,
    date_to_string,
    get_headers_and_data,
    mkssml,
    ssml_headers_plus_data,
)

# Refresh a pre-warmed socket before Microsoft's idle timeout (~30-40s).
WARM_TTL = 20.0
CONNECT_TIMEOUT = 4.0
RECEIVE_TIMEOUT = 4


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


class Worker:
    def __init__(self) -> None:
        self.session: Optional[aiohttp.ClientSession] = None
        self.warm_ws: Optional[aiohttp.ClientWebSocketResponse] = None
        self.warm_at = 0.0
        self.warming = False

    async def ensure_session(self) -> aiohttp.ClientSession:
        if self.session is None or self.session.closed:
            connector = aiohttp.TCPConnector(ssl=SSL_CTX)
            timeout = aiohttp.ClientTimeout(connect=CONNECT_TIMEOUT, sock_connect=CONNECT_TIMEOUT)
            self.session = aiohttp.ClientSession(connector=connector, timeout=timeout, trust_env=True)
        return self.session

    async def open_ws(self) -> aiohttp.ClientWebSocketResponse:
        session = await self.ensure_session()
        url = (
            f"{WSS_URL}&ConnectionId={connect_id()}"
            f"&Sec-MS-GEC={DRM.generate_sec_ms_gec()}"
            f"&Sec-MS-GEC-Version={SEC_MS_GEC_VERSION}"
        )
        ws = await asyncio.wait_for(
            session.ws_connect(
                url,
                compress=15,
                headers=DRM.headers_with_muid(WSS_HEADERS),
                ssl=SSL_CTX,
                **ws_receive_timeout(RECEIVE_TIMEOUT),
            ),
            timeout=CONNECT_TIMEOUT,
        )
        await ws.send_str(
            f"X-Timestamp:{date_to_string()}\r\n"
            "Content-Type:application/json; charset=utf-8\r\n"
            "Path:speech.config\r\n\r\n"
            '{"context":{"synthesis":{"audio":{"metadataoptions":{'
            '"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"'
            '},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n'
        )
        return ws

    async def warm(self) -> None:
        now = time.monotonic()
        if self.warming:
            return
        if self.warm_ws is not None and not self.warm_ws.closed and (now - self.warm_at) < WARM_TTL:
            return
        self.warming = True
        try:
            old = self.warm_ws
            self.warm_ws = None
            if old is not None:
                await old.close()
            ws = await self.open_ws()
            if self.warm_ws is None:
                self.warm_ws = ws
                self.warm_at = time.monotonic()
            else:
                await ws.close()
        except Exception:
            pass
        finally:
            self.warming = False

    async def take_ws(self) -> tuple[aiohttp.ClientWebSocketResponse, bool]:
        ws = self.warm_ws
        age = time.monotonic() - self.warm_at
        self.warm_ws = None
        if ws is not None and not ws.closed and age < WARM_TTL:
            return ws, True
        if ws is not None:
            await ws.close()
        return await self.open_ws(), False

    async def synth(
        self,
        req_id: str,
        text: str,
        voice: str,
        rate: str,
        volume: str,
        pitch: str,
    ) -> None:
        cfg = TTSConfig(voice, rate, volume, pitch, "SentenceBoundary")
        ssml = ssml_headers_plus_data(connect_id(), date_to_string(), mkssml(cfg, text))

        for attempt in range(2):
            ws, was_warm = await self.take_ws()
            got_audio = False
            try:
                await ws.send_str(ssml)
                while True:
                    # Fail fast if a pre-warmed socket silently wedged before first audio.
                    wait = 2.0 if (was_warm and not got_audio) else float(RECEIVE_TIMEOUT)
                    try:
                        msg = await asyncio.wait_for(ws.receive(), timeout=wait)
                    except asyncio.TimeoutError:
                        raise TimeoutError("edge-tts receive timeout")

                    if msg.type == aiohttp.WSMsgType.TEXT:
                        encoded = msg.data.encode("utf-8")
                        params, _ = get_headers_and_data(encoded, encoded.find(b"\r\n\r\n"))
                        if params.get(b"Path") == b"turn.end":
                            break
                    elif msg.type == aiohttp.WSMsgType.BINARY:
                        if len(msg.data) < 2:
                            continue
                        hlen = int.from_bytes(msg.data[:2], "big")
                        params, data = get_headers_and_data(msg.data, hlen)
                        if (
                            params.get(b"Path") == b"audio"
                            and params.get(b"Content-Type") == b"audio/mpeg"
                            and data
                        ):
                            got_audio = True
                            emit({"id": req_id, "chunk": base64.b64encode(data).decode("ascii")})
                    elif msg.type in (
                        aiohttp.WSMsgType.CLOSE,
                        aiohttp.WSMsgType.CLOSING,
                        aiohttp.WSMsgType.CLOSED,
                        aiohttp.WSMsgType.ERROR,
                    ):
                        break
                if got_audio:
                    emit({"id": req_id, "done": True, "warm": was_warm})
                    return
                raise RuntimeError("edge-tts closed before sending audio")
            except Exception as err:
                # A pre-warmed socket can expire or stall right before send; retry once on a fresh one.
                if attempt == 0 and not got_audio and was_warm:
                    continue
                emit({"id": req_id, "error": str(err)})
                return
            finally:
                await ws.close()

    async def close(self) -> None:
        if self.warm_ws is not None:
            await self.warm_ws.close()
            self.warm_ws = None
        if self.session is not None and not self.session.closed:
            await self.session.close()


async def main() -> None:
    worker = Worker()
    warm_task: Optional[asyncio.Task] = asyncio.create_task(worker.warm())
    emit({"ready": True})

    loop = asyncio.get_running_loop()
    try:
        while True:
            line = await loop.run_in_executor(None, sys.stdin.readline)
            if not line:
                break
            line = line.strip()
            if not line:
                continue
            msg = json.loads(line)
            op = msg.get("op")
            if op == "warm":
                if warm_task is None or warm_task.done():
                    warm_task = asyncio.create_task(worker.warm())
            elif op == "synth":
                await worker.synth(
                    str(msg["id"]),
                    msg["text"],
                    msg.get("voice", "en-US-AvaNeural"),
                    msg.get("rate", "+0%"),
                    msg.get("volume", "+0%"),
                    msg.get("pitch", "+0Hz"),
                )
                # Pre-warm the next connection while audio finishes playing.
                if warm_task is None or warm_task.done():
                    warm_task = asyncio.create_task(worker.warm())
    finally:
        await worker.close()


if __name__ == "__main__":
    asyncio.run(main())
