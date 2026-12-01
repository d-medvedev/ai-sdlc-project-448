import unittest

from sdlclib import events as events_mod
from sdlclib.errors import SdlcError
from tests.support import temp_env


class EventsTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init()

    def _event(self, key="metrics:1:abc", evidence=None):
        return {
            "schemaVersion": "1.1",
            "eventId": None,
            "seq": None,
            "timestamp": "2026-12-01T00:00:00Z",
            "runId": "phase1-test-20261201T000000Z",
            "stage": "init",
            "eventType": "service",
            "kind": "metrics",
            "event": "metrics-collected",
            "outcome": "ok",
            "evidence": evidence or {"throughSeq": 1, "eventsPrefixSha256": "a" * 64},
            "idempotencyKey": key,
            "automatedOpFlag": False,
            "manualOpFlag": False,
        }

    def test_repeated_service_event_is_not_appended(self):
        event = self._event()
        event["seq"] = 2
        event["eventId"] = "phase1-test-000002"
        first, appended = events_mod.append_event_once(str(self.env.state_dir), event)
        self.assertTrue(appended)
        second, appended_again = events_mod.append_event_once(str(self.env.state_dir), event)
        self.assertFalse(appended_again)
        self.assertEqual(first["idempotencyKey"], second["idempotencyKey"])
        lines = (self.env.state_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 2)

    def test_same_key_different_service_payload_conflicts(self):
        event = self._event()
        event["seq"] = 2
        event["eventId"] = "phase1-test-000002"
        events_mod.append_event_once(str(self.env.state_dir), event)
        other = self._event(evidence={"throughSeq": 2, "eventsPrefixSha256": "b" * 64})
        other["seq"] = 3
        other["eventId"] = "phase1-test-000003"
        with self.assertRaises(SdlcError) as ctx:
            events_mod.append_event_once(str(self.env.state_dir), other)
        self.assertEqual(ctx.exception.code, "E_IDEMPOTENCY_CONFLICT")

    def test_global_journal_supports_multiple_runs_and_scopes_idempotency(self):
        run_a = "run-a"
        run_b = "run-b"
        event_a = self._event(key="same-key")
        event_a["runId"] = run_a
        event_a["seq"] = 2
        event_a["eventId"] = "run-a-000002"
        event_b = self._event(key="same-key")
        event_b["runId"] = run_b
        event_b["seq"] = 3
        event_b["eventId"] = "run-b-000003"
        events_mod.append_event(str(self.env.state_dir), event_a)
        events_mod.append_event(str(self.env.state_dir), event_b)
        events_mod.validate_events(str(self.env.state_dir))
        self.assertEqual(events_mod.find_by_idempotency(events_mod.read_events(str(self.env.state_dir)), "same-key", run_id=run_a)["runId"], run_a)
        self.assertEqual(events_mod.find_by_idempotency(events_mod.read_events(str(self.env.state_dir)), "same-key", run_id=run_b)["runId"], run_b)
        duplicate = dict(event_a, eventId="run-a-000004", seq=4)
        events_mod.append_event(str(self.env.state_dir), duplicate)
        with self.assertRaises(SdlcError) as ctx:
            events_mod.validate_events(str(self.env.state_dir))
        self.assertEqual(ctx.exception.code, "E_EVENTS_DUP_KEY")

    def test_prefix_hash_is_incremental(self):
        lines = events_mod.raw_lines(str(self.env.state_dir))
        first = events_mod.prefix_hash(str(self.env.state_dir), 1)
        self.assertEqual(first, events_mod.prefix_hash(str(self.env.state_dir), 1))
        self.assertNotEqual(first, events_mod.prefix_hash(str(self.env.state_dir), 0))


if __name__ == "__main__":
    unittest.main()
