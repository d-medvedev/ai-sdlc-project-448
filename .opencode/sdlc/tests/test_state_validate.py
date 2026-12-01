import copy
import json
import unittest
from pathlib import Path

from sdlclib import events as events_mod
from sdlclib.errors import SdlcError
from sdlclib.jsonio import read_json, write_json_atomic
from sdlclib.state import state_path, validate_state_file
from tests.support import temp_env


class StateValidateTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init()

    def _state(self):
        return read_json(state_path(str(self.env.state_dir)))

    def _write(self, state):
        write_json_atomic(state_path(str(self.env.state_dir)), state)

    def test_state_validate_accepts_global_journal_with_other_runs(self):
        event = {
            "schemaVersion": "1.1",
            "eventId": "other-run-000002",
            "seq": 2,
            "timestamp": "2026-12-01T00:00:00Z",
            "runId": "other-run",
            "stage": "init",
            "eventType": "service",
            "kind": "metrics",
            "event": "metrics-collected",
            "outcome": "ok",
            "evidence": {"throughSeq": 1},
            "idempotencyKey": "init:other-run",
        }
        events_mod.append_event(str(self.env.state_dir), event)
        self.assertTrue(validate_state_file(str(self.env.state_dir))["ok"])

    def test_conflicting_answers_for_closed_question(self):
        state = self._state()
        state["approvals"].extend(
            [
                {
                    "decision": "approved",
                    "time": "2026-12-01T00:00:00Z",
                    "scope": "question",
                    "questionId": "q-1",
                    "evidenceHash": "a" * 64,
                },
                {
                    "decision": "rejected",
                    "time": "2026-12-01T00:01:00Z",
                    "scope": "question",
                    "questionId": "q-1",
                    "evidenceHash": "b" * 64,
                },
            ]
        )
        self._write(state)
        with self.assertRaises(SdlcError) as ctx:
            validate_state_file(str(self.env.state_dir))
        self.assertEqual(ctx.exception.code, "E_QUESTION_CONFLICT")

    def test_identical_duplicate_answer_is_not_a_conflict(self):
        state = self._state()
        approval = {
            "decision": "approved",
            "time": "2026-12-01T00:00:00Z",
            "scope": "question",
            "questionId": "q-1",
            "evidenceHash": "a" * 64,
        }
        state["approvals"].append(copy.deepcopy(approval))
        state["approvals"].append(copy.deepcopy(approval))
        self._write(state)
        self.assertTrue(validate_state_file(str(self.env.state_dir))["ok"])

    def test_pending_journal_blocks_validate_until_repair(self):
        state = self._state()
        state["journal"] = {"pendingEvent": {"eventId": "x", "seq": 2}}
        self._write(state)
        with self.assertRaises(SdlcError) as ctx:
            validate_state_file(str(self.env.state_dir))
        self.assertEqual(ctx.exception.code, "E_PENDING_JOURNAL")

    def test_duplicate_service_event_key_is_rejected(self):
        event = json.loads((self.env.state_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()[0])
        duplicate = copy.deepcopy(event)
        duplicate["seq"] = 2
        duplicate["eventId"] = "phase1-test-000002"
        events_mod.append_event(str(self.env.state_dir), duplicate)
        with self.assertRaises(SdlcError) as ctx:
            validate_state_file(str(self.env.state_dir))
        self.assertEqual(ctx.exception.code, "E_EVENTS_DUP_KEY")

    def test_spec_hash_mismatch_is_rejected(self):
        from sdlclib.hashing import spec_hash, spec_text_hash, test_boundaries_hash

        spec = self.env.worktree / "docs" / "spec.md"
        spec.parent.mkdir(parents=True, exist_ok=True)
        spec.write_text("spec v1\n", encoding="utf-8")
        boundaries = ["boundary:check-command:bash run-checks.sh"]
        state = self._state()
        state["taskSnapshot"]["specRef"] = "docs/spec.md"
        state["taskSnapshot"]["specTextHash"] = spec_text_hash(str(spec))
        state["taskSnapshot"]["testBoundaries"] = boundaries
        state["taskSnapshot"]["testBoundariesHash"] = test_boundaries_hash(boundaries)
        state["taskSnapshot"]["specHash"] = spec_hash(
            "docs/spec.md", state["taskSnapshot"]["specTextHash"], boundaries
        )
        self._write(state)
        self.assertTrue(validate_state_file(str(self.env.state_dir))["ok"])
        spec.write_text("spec v2\n", encoding="utf-8")
        with self.assertRaises(SdlcError) as ctx:
            validate_state_file(str(self.env.state_dir))
        self.assertEqual(ctx.exception.code, "E_HASH_SPEC_TEXT")

    def test_legacy_v1_state_is_read_only_and_not_rewritten(self):
        legacy = {"version": 1, "runId": "old-run", "stage": "done", "status": "completed"}
        self._write(legacy)
        p = Path(state_path(str(self.env.state_dir)))
        before = p.read_bytes()
        result = validate_state_file(str(self.env.state_dir))
        self.assertTrue(result["legacy"])
        self.assertEqual(before, p.read_bytes())

    def test_unknown_state_field_rejected(self):
        state = self._state()
        state["approvals_from_llm"] = []
        self._write(state)
        with self.assertRaises(SdlcError) as ctx:
            validate_state_file(str(self.env.state_dir))
        self.assertEqual(ctx.exception.code, "E_STATE_UNKNOWN_FIELD")


if __name__ == "__main__":
    unittest.main()
