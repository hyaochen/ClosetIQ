"""Run once after setup (and after prompts.py changes): computes and stores the prompt embeddings."""
import time

from model import build_embeddings

t0 = time.time()
done = build_embeddings()
print(f"computed {len(done)} prompt embeddings in {time.time() - t0:.1f}s")
