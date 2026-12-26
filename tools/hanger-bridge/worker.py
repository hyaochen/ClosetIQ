"""The model lives in this child process.

Deleting the pipeline inside one process gave almost nothing back (12.8 GB working set stayed after the
release, measured 2026-12-26), so releasing means ending the process. Messages are small tuples over a pipe.
"""
import io


def main(conn):
    try:
        import torch
        from PIL import Image

        from model import Generator

        generator = Generator()
        conn.send(("ready",))
        while True:
            job = conn.recv()
            if job is None:
                break
            cutout_png, category, seeds, prompt = job
            try:
                cutout = Image.open(io.BytesIO(cutout_png)).convert("RGBA")
                torch.cuda.reset_peak_memory_stats()
                embeds, described = generator.embeds[category], False
                if prompt:
                    try:
                        embeds, described = generator.encode(prompt), True
                    except Exception as e:  # noqa: BLE001  the fixed prompt still works
                        print(f"encode failed: {type(e).__name__}", flush=True)
                out = []
                for seed in seeds:
                    buf = io.BytesIO()
                    generator.generate(cutout, embeds, seed).save(buf, format="PNG")
                    out.append((seed, buf.getvalue()))
                peak = torch.cuda.max_memory_allocated() / 1e9
                torch.cuda.empty_cache()
                conn.send(("ok", out, peak, described))
            except Exception as e:  # noqa: BLE001
                torch.cuda.empty_cache()
                conn.send(("error", type(e).__name__))  # type only, no content
    except (EOFError, KeyboardInterrupt):
        pass  # the server went away
    except Exception as e:  # noqa: BLE001
        try:
            conn.send(("error", type(e).__name__))
        except OSError:
            pass
