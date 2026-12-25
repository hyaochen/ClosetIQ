"""python -m unittest test_prompts  (no torch needed)"""
import re
import unittest

from prompts import CATEGORIES, prompt_for, prompt_key

PARTS = r"zipper|button|pocket|collar|sleeve|cuff|hood\b|waistband|belt|strap|lapel|\bhem\b|drawstring|logo"


class PromptTest(unittest.TestCase):
    def test_no_concrete_garment_parts(self):
        for c in CATEGORIES:
            self.assertIsNone(re.search(PARTS, prompt_for(c), re.I), c)

    def test_categories_and_cache_key(self):
        self.assertEqual(set(CATEGORIES), {"TOP", "OUTERWEAR", "BOTTOM", "DRESS"})
        self.assertIn("clip hanger", prompt_for("BOTTOM"))
        self.assertNotEqual(prompt_key("TOP", "a"), prompt_key("TOP", "b"))


if __name__ == "__main__":
    unittest.main()
