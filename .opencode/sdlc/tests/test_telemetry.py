import json
import os
import unittest
from pathlib import Path

from sdlclib import telemetry
from sdlclib.evidence import validate as validate_evidence
from sdlclib.jsonio import read_json, write_json_atomic
from sdlclib.telemetry import NullSink, SpoolSink
from tests.support import temp_env


class TelemetryTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init(run_id="telemetry-run")

    def _enable_spool(self, spool_path=".sdlc/telemetry/spool.jsonl"):
        config_path = self.env.state_dir / "config.json"
        cfg = read_json(str(config_path))
        cfg["telemetry"] = {
            "enabled": True,
            "sink": "spool",
            "spoolPath": spool_path,
            "allow": list(telemetry.DEFAULT_ALLOW),
        }
        write_json_atomic(str(config_path), cfg)
        return Path(spool_path)

    def _records(self):
        path = self.env.state_dir / "telemetry" / "spool.jsonl"
        if not path.exists():
            return []
        return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]

    def test_null_sink_is_default_and_disabled_emit_is_noop(self):
        self.assertFalse(NullSink().emit("span", {"runId": "x"}).get("emitted"))
        result = telemetry.emit(
            str(self.env.state_dir),
            "span",
            {"runId": "telemetry-run", "stage": "init", "role": "orchestrator"},
        )
        self.assertTrue(result["ok"])
        self.assertFalse(result["enabled"])
        self.assertFalse(result["emitted"])
        self.assertFalse((self.env.state_dir / "telemetry" / "spool.jsonl").exists())

    def test_spool_keeps_only_allowlisted_fields_and_drops_secrets(self):
        self._enable_spool()
        result = telemetry.emit(
            str(self.env.state_dir),
            "span",
            {
                "runId": "telemetry-run",
                "stage": "init",
                "role": "review",
                "sessionId": "ses_123",
                "model": "deepseek-v4.1-flash:1017",
                "provider": "ollama-cloud",
                "tokens": {"input": 10, "output": 2},
                "cost": 0.01,
                "latencyMs": 42,
                "eventId": "telemetry-run-000001",
                "prompt": "do not leak this prompt",
                "source": "def secret_product_code(): pass",
                "api_key": "sk-unsafe",
                "note": "/Users/alice/project",
            },
        )
        self.assertTrue(result["emitted"], result)
        self.assertIn("prompt", result["dropped"])
        self.assertIn("source", result["dropped"])
        records = self._records()
        self.assertEqual(len(records), 1)
        record = records[0]
        self.assertEqual(record["runId"], "telemetry-run")
        self.assertEqual(record["stage"], "init")
        self.assertEqual(record["role"], "review")
        self.assertEqual(record["sessionId"], "ses_123")
        self.assertEqual(record["eventId"], "telemetry-run-000001")
        self.assertNotIn("prompt", record)
        self.assertNotIn("source", record)
        self.assertNotIn("api_key", record)
        self.assertNotIn("note", record)
        raw = (self.env.state_dir / "telemetry" / "spool.jsonl").read_text(encoding="utf-8")
        self.assertNotIn("do not leak", raw)
        self.assertNotIn("/Users/", raw)

    def test_allowed_field_with_sensitive_value_is_dropped(self):
        self._enable_spool()
        result = telemetry.emit(
            str(self.env.state_dir),
            "span",
            {"runId": "/Users/alice/run", "stage": "init", "role": "orchestrator"},
        )
        self.assertTrue(result["ok"])
        self.assertIn("runId", result["dropped"])
        record = self._records()[0]
        self.assertNotIn("runId", record)
        self.assertEqual(record["stage"], "init")

    def test_spool_is_idempotent_by_event_id(self):
        self._enable_spool()
        payload = {
            "runId": "telemetry-run",
            "stage": "init",
            "role": "orchestrator",
            "eventId": "telemetry-run-000002",
            "cost": 0.1,
        }
        first = telemetry.emit(str(self.env.state_dir), "usage", payload)
        second = telemetry.emit(str(self.env.state_dir), "usage", payload)
        self.assertTrue(first["emitted"])
        self.assertFalse(second["emitted"])
        self.assertTrue(second["deduplicated"])
        self.assertEqual(len(self._records()), 1)

        conflict = telemetry.emit(
            str(self.env.state_dir), "usage", {**payload, "cost": 0.2}
        )
        self.assertFalse(conflict["emitted"])
        self.assertTrue(conflict["conflict"])
        self.assertEqual(len(self._records()), 1)

    def test_telemetry_failure_is_fail_open(self):
        self._enable_spool()
        spool_file = self.env.state_dir / "telemetry" / "spool.jsonl"
        spool_file.parent.mkdir(parents=True, exist_ok=True)
        spool_file.mkdir()
        result = telemetry.emit(
            str(self.env.state_dir),
            "error",
            {"runId": "telemetry-run", "stage": "init", "role": "orchestrator"},
        )
        self.assertTrue(result["ok"])
        self.assertFalse(result["emitted"])
        self.assertIn("telemetryError", result)

    def test_tel_01_is_warning_only_and_detects_secrets(self):
        self._enable_spool()
        spool = self.env.state_dir / "telemetry" / "spool.jsonl"
        spool.parent.mkdir(parents=True, exist_ok=True)
        spool.write_text(
            json.dumps(
                {
                    "schemaVersion": 1,
                    "recordedAt": "2026-12-01T00:00:00Z",
                    "kind": "span",
                    "dedupeKey": "span:x",
                    "runId": "telemetry-run",
                    "prompt": "/Users/alice/secret",
                }
            )
            + "\n",
            encoding="utf-8",
        )
        report = validate_evidence(str(self.env.state_dir))
        checks = {check["id"]: check for check in report["checks"]}
        self.assertEqual(checks["TEL-01"]["status"], "warning")
        self.assertNotIn("TEL-01", report["blocking"])
        self.assertTrue(checks["TEL-01"]["details"]["problems"])


if __name__ == "__main__":
    unittest.main()
