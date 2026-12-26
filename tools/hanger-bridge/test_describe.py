"""python -m unittest test_describe  (no torch, no Claude call)"""
import json
import os
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

from describe import child_env, describe, parse, run_claude
from prompts import CATEGORIES, prompt_from

GOOD = {"subject": "A cropped grey camisole with thin straps and no sleeves", "length": "cropped", "sleeveless": True, "hood": False, "trouser_legs": False, "asymmetric": False}


class DescribeTest(unittest.TestCase):
    def test_parse(self):
        d = parse("```json\n" + json.dumps(GOOD) + "\n```")
        self.assertEqual(d["subject"], "cropped grey camisole with thin straps and no sleeves")
        for bad in ("", "sorry", "{oops}", "[]", json.dumps({**GOOD, "length": "huge"}), json.dumps({**GOOD, "subject": "灰色"}), json.dumps({"length": "cropped"})):
            self.assertIsNone(parse(bad), bad)
        long = parse(json.dumps({**GOOD, "subject": "shirt\n{x} <b> " * 90, "hood": "yes"}))
        self.assertLessEqual(len(long["subject"]), 220)
        self.assertNotRegex(long["subject"], r"[<>{}\n]")
        self.assertFalse(long["hood"])

    def test_prompt(self):
        d = parse(json.dumps(GOOD))
        for c in CATEGORIES:
            p = prompt_from(c, d)
            self.assertIn(d["subject"], p)
            self.assertEqual("cropped garment" in p, c != "BOTTOM")
            self.assertIn("no sleeves", p)
            self.assertNotIn("  ", p)
        plain = prompt_from("BOTTOM", {**d, "length": "regular", "sleeveless": False})
        self.assertIn("clip hanger", plain)
        self.assertNotIn("cropped garment", plain)

    def test_length_fits_category(self):
        d = {**parse(json.dumps(GOOD)), "length": "mini_skirt"}
        self.assertNotIn("mini skirt", prompt_from("DRESS", d))
        self.assertIn("mini skirt", prompt_from("BOTTOM", d))

    def test_problems_fall_back(self):
        img = Image.new("RGBA", (20, 20), "red")
        with mock.patch("describe.find_claude", return_value=sys.executable), mock.patch("describe.run_claude", side_effect=RuntimeError):
            self.assertIsNone(describe(img))
        answer = json.dumps({"type": "result", "result": json.dumps(GOOD)}).encode()
        with mock.patch("describe.find_claude", return_value="x"), mock.patch("describe.run_claude", return_value=answer):
            self.assertEqual(describe(img)["length"], "cropped")

    def test_timeout_kills_the_tree(self):
        code = "import subprocess,sys,time;subprocess.Popen([sys.executable,'-c','import time;time.sleep(30)']);time.sleep(30)"
        t = time.time()
        with mock.patch("describe.TIMEOUT_S", 1), self.assertRaises(subprocess.TimeoutExpired):
            run_claude([sys.executable, "-c", code], b"", Path.cwd())
        self.assertLess(time.time() - t, 8)

    def test_env_has_no_keys(self):
        with mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "x", "CLAUDECODE": "1", "HANGER_BRIDGE_TOKEN": "x"}):
            self.assertFalse([k for k in child_env() if k.startswith(("ANTHROPIC", "CLAUDE", "HANGER_BRIDGE_TOKEN"))])


if __name__ == "__main__":
    unittest.main()
