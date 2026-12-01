import unittest

from sdlclib.errors import SimulatedCrash
from sdlclib.state import apply_op, read_state, repair_safe, validate_state_file
from tests.support import temp_env


OP = {
    "op": "record_session",
    "role": "planning",
    "sessionId": "ses_plan",
    "attempt": 1,
    "modelId": "model",
    "providerId": "provider",
    "agent": "general",
    "startedAt": "2026-12-01T00:00:00Z",
    "completedAt": "2026-12-01T00:01:00Z",
    "outcome": "succeeded",
}


class RecoveryTests(unittest.TestCase):
    def test_crash_after_initial_state_write_is_repaired(self):
        env = temp_env()
        with self.assertRaises(SimulatedCrash):
            env.init(failpoint="after_state")
        state = read_state(str(env.state_dir))
        self.assertIsNotNone(state["journal"])
        events = (env.state_dir / "events.jsonl")
        self.assertFalse(events.exists() and events.read_text(encoding="utf-8").strip())
        result = repair_safe(str(env.state_dir))
        self.assertTrue(result["repaired"])
        self.assertTrue(result["event_appended"])
        state = read_state(str(env.state_dir))
        self.assertIsNone(state["journal"])
        self.assertTrue(validate_state_file(str(env.state_dir))["ok"])
        lines = events.read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 1)

    def test_crash_after_event_append_clears_journal_without_duplicate(self):
        env = temp_env()
        env.init()
        with self.assertRaises(SimulatedCrash):
            apply_op(str(env.state_dir), OP, 1, "session:crash-event", failpoint="after_event")
        before = (env.state_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(before), 2)
        self.assertIsNotNone(read_state(str(env.state_dir))["journal"])
        result = repair_safe(str(env.state_dir))
        self.assertTrue(result["repaired"])
        self.assertFalse(result["event_appended"])
        after = (env.state_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(after), 2)
        self.assertTrue(validate_state_file(str(env.state_dir))["ok"])

    def test_retry_after_repair_is_idempotent(self):
        env = temp_env()
        env.init()
        with self.assertRaises(SimulatedCrash):
            apply_op(str(env.state_dir), OP, 1, "session:retry", failpoint="after_state")
        repair_safe(str(env.state_dir))
        result = apply_op(str(env.state_dir), OP, 1, "session:retry")
        self.assertTrue(result["deduplicated"])
        lines = (env.state_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 2)

    def test_repair_rejects_conflicting_existing_event_and_keeps_journal(self):
        env = temp_env()
        with self.assertRaises(SimulatedCrash):
            env.init(failpoint="after_state")
        state = read_state(str(env.state_dir))
        pending = state["journal"]["pendingEvent"]
        conflicting = dict(pending)
        conflicting["event"] = "tampered-event"
        from sdlclib import events as events_mod

        events_mod.append_event(str(env.state_dir), conflicting)
        with self.assertRaises(Exception) as ctx:
            repair_safe(str(env.state_dir))
        self.assertEqual(ctx.exception.code, "E_JOURNAL_CONFLICT")
        self.assertIsNotNone(read_state(str(env.state_dir))["journal"])
        lines = (env.state_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 1)
        self.assertIn("tampered-event", lines[0])

    def test_repair_rejects_wrong_seq_without_writing(self):
        env = temp_env()
        with self.assertRaises(SimulatedCrash):
            env.init(failpoint="after_state")
        state = read_state(str(env.state_dir))
        pending = state["journal"]["pendingEvent"]
        pending["seq"] = 5
        pending["eventId"] = "phase1-test-000005"
        state["journal"]["pendingEvent"] = pending
        from sdlclib.jsonio import write_json_atomic
        from sdlclib.state import state_path

        write_json_atomic(state_path(str(env.state_dir)), state)
        with self.assertRaises(Exception) as ctx:
            repair_safe(str(env.state_dir))
        self.assertEqual(ctx.exception.code, "E_JOURNAL_CONFLICT")
        self.assertFalse((env.state_dir / "events.jsonl").exists())
        self.assertIsNotNone(read_state(str(env.state_dir))["journal"])

    def test_repair_uses_full_canonical_comparison(self):
        env = temp_env()
        with self.assertRaises(SimulatedCrash):
            env.init(failpoint="after_state")
        state = read_state(str(env.state_dir))
        pending = dict(state["journal"]["pendingEvent"])
        pending["actor"] = "tampered-extra-field"
        from sdlclib import events as events_mod

        events_mod.append_event(str(env.state_dir), pending)
        with self.assertRaises(Exception) as ctx:
            repair_safe(str(env.state_dir))
        self.assertEqual(ctx.exception.code, "E_JOURNAL_CONFLICT")
        self.assertIsNotNone(read_state(str(env.state_dir))["journal"])
        self.assertIn("tampered-extra-field", (env.state_dir / "events.jsonl").read_text(encoding="utf-8"))

    def test_validate_reports_pending_journal(self):
        env = temp_env()
        with self.assertRaises(SimulatedCrash):
            env.init(failpoint="after_state")
        from sdlclib.errors import SdlcError

        with self.assertRaises(SdlcError) as ctx:
            validate_state_file(str(env.state_dir))
        self.assertEqual(ctx.exception.code, "E_PENDING_JOURNAL")


if __name__ == "__main__":
    unittest.main()
