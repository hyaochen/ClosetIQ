"""ClosetIQ hanger-bridge: host-side hanger picture generation (FLUX.2 klein, local GPU).

The cutout is first described in one line by the account holder's Claude subscription (describe.py).

Binds loopback only, Bearer token, one generation at a time (short wait queue). Pictures are processed in
memory: nothing is written to disk and no image content is logged (one line per call: time, route, status, ms).
The model is loaded on first use in a child process, which is ended after 10 idle minutes.
"""
import asyncio
import base64
import binascii
import hmac
import io
import json
import multiprocessing
import os
import sys
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from PIL import Image

import worker
from describe import describe
from prompts import CATEGORIES, prompt_from
from seeds import parse_seeds

HERE = Path(__file__).resolve().parent

cfg = {}
try:
    cfg = json.loads((HERE / "bridge.config.json").read_text(encoding="utf8"))
except Exception:
    pass

TOKEN = os.environ.get("HANGER_BRIDGE_TOKEN") or cfg.get("token", "")
PORT = int(os.environ.get("HANGER_BRIDGE_PORT") or cfg.get("port", 8767))
HOST = os.environ.get("HANGER_BRIDGE_HOST") or cfg.get("host", "127.0.0.1")
# fixed pair, picked on the 8 reference garments (seed 0 came out yellow across the board)
SEEDS = [int(s) for s in os.environ.get("HANGER_SEEDS", "1,4").split(",")]
IDLE_S = int(os.environ.get("HANGER_IDLE_SECONDS", "600"))
TIMEOUT_S = int(os.environ.get("HANGER_TIMEOUT_S", "570"))
MAX_BYTES = 8 * 1024 * 1024
MAX_SIDE = 4096
MAX_IN_FLIGHT = 3  # one running + two waiting

if len(TOKEN) < 32:
    sys.exit("[hanger-bridge] token missing or too short. Run: node tools/hanger-bridge/setup-token.mjs")
if HOST not in ("127.0.0.1", "::1", "localhost"):
    sys.exit("[hanger-bridge] refusing to bind a non-loopback address; use 127.0.0.1")

state = {"busy": False, "waiting": 0, "last_used": time.time(), "load_s": None}
model_lock = threading.Lock()  # held for loading, generating and releasing


class Worker:
    """Child process that holds the model; ending it is how memory is really given back."""

    def __init__(self, timeout: float):
        ctx = multiprocessing.get_context("spawn")
        self.conn, child = ctx.Pipe()
        self.process = ctx.Process(target=worker.main, args=(child,), daemon=True)
        self.process.start()
        child.close()
        try:
            reply = self.receive(timeout)
        except (TimeoutError, EOFError, OSError):
            self.stop(kill=True)
            raise
        if reply[0] != "ready":
            self.stop()
            raise RuntimeError(f"model load failed: {reply[1]}")

    def receive(self, timeout: float):
        if not self.conn.poll(timeout):
            raise TimeoutError
        return self.conn.recv()

    def alive(self) -> bool:
        return self.process.is_alive()

    def stop(self, kill: bool = False):
        try:
            if not kill:
                self.conn.send(None)
                self.process.join(30)
        except OSError:
            pass
        if self.process.is_alive():
            self.process.kill()
            self.process.join(10)
        self.conn.close()


holder = {"worker": None}


def log(route: str, status: int, ms: int, note: str = ""):
    ts = time.strftime("%Y-%m-%dT%H:%M:%S")
    print(f"{ts} {route} {status} {ms}ms {note}".rstrip(), flush=True)


def release_if_idle(now: float) -> bool:
    if holder["worker"] is None or now - state["last_used"] < IDLE_S:
        return False
    if not model_lock.acquire(blocking=False):
        return False
    try:
        if holder["worker"] is None or state["waiting"]:
            return False
        holder["worker"].stop()
        holder["worker"] = None
        print("model released after idle", flush=True)
        return True
    finally:
        model_lock.release()


def reaper():
    while True:
        time.sleep(min(30, max(1, IDLE_S)))
        release_if_idle(time.time())


@asynccontextmanager
async def lifespan(_: FastAPI):
    threading.Thread(target=reaper, daemon=True).start()
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


def authed(req: Request) -> bool:
    h = req.headers.get("authorization", "")
    given = h[7:] if h.startswith("Bearer ") else ""
    return hmac.compare_digest(given.encode(), TOKEN.encode())


def decode_image(b64: str) -> Image.Image:
    try:
        raw = base64.b64decode(b64, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("bad base64")
    if not raw or len(raw) > MAX_BYTES:
        raise ValueError("empty or over 8MB")
    img = Image.open(io.BytesIO(raw))
    if img.format not in ("PNG", "WEBP"):
        raise ValueError("must be a transparent png or webp")
    if max(img.size) > MAX_SIDE:
        raise ValueError(f"side over {MAX_SIDE}px")
    return img.convert("RGBA")


def run(cutout: Image.Image, category: str, seeds: list[int]):
    deadline = time.time() + TIMEOUT_S  # the api gives up at 600 s: describing, loading and generating share this
    described = describe(cutout)
    prompt = prompt_from(category, described) if described else None
    with model_lock:
        state["busy"] = True
        try:
            if holder["worker"] is None or not holder["worker"].alive():
                t0 = time.time()
                holder["worker"] = Worker(max(1, deadline - time.time()))
                state["load_s"] = round(time.time() - t0, 1)
                print(f"model loaded in {state['load_s']}s", flush=True)
            png = io.BytesIO()
            cutout.save(png, format="PNG")
            w = holder["worker"]
            try:
                w.conn.send((png.getvalue(), category, seeds, prompt))
                reply = w.receive(max(1, deadline - time.time()))
            except (TimeoutError, EOFError, OSError):
                w.stop(kill=True)  # stuck or dead: the next request starts a fresh one
                holder["worker"] = None
                raise
            if reply[0] != "ok":
                raise RuntimeError(reply[1])
            out = [{"seed": seed, "image": base64.b64encode(data).decode()} for seed, data in reply[1]]
            return out, reply[2], reply[3]
        finally:
            state["busy"] = False
            state["last_used"] = time.time()


@app.get("/health")
async def health(req: Request):
    if not authed(req):
        return JSONResponse({"error": "unauthorized"}, status_code=401)
    return JSONResponse(
        {
            "ok": True,
            "model": "flux2-klein-4b",
            "loaded": holder["worker"] is not None and holder["worker"].alive(),
            "busy": state["busy"],
            "waiting": state["waiting"],
            "loadSeconds": state["load_s"],
        }
    )


@app.post("/generate")
async def generate(req: Request):
    t0 = time.time()

    def ms():
        return int((time.time() - t0) * 1000)

    if not authed(req):
        log("POST /generate", 401, ms())
        return JSONResponse({"error": "unauthorized"}, status_code=401)
    body = await req.body()
    if len(body) > MAX_BYTES * 2:
        log("POST /generate", 413, ms())
        return JSONResponse({"error": "too large"}, status_code=413)
    try:
        j = json.loads(body)
        category = str(j.get("category", ""))
        if category not in CATEGORIES:
            raise ValueError("category must be one of " + ", ".join(CATEGORIES))
        cutout = decode_image(str(j.get("image", "")))
        seeds = parse_seeds(j.get("seeds"), SEEDS)
    except Exception as e:  # noqa: BLE001
        log("POST /generate", 400, ms())
        return JSONResponse({"error": "bad request", "detail": str(e)[:120]}, status_code=400)
    del body

    if state["waiting"] >= MAX_IN_FLIGHT:
        log("POST /generate", 429, ms())
        return JSONResponse({"error": "busy"}, status_code=429)
    state["waiting"] += 1
    try:
        candidates, peak, described = await asyncio.to_thread(run, cutout, category, seeds)  # run() enforces TIMEOUT_S
    except TimeoutError:
        log("POST /generate", 504, ms())
        return JSONResponse({"error": "timeout"}, status_code=504)
    except Exception as e:  # noqa: BLE001
        log("POST /generate", 502, ms(), type(e).__name__)  # type only, no content
        return JSONResponse({"error": "exec"}, status_code=502)
    finally:
        state["waiting"] -= 1
    log("POST /generate", 200, ms(), f"peakGB={peak:.1f} described={described}")
    return JSONResponse({"candidates": candidates, "described": described, "ms": ms()})


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning", access_log=False)
