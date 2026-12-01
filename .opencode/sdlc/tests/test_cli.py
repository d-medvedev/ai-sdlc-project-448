import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

from tests.support import temp_env

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "sdlc"


class CliTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init()

    def run_cli(self, *args):
        return subprocess.run(
            [sys.executable, str(CLI), *args, "--state-dir", str(self.env.state_dir)],
            text=True,
            capture_output=True,
        )

    def test_version_json(self):
        proc = subprocess.run(
            [sys.executable, str(CLI), "version", "--json"], text=True, capture_output=True
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        data = json.loads(proc.stdout)
        self.assertEqual(data["stateSchemaVersion"], 2)
        self.assertEqual(data["eventsSchemaVersion"], "1.1")

    def test_state_init_via_cli(self):
        env = temp_env()
        files = {}
        for name, value in (
            ("snapshot.json", env.snapshot),
            ("git.json", env.git),
            ("manifest.json", env.manifest),
            ("launch.json", env.launch),
        ):
            path = env.tmp / name
            path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
            files[name] = str(path)
        proc = subprocess.run(
            [
                sys.executable,
                str(CLI),
                "state",
                "init",
                "--snapshot",
                files["snapshot.json"],
                "--git",
                files["git.json"],
                "--checks-manifest",
                files["manifest.json"],
                "--launch-evidence",
                files["launch.json"],
                "--run-id",
                "cli-run-1",
                "--json",
                "--state-dir",
                str(env.state_dir),
            ],
            text=True,
            capture_output=True,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        data = json.loads(proc.stdout)
        self.assertEqual(data["runId"], "cli-run-1")
        read = subprocess.run(
            [sys.executable, str(CLI), "state", "read", "--summary", "--json", "--state-dir", str(env.state_dir)],
            text=True,
            capture_output=True,
        )
        self.assertEqual(read.returncode, 0, read.stderr)
        self.assertEqual(json.loads(read.stdout)["stage"], "init")

    def test_read_summary_json(self):
        proc = self.run_cli("state", "read", "--summary", "--json")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        data = json.loads(proc.stdout)
        self.assertEqual(data["stage"], "init")
        self.assertEqual(data["revision"], 1)
        self.assertNotIn("approvals", data)

    def test_validate_json(self):
        proc = self.run_cli("state", "validate", "--json")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        data = json.loads(proc.stdout)
        self.assertTrue(data["ok"])
        self.assertEqual(data["eventCount"], 1)

    def test_validate_repair_safe_via_cli(self):
        # Regression: the parameter name used to shadow repair_safe() and the
        # CLI crashed with TypeError instead of validating.
        proc = self.run_cli("state", "validate", "--repair-safe", "--json")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        data = json.loads(proc.stdout)
        self.assertTrue(data["ok"])

    def test_review_authorize_via_cli(self):
        proc = self.run_cli("review", "authorize", "--kind", "code", "--json")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        data = json.loads(proc.stdout)
        self.assertEqual(data["authorization"]["kind"], "code")
        self.assertEqual(data["authorization"]["attempt"], 1)

    def test_evidence_validate_via_cli_returns_nonzero_on_blocking(self):
        proc = self.run_cli("evidence", "validate", "--json")
        self.assertNotEqual(proc.returncode, 0)
        data = json.loads(proc.stdout)
        self.assertFalse(data["ok"])
        self.assertIn("CHECKS-01", data["blocking"])

    def test_metrics_collect_write_and_check_via_cli(self):
        proc = self.run_cli("metrics", "collect", "--write", "--json")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        written = json.loads(proc.stdout)
        self.assertTrue(written["written"])
        self.assertEqual(written["metrics"]["source"]["throughSeq"], 1)
        check = self.run_cli("metrics", "collect", "--check", "--json")
        self.assertEqual(check.returncode, 0, check.stderr)
        self.assertTrue(json.loads(check.stdout)["check"])

    def test_telemetry_emit_via_cli_is_opt_in_noop(self):
        payload = self.env.tmp / "telemetry.json"
        payload.write_text(
            json.dumps({"runId": "telemetry-run", "stage": "init", "role": "orchestrator"}),
            encoding="utf-8",
        )
        proc = self.run_cli(
            "telemetry", "emit", "--kind", "span", "--payload", str(payload), "--json"
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        data = json.loads(proc.stdout)
        self.assertTrue(data["ok"])
        self.assertFalse(data["enabled"])
        self.assertFalse(data["emitted"])

    def test_audit_bundle_via_cli(self):
        proc = self.run_cli("audit", "bundle", "--json")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        data = json.loads(proc.stdout)
        self.assertTrue(data["ok"])
        self.assertTrue(Path(data["path"]).exists())
        self.assertEqual(data["throughSeq"], 1)

    def test_error_is_json_and_nonzero(self):
        op = self.env.state_dir / "bad-op.json"
        op.write_text('{"op":"nope"}\n', encoding="utf-8")
        proc = self.run_cli(
            "state",
            "apply",
            "--json",
            "--op",
            str(op),
            "--expected-revision",
            "1",
            "--idempotency-key",
            "bad:1",
        )
        self.assertNotEqual(proc.returncode, 0)
        data = json.loads(proc.stdout)
        self.assertFalse(data["ok"])
        self.assertEqual(data["code"], "E_OP_INVALID")


if __name__ == "__main__":
    unittest.main()
