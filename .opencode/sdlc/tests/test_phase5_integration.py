import json
import unittest

from sdlclib import gates, metrics, publisher
from sdlclib.errors import SdlcError
from sdlclib.evidence import validate as validate_evidence
from sdlclib.state import read_state, validate_state_file
from tests.support import temp_env


class CompatGh:
    def __init__(self):
        self.issue = None
        self.comments = []

    def __call__(self, args):
        cmd = args[:2]
        if cmd == ["issue", "list"]:
            return json.dumps([self.issue] if self.issue else [])
        if cmd == ["issue", "create"]:
            body = args[args.index("--body") + 1]
            self.issue = {"number": 1, "url": "https://example/issue/1", "title": "[run] SDLC", "body": body}
            return self.issue["url"]
        if cmd == ["issue", "view"]:
            return json.dumps({**self.issue, "comments": self.comments})
        if cmd == ["issue", "comment"]:
            body = args[args.index("--body") + 1]
            self.comments.append({"body": body, "url": f"https://example/comment/{len(self.comments)+1}"})
            return ""
        if cmd == ["issue", "edit"]:
            body = args[args.index("--body") + 1]
            self.issue["body"] = body
            return ""
        raise SdlcError("E_GH_TEST", f"unexpected gh args: {args}", exit_code=4)


class Phase5ToolCompatibilityTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init()
        self.fake = CompatGh()
        self._old_gh = publisher._gh
        publisher._gh = self.fake

    def tearDown(self):
        publisher._gh = self._old_gh

    def question(self, text="Approve?", options=None):
        return {
            "text": text,
            "options": options
            or [
                {"id": "yes", "label": "Yes", "consequences": "proceed"},
                {"id": "no", "label": "No", "consequences": "stop"},
            ],
            "refs": [],
        }

    def test_visibility_gate_publication_metrics_state_and_evidence_are_compatible(self):
        # Visibility question is TUI-only and does not create a GitHub projection.
        asked = gates.ask(
            str(self.env.state_dir),
            "visibility",
            self.question("Publish to the private Issue?"),
            publish="never",
            question_id="vis-1",
        )
        self.assertEqual(asked["publishState"], "tui-only")
        self.assertIsNone(self.fake.issue)
        answered = gates.answer(
            str(self.env.state_dir),
            "vis-1",
            "approved",
            "yes",
            {"channel": "private issue", "repository": "example/repo"},
            write_approval="visibility",
        )
        self.assertEqual(answered["publishState"], "ok")
        state = read_state(str(self.env.state_dir))
        self.assertTrue(state["visibilityAgreedAt"])
        self.assertEqual(state["publication"]["state"], "current")

        # A normal human gate uses the same state/publication pipeline.
        gates.ask(str(self.env.state_dir), "question", self.question("Continue?"), publish="always", question_id="q-1")
        gates.answer(str(self.env.state_dir), "q-1", "approved", "yes", {"note": "human"})
        state = read_state(str(self.env.state_dir))
        self.assertEqual(state["publication"]["state"], "current")
        self.assertEqual(state["publication"]["retry"], None)

        # Metrics can write and re-check exactly the same event stream.
        written = metrics.collect(str(self.env.state_dir), write=True)
        self.assertTrue(written["written"])
        self.assertTrue(metrics.collect(str(self.env.state_dir), check=True)["check"])
        self.assertGreaterEqual(read_state(str(self.env.state_dir))["metrics"]["manualOps"], 2)

        # State validation and evidence read the same files without schema drift.
        validated = validate_state_file(str(self.env.state_dir))
        self.assertTrue(validated["ok"])
        report = validate_evidence(str(self.env.state_dir))
        ids = {check["id"] for check in report["checks"]}
        for expected in ("SCHEMA-01", "EVENTS-01", "HASH-01", "GATE-02", "GATE-03", "PUB-01", "MET-01"):
            self.assertIn(expected, ids)


if __name__ == "__main__":
    unittest.main()
