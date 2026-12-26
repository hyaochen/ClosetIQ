"""FLUX.2 klein loading and inference for the hanger bridge.

The GPU is shared with the resident try-on model, so the transformer is streamed with leaf_level group
offload (about 2.3 GB peak VRAM). The text encoder (about 8 GB of RAM) stays on the CPU for the
per-garment prompts; the four fallback embeddings are stored in embeddings/ and reused.
"""
import gc
import os
from pathlib import Path

os.environ.setdefault("HF_HUB_OFFLINE", "1")  # never download at run time
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("DO_NOT_TRACK", "1")

import torch  # noqa: E402
from PIL import Image  # noqa: E402

from prompts import CATEGORIES, prompt_for, prompt_key  # noqa: E402

REPO = "black-forest-labs/FLUX.2-klein-4B"  # Apache-2.0
REVISION = "e7b7dc27f91deacad38e78976d1f2b499d76a294"
EMBED_DIR = Path(__file__).resolve().parent / "embeddings"
WIDTH, HEIGHT = 832, 1040
GARMENT_BOX = (740, 900)
WALL = (243, 240, 234, 255)


def missing_embeddings():
    return [c for c in CATEGORIES if not (EMBED_DIR / prompt_key(c, REVISION)).exists()]


def build_embeddings():
    """Load only the text encoder (CPU), encode the fixed prompts, save them, free the encoder."""
    from diffusers import Flux2KleinPipeline

    todo = missing_embeddings()
    if not todo:
        return []
    pipe = Flux2KleinPipeline.from_pretrained(
        REPO, revision=REVISION, dtype=torch.bfloat16, local_files_only=True, transformer=None, vae=None
    )
    EMBED_DIR.mkdir(exist_ok=True)
    with torch.no_grad():
        for category in todo:
            embeds = pipe.encode_prompt(prompt_for(category), device="cpu")[0]
            target = EMBED_DIR / prompt_key(category, REVISION)
            torch.save(embeds.cpu(), target.with_suffix(".tmp"))
            target.with_suffix(".tmp").replace(target)
    del pipe
    gc.collect()
    return todo


def compose_input(cutout: Image.Image) -> Image.Image:
    """Centre the transparent cutout on the wall colour, the reference layout the model was tested with."""
    c = cutout.convert("RGBA")
    k = min(GARMENT_BOX[0] / c.width, GARMENT_BOX[1] / c.height)
    c = c.resize((max(1, int(c.width * k)), max(1, int(c.height * k))), Image.LANCZOS)
    canvas = Image.new("RGBA", (WIDTH, HEIGHT), WALL)
    canvas.alpha_composite(c, ((WIDTH - c.width) // 2, (HEIGHT - c.height) // 2))
    return canvas.convert("RGB")


class Generator:
    def __init__(self):
        from diffusers import Flux2KleinPipeline

        build_embeddings()
        self.embeds = {c: torch.load(EMBED_DIR / prompt_key(c, REVISION), weights_only=True) for c in CATEGORIES}
        pipe = Flux2KleinPipeline.from_pretrained(
            REPO,
            revision=REVISION,
            dtype=torch.bfloat16,
            local_files_only=True,
            text_encoder=None,
            tokenizer=None,
        )
        pipe.set_progress_bar_config(disable=True)
        pipe.transformer.enable_group_offload(
            onload_device=torch.device("cuda"),
            offload_device=torch.device("cpu"),
            offload_type="leaf_level",
            use_stream=True,
        )
        pipe.vae.to("cuda")
        self.pipe = pipe
        self.encoder = None

    def encode(self, prompt: str):
        """Embedding of a one-off prompt. The text encoder stays on the CPU (about 8 GB of host RAM)."""
        if self.encoder is None:
            from diffusers import Flux2KleinPipeline

            self.encoder = Flux2KleinPipeline.from_pretrained(
                REPO, revision=REVISION, dtype=torch.bfloat16, local_files_only=True, transformer=None, vae=None
            )
        with torch.no_grad():
            return self.encoder.encode_prompt(prompt, device="cpu")[0]

    def generate(self, cutout: Image.Image, embeds, seed: int) -> Image.Image:
        with torch.no_grad():
            return self.pipe(
                image=compose_input(cutout),
                prompt_embeds=embeds.to("cuda"),
                width=WIDTH,
                height=HEIGHT,
                guidance_scale=1.0,
                num_inference_steps=4,
                generator=torch.Generator("cuda").manual_seed(seed),
            ).images[0]
