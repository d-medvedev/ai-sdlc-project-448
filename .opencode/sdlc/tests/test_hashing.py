import tempfile
import unittest
from pathlib import Path

from sdlclib.hashing import (
    events_prefix_hash,
    snapshot_hash,
    spec_hash,
    spec_text_hash,
    test_boundaries_hash,
)


class HashingTests(unittest.TestCase):
    def test_canonical_vector(self):
        snapshot = {
            "source": {"type": "markdown", "ref": "docs/task.md"},
            "id": "phase1-test",
            "title": "Phase 1 test",
            "description": "Synthetic task",
            "acceptanceCriteria": ["1. test"],
        }
        self.assertEqual(
            snapshot_hash(snapshot),
            "08fc690dfd139535c55575060dcff767bd06a4b490bd90569b3d5e17ef3e42e1",
        )

    def test_spec_hashes_are_stable(self):
        with tempfile.TemporaryDirectory() as tmp:
            spec = Path(tmp) / "spec.md"
            spec.write_bytes("Спецификация\n".encode("utf-8"))
            text_hash = spec_text_hash(str(spec))
            boundaries = [
                "boundary:dataset:test",
                "boundary:check-command:bash run-checks.sh",
            ]
            boundaries_hash = test_boundaries_hash(boundaries)
            self.assertEqual(
                spec_hash("docs/spec.md", text_hash, boundaries),
                spec_hash("docs/spec.md", text_hash, list(reversed(boundaries))),
            )
            self.assertEqual(
                boundaries_hash,
                test_boundaries_hash(sorted(boundaries)),
            )
            self.assertNotEqual(boundaries_hash, test_boundaries_hash(boundaries[:1]))

    def test_prefix_hash_excludes_later_lines(self):
        lines = ["one", "two", "three"]
        self.assertEqual(events_prefix_hash(lines, 2), events_prefix_hash(lines[:2], 2))
        self.assertNotEqual(events_prefix_hash(lines, 2), events_prefix_hash(lines, 3))

    def test_prefix_hash_rejects_out_of_range(self):
        from sdlclib.errors import SdlcError

        with self.assertRaises(SdlcError):
            events_prefix_hash(["one"], 2)


if __name__ == "__main__":
    unittest.main()
