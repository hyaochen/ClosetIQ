import unittest

from seeds import parse_seeds


class ParseSeeds(unittest.TestCase):
    def test_default_when_absent(self):
        self.assertEqual(parse_seeds(None, [1, 4]), [1, 4])

    def test_accepts_two_distinct_int32(self):
        self.assertEqual(parse_seeds([0, 2**31 - 1], [1, 4]), [0, 2**31 - 1])

    def test_rejects_everything_else(self):
        for bad in ([], [1], [1, 2, 3], [5, 5], [-1, 2], [1, 2**31], [1.5, 2], ["1", "2"], [True, 2], "12", 7, {}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                parse_seeds(bad, [1, 4])


if __name__ == "__main__":
    unittest.main()
