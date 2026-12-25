"""Starts `rembg` with memory-lean onnxruntime session options.

bria-rmbg (RMBG 2.0) peaks at about 13.5 GiB on CPU with onnxruntime defaults. Turning off the
CPU memory arena, the memory pattern planner and graph optimisation brings the peak to about
6.6 GiB and releases most of it after each image (measured 2026-12-25, about 10 s per image on
4 threads). rembg 2.0.85 has no option for this, so SessionOptions is wrapped before rembg loads.
"""
import sys

import onnxruntime as ort

_Base = ort.SessionOptions


def _lean_session_options():
    options = _Base()
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    options.intra_op_num_threads = 4
    options.inter_op_num_threads = 1
    return options


ort.SessionOptions = _lean_session_options

from rembg.cli import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())
