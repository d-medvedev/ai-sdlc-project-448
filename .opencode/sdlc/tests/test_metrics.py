import json
import unittest
from pathlib import Path

from sdlclib import events as events_mod
from sdlclib.errors import SdlcError
from sdlclib.jsonio import canonical_json, read_json
from sdlclib.metrics import collect
from sdlclib.state import read_state
from tests.support import temp_env

FIXTURE = Path(__file__).parent / "fixtures" / "metrics_golden.json"


class MetricsTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init(run_id="golden-run")
        self.golden = json.loads(FIXTURE.read_text(encoding="utf-8"))
        # Pin the init event timestamp so golden stage durations are stable.
        lines = events_mod.raw_lines(str(self.env.state_dir))
        first = json.loads(lines[0])
        first["timestamp"] = "2026-12-01T00:00:00Z"
        events_path = self.env.state_dir / "events.jsonl"
        # Rewrite the journal with the pinned init event and the golden events.
        data = canonical_json(first) + b"\n"
        for event in self.golden["events"]:
            data += canonical_json(event) + b"\n"
        events_path.write_bytes(data)

    def _register_usage_sessions(self, planning="s1", implementation="s2"):
        from sdlclib.jsonio import read_json, write_json_atomic
        from sdlclib.state import state_path

        path = state_path(str(self.env.state_dir))
        state = read_json(path)
        state["sessions"]["planning"] = {"sessionId": planning}
        state["sessions"]["implementation"] = {"sessionId": implementation}
        write_json_atomic(path, state)

    def test_golden_metrics_are_deterministic(self):
        result = collect(str(self.env.state_dir))
        metrics = result["metrics"]
        expected = self.golden["expected"]
        self.assertEqual(metrics["automatedOps"], expected["automatedOps"])
        self.assertEqual(metrics["manualOps"], expected["manualOps"])
        self.assertEqual(metrics["gateOps"], expected["gateOps"])
        self.assertEqual(metrics["automatedOpsRatio"], expected["automatedOpsRatio"])
        self.assertEqual(metrics["waitingTotalSec"], expected["waitingTotalSec"])
        self.assertEqual(metrics["source"]["throughSeq"], 9)
        self.assertEqual(len(metrics["waitingIntervals"]), 1)
        durations = {
            stage: [item["durationSec"] for item in items]
            for stage, items in metrics["stageTimings"].items()
        }
        for stage, values in expected["stageDurations"].items():
            self.assertEqual(durations[stage], values)
        self.assertFalse(metrics["usage"]["available"])
        self.assertTrue(metrics["usage"]["partial"])

    def test_write_is_idempotent_and_does_not_change_updated_at(self):
        before = read_state(str(self.env.state_dir))["updatedAt"]
        from sdlclib.hashing import events_prefix_hash

        prefix_before = events_prefix_hash(events_mod.raw_lines(str(self.env.state_dir)), 9)
        first = collect(str(self.env.state_dir), write=True)
        self.assertTrue(first["written"])
        self.assertFalse(first["deduplicated"])
        after = read_state(str(self.env.state_dir))
        self.assertEqual(after["updatedAt"], before)
        self.assertEqual(after["metrics"]["source"]["throughSeq"], 9)
        self.assertEqual(after["metrics"]["source"]["eventsPrefixSha256"], prefix_before)
        events = events_mod.read_events(str(self.env.state_dir))
        self.assertEqual(len(events), 10)
        metrics_event = events[-1]
        self.assertGreater(metrics_event["seq"], after["metrics"]["source"]["throughSeq"])
        second = collect(str(self.env.state_dir), write=True)
        self.assertTrue(second["deduplicated"])
        self.assertEqual(len(events_mod.read_events(str(self.env.state_dir))), 10)
        checked = collect(str(self.env.state_dir), check=True)
        self.assertTrue(checked["check"])

    def test_new_workflow_event_makes_metrics_stale(self):
        collect(str(self.env.state_dir), write=True)
        extra = {
            "schemaVersion": "1.1",
            "eventId": None,
            "seq": None,
            "timestamp": "2026-12-01T00:09:00Z",
            "runId": "golden-run",
            "stage": "review-spec",
            "eventType": "operation",
            "kind": "check",
            "event": "check-recorded",
            "outcome": "ok",
            "evidence": {"command": "bash run-checks.sh", "exitCode": 0},
            "idempotencyKey": "check:extra",
            "automatedOpFlag": True,
            "manualOpFlag": False,
        }
        extra["seq"] = 11
        extra["eventId"] = "golden-run-000011"
        events_mod.append_event(str(self.env.state_dir), extra)
        with self.assertRaises(SdlcError) as ctx:
            collect(str(self.env.state_dir), check=True)
        self.assertEqual(ctx.exception.code, "E_METRICS_STALE")
        result = collect(str(self.env.state_dir), write=True)
        self.assertEqual(result["metrics"]["source"]["throughSeq"], 11)
        self.assertEqual(len(events_mod.read_events(str(self.env.state_dir))), 12)

    def test_other_run_events_do_not_affect_metrics(self):
        baseline = collect(str(self.env.state_dir))["metrics"]
        other = {
            "schemaVersion": "1.1",
            "eventId": "other-run-000010",
            "seq": 10,
            "timestamp": "2026-12-01T00:09:00Z",
            "runId": "other-run",
            "stage": "init",
            "eventType": "operation",
            "kind": "delegation",
            "event": "session-delegated",
            "outcome": "ok",
            "evidence": {},
            "idempotencyKey": "other:1",
            "automatedOpFlag": True,
            "manualOpFlag": False,
        }
        events_mod.append_event(str(self.env.state_dir), other)
        after = collect(str(self.env.state_dir))["metrics"]
        self.assertEqual(after["automatedOps"], baseline["automatedOps"])
        self.assertEqual(after["source"]["throughSeq"], baseline["source"]["throughSeq"])

    def test_usage_validation_regressions(self):
        self._register_usage_sessions()
        base = {
            "sessions": [
                {"sessionId": "s1", "provider": "p1", "input": 1, "cost": 0.1, "reported": True, "currency": "USD"}
            ]
        }
        cases = [
            ("duplicate", {"sessions": [dict(base["sessions"][0]), dict(base["sessions"][0])]}, "E_USAGE_DUP_SESSION"),
            ("unknown", {"sessions": [dict(base["sessions"][0], sessionId="unknown")]}, "E_USAGE_UNKNOWN_SESSION"),
            ("negative", {"sessions": [dict(base["sessions"][0], input=-1)]}, "E_USAGE_INVALID"),
            ("currency", {"sessions": [dict(base["sessions"][0]), dict(base["sessions"][0], sessionId="s2", currency="EUR")]}, "E_USAGE_CURRENCY"),
        ]
        for name, usage, expected in cases:
            with self.subTest(name=name):
                path = self.env.tmp / f"usage-{name}.json"
                path.write_text(json.dumps(usage), encoding="utf-8")
                with self.assertRaises(SdlcError) as ctx:
                    collect(str(self.env.state_dir), usage_path=str(path))
                self.assertEqual(ctx.exception.code, expected)

    def test_check_recomputes_usage_totals_from_per_session(self):
        self._register_usage_sessions()
        usage = {
            "sessions": [
                {"sessionId": "s1", "provider": "p1", "input": 10, "output": 2, "cost": 0.5, "reported": True}
            ]
        }
        path = self.env.tmp / "usage-total.json"
        path.write_text(json.dumps(usage), encoding="utf-8")
        collect(str(self.env.state_dir), usage_path=str(path), write=True)
        from sdlclib.jsonio import read_json, write_json_atomic
        from sdlclib.state import state_path

        state_file = state_path(str(self.env.state_dir))
        state = read_json(state_file)
        state["metrics"]["usage"]["total"]["input"] = 999
        write_json_atomic(state_file, state)
        with self.assertRaises(SdlcError) as ctx:
            collect(str(self.env.state_dir), check=True)
        self.assertEqual(ctx.exception.code, "E_METRICS_MISMATCH")

    def test_usage_partial_cost_marking(self):
        self._register_usage_sessions()
        usage = {
            "schemaVersion": 1,
            "collectedAt": "2026-12-01T00:00:00Z",
            "sessions": [
                {
                    "sessionId": "s1",
                    "role": "planning",
                    "model": "m1",
                    "provider": "p1",
                    "input": 10,
                    "output": 2,
                    "cost": 0.25,
                    "reported": True,
                },
                {
                    "sessionId": "s2",
                    "role": "implementation",
                    "model": "m2",
                    "provider": "p2",
                    "input": 5,
                    "output": 1,
                    "cost": None,
                    "reported": False,
                },
            ],
        }
        path = self.env.tmp / "usage.json"
        path.write_text(json.dumps(usage), encoding="utf-8")
        metrics = collect(str(self.env.state_dir), usage_path=str(path))["metrics"]
        self.assertTrue(metrics["usage"]["available"])
        self.assertTrue(metrics["usage"]["partial"])
        self.assertEqual(metrics["usage"]["missingProviders"], ["p2"])
        self.assertEqual(metrics["usage"]["total"]["input"], 15)
        self.assertEqual(metrics["usage"]["total"]["cost"], 0.25)


    def test_metrics_write_rejects_stale_revision_and_pending_outbox(self):
        first = collect(str(self.env.state_dir), write=True)
        from sdlclib.jsonio import read_json, write_json_atomic
        from sdlclib.state import commit_metrics, state_path

        state_file = state_path(str(self.env.state_dir))
        state = read_json(state_file)
        with self.assertRaises(SdlcError) as ctx:
            commit_metrics(
                str(self.env.state_dir),
                first["metrics"],
                first["event"],
                "metrics:stale",
                expected_revision=state["revision"] - 1,
                expected_run_id=state["runId"],
            )
        self.assertEqual(ctx.exception.code, "E_CONFLICT")
        state["journal"] = {"pendingEvent": {"eventId": "x"}}
        write_json_atomic(state_file, state)
        with self.assertRaises(SdlcError) as ctx:
            commit_metrics(
                str(self.env.state_dir),
                first["metrics"],
                first["event"],
                "metrics:journal",
                expected_revision=state["revision"],
                expected_run_id=state["runId"],
            )
        self.assertEqual(ctx.exception.code, "E_PENDING_JOURNAL")

    def test_check_detects_tampered_metrics(self):
        collect(str(self.env.state_dir), write=True)
        from sdlclib.jsonio import read_json, write_json_atomic
        from sdlclib.state import state_path

        path = state_path(str(self.env.state_dir))
        state = read_json(path)
        state["metrics"]["automatedOps"] = 999
        write_json_atomic(path, state)
        with self.assertRaises(SdlcError) as ctx:
            collect(str(self.env.state_dir), check=True)
        self.assertEqual(ctx.exception.code, "E_METRICS_MISMATCH")

    def test_usage_write_is_idempotent_per_usage_payload(self):
        self._register_usage_sessions("s1", "s2")
        usage = {
            "sessions": [
                {"sessionId": "s1", "provider": "p1", "cost": 0.1, "reported": True}
            ]
        }
        path = self.env.tmp / "usage.json"
        path.write_text(json.dumps(usage), encoding="utf-8")
        first = collect(str(self.env.state_dir), usage_path=str(path), write=True)
        self.assertFalse(first["deduplicated"])
        check = collect(str(self.env.state_dir), check=True)
        self.assertTrue(check["check"])
        second = collect(str(self.env.state_dir), usage_path=str(path), write=True)
        self.assertTrue(second["deduplicated"])
        usage["sessions"][0]["cost"] = 0.2
        path.write_text(json.dumps(usage), encoding="utf-8")
        third = collect(str(self.env.state_dir), usage_path=str(path), write=True)
        self.assertFalse(third["deduplicated"])
        self.assertEqual(third["metrics"]["usage"]["total"]["cost"], 0.2)


if __name__ == "__main__":
    unittest.main()
