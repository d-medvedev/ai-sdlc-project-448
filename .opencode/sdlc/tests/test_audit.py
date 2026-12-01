import os
import shutil
import unittest

from sdlclib import audit, events as events_mod
from sdlclib.errors import SdlcError
from sdlclib.evidence import validate as validate_evidence
from sdlclib.git_utils import head_sha
from sdlclib.jsonio import canonical_json, read_json, sha256_bytes, sha256_file, write_json_atomic
from sdlclib.metrics import collect
from sdlclib.state import apply_op, read_state, state_path
from tests.support import temp_env


class AuditBundleTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init(run_id="audit-run")
        self.head = head_sha(str(self.env.worktree))

    def _review(self, text="verdict: accept\n", kind="code", attempt=1):
        report = self.env.write_report(f"attempt-{kind}-{attempt}.md", text)
        auth = self.env.authorize_review(kind)
        op = {
            "op": "record_session",
            "role": "review",
            "reviewKind": kind,
            "attempt": attempt,
            "sessionId": f"ses_review_{kind}_{attempt}",
            "shaAtReview": self.head,
            "reportRef": report,
            "verdict": "accept",
            "findingsSeverity": {},
            "productPathsCleanAfterReview": True,
            "authorizationId": auth["id"],
        }
        revision = read_state(str(self.env.state_dir))["revision"]
        apply_op(str(self.env.state_dir), op, revision, f"review:{kind}:{attempt}")
        return report

    def _bundle(self):
        collect(str(self.env.state_dir), write=True)
        return audit.bundle(str(self.env.state_dir))

    def test_payload_hash_is_acyclic_and_file_hashes_match(self):
        result = self._bundle()
        bundle = read_json(result["path"])
        payload = {key: value for key, value in bundle.items() if key != "payloadSha256"}
        self.assertEqual(
            sha256_bytes(canonical_json(payload)), bundle["payloadSha256"]
        )
        self.assertEqual(
            bundle["throughSeq"],
            events_mod.last_seq(events_mod.read_events(str(self.env.state_dir))),
        )
        self.assertEqual(
            bundle["state"]["sha256"], sha256_file(state_path(str(self.env.state_dir)))
        )
        self.assertEqual(
            bundle["events"]["sha256"],
            sha256_file(events_mod.events_path(str(self.env.state_dir))),
        )
        self.assertEqual(bundle["events"]["count"], len(events_mod.raw_lines(str(self.env.state_dir))))
        with open(state_path(str(self.env.state_dir)), "r", encoding="utf-8") as fh:
            state_text = fh.read()
        with open(events_mod.events_path(str(self.env.state_dir)), "r", encoding="utf-8") as fh:
            events_text = fh.read()
        self.assertNotIn("payloadSha256", state_text)
        self.assertNotIn("payloadSha256", events_text)
        self.assertNotIn(bundle["payloadSha256"], state_text)
        self.assertNotIn(bundle["payloadSha256"], events_text)

    def test_bundle_preserves_original_reports_after_worktree_removal(self):
        text = "verdict: accept\nreview note: keep this original\n"
        report_ref = self._review(text=text)
        result = self._bundle()
        bundle = read_json(result["path"])
        review = bundle["reviews"][0]
        self.assertEqual(review["reportRef"], report_ref)
        self.assertEqual(review["report"]["content"], text)
        self.assertEqual(review["report"]["sha256"], review["reportHash"])

        shutil.rmtree(self.env.worktree)
        verified = audit.verify_bundle(str(self.env.state_dir), result["path"])
        self.assertTrue(verified["ok"], verified["problems"])
        self.assertFalse(verified["stale"])
        self.assertEqual(len(bundle["approvals"]), 1)
        self.assertIn("metrics", bundle)

    def test_bundle_is_stale_after_a_new_event(self):
        result = self._bundle()
        self.assertTrue(audit.verify_bundle(str(self.env.state_dir), result["path"])["ok"])
        seq = events_mod.last_seq(events_mod.read_events(str(self.env.state_dir))) + 1
        event = {
            "schemaVersion": "1.1",
            "eventId": f"audit-run-{seq:06d}",
            "seq": seq,
            "timestamp": "2026-12-01T00:00:00Z",
            "runId": "audit-run",
            "stage": "init",
            "eventType": "service",
            "kind": "publish",
            "event": "publication-final",
            "outcome": "ok",
            "evidence": {},
            "idempotencyKey": "publish:post-bundle",
            "automatedOpFlag": False,
            "manualOpFlag": False,
        }
        events_mod.append_event(str(self.env.state_dir), event)
        verified = audit.verify_bundle(str(self.env.state_dir), result["path"])
        self.assertFalse(verified["ok"])
        self.assertTrue(verified["stale"])
        self.assertTrue(any("throughSeq" in problem for problem in verified["problems"]))

    def test_bundle_race_is_detected_and_no_partial_bundle_is_left(self):
        default = audit.default_bundle_path(str(self.env.state_dir), "audit-run")

        def mutate_state():
            state = read_json(state_path(str(self.env.state_dir)))
            state["revision"] = int(state["revision"]) + 1
            write_json_atomic(state_path(str(self.env.state_dir)), state)

        with self.assertRaises(SdlcError) as ctx:
            audit.bundle(str(self.env.state_dir), _after_snapshot=mutate_state)
        self.assertEqual(ctx.exception.code, "E_BUNDLE_RACE")
        self.assertFalse(os.path.exists(default))

    def test_missing_report_fails_closed(self):
        report_ref = self._review()
        os.unlink(str(self.env.worktree / report_ref))
        with self.assertRaises(SdlcError) as ctx:
            audit.bundle(str(self.env.state_dir))
        self.assertEqual(ctx.exception.code, "E_BUNDLE_REPORT_MISSING")

    def test_bundle_does_not_mutate_state_or_events(self):
        collect(str(self.env.state_dir), write=True)
        state_before = sha256_file(state_path(str(self.env.state_dir)))
        events_before = sha256_file(events_mod.events_path(str(self.env.state_dir)))
        result = audit.bundle(str(self.env.state_dir))
        self.assertEqual(state_before, sha256_file(state_path(str(self.env.state_dir))))
        self.assertEqual(events_before, sha256_file(events_mod.events_path(str(self.env.state_dir))))
        self.assertFalse(result["stateEventsMutated"])

    def test_evidence_bundle_check_passes_valid_bundle_and_blocks_missing(self):
        result = self._bundle()
        report = validate_evidence(str(self.env.state_dir), bundle=result["path"], write=True)
        checks = {check["id"]: check for check in report["checks"]}
        self.assertEqual(checks["BUNDLE-01"]["status"], "pass")
        self.assertEqual(checks["MET-01"]["status"], "pass")
        self.assertFalse(report["written"])

        missing = str(self.env.tmp / "missing-bundle.json")
        report = validate_evidence(str(self.env.state_dir), bundle=missing)
        checks = {check["id"]: check for check in report["checks"]}
        self.assertEqual(checks["BUNDLE-01"]["status"], "fail")
        self.assertIn("BUNDLE-01", report["blocking"])

    # F1 regressions: --out must never overwrite live evidence or inputs.
    def _assert_out_rejected(self, target):
        with self.assertRaises(SdlcError) as ctx:
            audit.bundle(str(self.env.state_dir), out=str(target))
        self.assertEqual(ctx.exception.code, "E_BUNDLE_OUT_PROTECTED")

    def test_out_cannot_overwrite_state_events_or_config(self):
        state_file = state_path(str(self.env.state_dir))
        events_file = events_mod.events_path(str(self.env.state_dir))
        config_file = self.env.state_dir / "config.json"
        source_file = self.env.tmp / "docs" / "task.md"
        source_file.parent.mkdir(parents=True, exist_ok=True)
        source_file.write_text("task\n", encoding="utf-8")
        before = {
            path: sha256_file(path)
            for path in (state_file, events_file, str(config_file), str(source_file))
        }
        for target in (
            state_file,
            events_file,
            str(config_file),
            str(source_file),
            state_file + ".tmp",
        ):
            self._assert_out_rejected(target)
        self._assert_out_rejected(str(self.env.state_dir / "telemetry" / "spool.jsonl"))
        for path, digest in before.items():
            self.assertEqual(sha256_file(path), digest)

    def test_out_cannot_overwrite_review_report_or_spec(self):
        report_ref = self._review()
        report_path = self.env.worktree / report_ref
        spec_path = self.env.worktree / "docs" / "spec.md"
        spec_path.parent.mkdir(parents=True, exist_ok=True)
        spec_path.write_text("spec\n", encoding="utf-8")
        state = read_json(state_path(str(self.env.state_dir)))
        state["taskSnapshot"]["specRef"] = "docs/spec.md"
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        report_before = sha256_file(str(report_path))
        spec_before = sha256_file(str(spec_path))
        self._assert_out_rejected(str(report_path))
        self._assert_out_rejected(str(spec_path))
        self.assertEqual(sha256_file(str(report_path)), report_before)
        self.assertEqual(sha256_file(str(spec_path)), spec_before)

    def test_out_symlink_to_state_is_rejected(self):
        state_file = state_path(str(self.env.state_dir))
        before = sha256_file(state_file)
        link = self.env.tmp / "state-link.json"
        os.symlink(state_file, link)
        self._assert_out_rejected(str(link))
        self.assertEqual(sha256_file(state_file), before)
        self.assertTrue(os.path.islink(str(link)))
        # A symlinked parent directory pointing into .sdlc is rejected too.
        dir_link = self.env.tmp / "sdlc-link"
        os.symlink(str(self.env.state_dir), dir_link)
        self._assert_out_rejected(str(dir_link / "state.json"))
        self._assert_out_rejected(str(dir_link / "bundle.json"))
        self.assertEqual(sha256_file(state_file), before)

    def test_out_hardlink_to_state_is_rejected(self):
        state_file = state_path(str(self.env.state_dir))
        link = self.env.tmp / "state-hardlink.json"
        os.link(state_file, link)
        before = sha256_file(state_file)
        self._assert_out_rejected(str(link))
        self.assertEqual(sha256_file(state_file), before)

    def test_out_allows_audit_and_project_archive_paths(self):
        audit_path = self.env.state_dir / "audit" / "audit-run" / "archived.json"
        result = audit.bundle(str(self.env.state_dir), out=str(audit_path))
        self.assertTrue(os.path.exists(result["path"]))
        project_path = self.env.tmp / "docs" / "archive" / "audit-run" / "bundle.json"
        result = audit.bundle(str(self.env.state_dir), out=str(project_path))
        self.assertTrue(os.path.exists(result["path"]))

    # F2 regressions: immutable state/events copies keep old bundles verifiable.
    def test_bundle_embeds_immutable_state_and_events_snapshots(self):
        result = self._bundle()
        bundle = read_json(result["path"])
        state_text = state_path(str(self.env.state_dir))
        with open(state_text, "r", encoding="utf-8") as fh:
            expected_state = fh.read()
        with open(events_mod.events_path(str(self.env.state_dir)), "r", encoding="utf-8") as fh:
            expected_events = fh.read()
        self.assertEqual(bundle["state"]["snapshot"], expected_state)
        self.assertEqual(bundle["events"]["snapshot"], expected_events)
        self.assertEqual(sha256_bytes(expected_state.encode("utf-8")), bundle["state"]["sha256"])
        self.assertEqual(sha256_bytes(expected_events.encode("utf-8")), bundle["events"]["sha256"])
        verified = audit.verify_bundle(str(self.env.state_dir), result["path"])
        self.assertTrue(verified["ok"], verified["problems"])
        self.assertFalse(verified["historical"])

    def test_previous_bundle_stays_verifiable_after_next_run(self):
        first = self._bundle()
        first_bundle = read_json(first["path"])
        # A later run can only start from completed state and archives the old
        # state.json without touching events.jsonl.
        state = read_json(state_path(str(self.env.state_dir)))
        state["status"] = "completed"
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        self.env.init(run_id="audit-run-second", archive_current=True)
        second = self._bundle()

        first_verified = audit.verify_bundle(str(self.env.state_dir), first["path"])
        self.assertTrue(first_verified["ok"], first_verified["problems"])
        self.assertTrue(first_verified["historical"])
        self.assertFalse(first_verified["stale"])
        self.assertEqual(first_verified["throughSeq"], first_bundle["throughSeq"])
        second_verified = audit.verify_bundle(str(self.env.state_dir), second["path"])
        self.assertTrue(second_verified["ok"], second_verified["problems"])
        self.assertFalse(second_verified["historical"])
        self.assertNotEqual(first["path"], second["path"])
        # F2: a new run cannot overwrite the previous run's bundle via --out.
        with self.assertRaises(SdlcError) as ctx:
            audit.bundle(str(self.env.state_dir), out=first["path"])
        self.assertEqual(ctx.exception.code, "E_BUNDLE_OUT_PROTECTED")

        # Independent verification does not depend on the live state files.
        os.unlink(state_path(str(self.env.state_dir)))
        os.unlink(events_mod.events_path(str(self.env.state_dir)))
        independent = audit.verify_bundle(str(self.env.state_dir), first["path"])
        self.assertTrue(independent["ok"], independent["problems"])
        self.assertTrue(independent["historical"])
        self.assertEqual(independent["verifiedAgainst"], "bundle-snapshot")


if __name__ == "__main__":
    unittest.main()
