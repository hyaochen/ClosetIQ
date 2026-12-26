# hanger-bridge

Host-side GPU service for the AI hanger pictures (T-CL-030). `closet-api` sends the transparent cutout of a
garment and its category; FLUX.2 klein 4B (Apache-2.0, runs locally) returns two candidate pictures of it
hanging on a hanger. Before that the cutout is sent to Claude (the account holder's subscription, `claude -p`,
`describe.py`) for a one-line description of the garment; the picture itself is generated locally.

```
closet-api --HTTP, Bearer--> host 127.0.0.1:8767 (server.py, FastAPI) --> Flux2KleinPipeline (CUDA)
```

- `POST /generate` JSON `{ "image": "<base64 transparent png/webp>", "category": "TOP|OUTERWEAR|BOTTOM|DRESS", "seeds": [a, b] }`
  (`seeds` optional: two different integers 0..2147483647, otherwise 400; the api sends new ones on "regenerate")
  returns `{ "candidates": [ { "seed": 1, "image": "<base64 png 832x1040>" }, ... ] (seeds 1 and 4 when none are sent), "described": true, "ms": 12345 }`.
  `GET /health` is the ping (`loaded`, `busy`, `waiting`). Both need the Bearer token.
- Loopback only (any other bind address is refused), one generation at a time, two may wait (then 429).
- The pictures are display only. Try-on and the collage canvas keep using the cutout.
- Colour correction happens in the api (`apps/api/src/lib/hanger-color.ts`), which has the rembg sidecar for the mask.
- Prompts are built from that description (`prompt_from`). When it fails, the fixed category prompt is used and the
  log line says `described=False`. Settings: `HANGER_DESCRIBE_MODEL` (sonnet), `HANGER_DESCRIBE_TIMEOUT_S` (90), `CLAUDE_BIN`. Those fixed prompts never name garment parts: the model paints what is named.
- The subscription is for the account holder only, so `HANGER_ALLOWED_USER_IDS` must not list anyone else.
- GPU: the transformer is streamed with leaf_level group offload (about 2.3 GB peak), so the resident try-on
  model is not affected. The text encoder (about 8 GB RAM) stays on the CPU and is freed with the
  model; the four fallback embeddings are precomputed (`embeddings/`, gitignored).
- The model is loaded on first use in a child process (`worker.py`), which is ended after 10 idle minutes
  (`HANGER_IDLE_SECONDS`). While loaded it holds about 21 GB of host RAM (text encoder included); releasing inside one process did not
  give that back, ending the process does.
- Offline: `HF_HUB_OFFLINE=1` is set by default; nothing is downloaded at run time.

## Setup (once)

Needs about 15 GB of model files in the Hugging Face cache (revision pinned in `model.py`) and a CUDA torch.
From the repo root:

```
python -m venv tools/hanger-bridge/.venv
tools/hanger-bridge/.venv/Scripts/python.exe -m pip install torch==2.14.1 --index-url https://download.pytorch.org/whl/cu130
tools/hanger-bridge/.venv/Scripts/python.exe -m pip install -r tools/hanger-bridge/requirements.lock.txt --extra-index-url https://download.pytorch.org/whl/cu130
# only if the model is not cached yet (about 15 GB):
tools/hanger-bridge/.venv/Scripts/python.exe -c "from huggingface_hub import snapshot_download; snapshot_download('black-forest-labs/FLUX.2-klein-4B', revision='e7b7dc27f91deacad38e78976d1f2b499d76a294')"
tools/hanger-bridge/.venv/Scripts/python.exe tools/hanger-bridge/precompute_prompts.py
node tools/hanger-bridge/setup-token.mjs     # writes bridge.config.json and ../../.env.ai (HANGER_BRIDGE_TOKEN), never prints it
```

## Run

```
powershell -NoProfile -ExecutionPolicy Bypass -File tools/hanger-bridge/start-bridge.ps1   # foreground, appends to bridge.log
```

Not registered as a logon task; `register-task.ps1.txt` has the commands for the account holder.
Accounts that may generate: `HANGER_ALLOWED_USER_IDS` in `.env.ai`, or `AI_ALLOWED_USER_IDS` when it is not set.
The bridge being down is safe: generation is hidden within 60 s, existing hanger pictures keep working.

Unit test (no GPU): `python -m unittest test_prompts test_describe test_seeds` inside this folder.
