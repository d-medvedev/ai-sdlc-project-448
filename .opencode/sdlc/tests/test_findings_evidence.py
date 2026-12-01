import json
import unittest

from sdlclib.errors import SdlcError
from sdlclib.evidence import validate as validate_evidence
from sdlclib.findings import decide_finding, import_findings
from sdlclib.git_utils import head_sha
from sdlclib.jsonio import read_json, write_json_atomic
from sdlclib.state import apply_op, read_state, state_path
from tests.support import temp_env


def block(review_kind, attempt, sha, findings, closes=None, verdict="changes-required"):
    return (
        "<!-- sdlc:findings\n"
        + json.dumps(
            {
                "schemaVersion": 1,
                "reviewKind": review_kind,
                "attempt": attempt,
                "verdict": verdict,
                "shaAtReview": sha,
                "findings": findings,
                "closes": closes or [],
            }
        )
        + "\n-->\n"
    )


class FindingsEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init()
        self.head = head_sha(str(self.env.worktree))

    def _review(self, attempt, text, verdict, severity=None, kind="code"):
        report = self.env.write_report(f"attempt-{kind}-{attempt}.md", text)
        auth = self.env.authorize_review(kind)
        op = {
            "op": "record_session",
            "role": "review",
            "reviewKind": kind,
            "attempt": attempt,
            "sessionId": f"ses_review_{attempt}",
            "shaAtReview": self.head,
            "reportRef": report,
            "verdict": verdict,
            "findingsSeverity": severity or {},
            "productPathsCleanAfterReview": True,
            "authorizationId": auth["id"],
        }
        revision = read_state(str(self.env.state_dir))["revision"]
        apply_op(str(self.env.state_dir), op, revision, f"review:{attempt}")
        return report

    def test_import_decision_and_closing_review(self):
        text = block(
            "code",
            1,
            self.head,
            [{"id": "f1", "severity": "medium", "title": "bug", "path": "src/x.py", "line": 10}],
        )
        report = self._review(1, text, "changes-required", {"medium": 1})
        result = import_findings(str(self.env.state_dir), report, "code", 1, write=True)
        self.assertTrue(result["review"]["findingsImported"])
        self.assertEqual(result["findings"][0]["status"], "open")
        check = {c["id"]: c for c in validate_evidence(str(self.env.state_dir))["checks"]}
        self.assertEqual(check["REVIEW-03"]["status"], "fail")

        decide_finding(
            str(self.env.state_dir),
            "f1",
            "fixed",
            fix_sha=self.head,
            rationale="fixed",
            write=True,
        )
        check = {c["id"]: c for c in validate_evidence(str(self.env.state_dir))["checks"]}
        self.assertEqual(check["REVIEW-03"]["status"], "fail")

        closing = block("code", 2, self.head, [], closes=["f1"], verdict="accept")
        report2 = self._review(2, closing, "accept", {})
        import_findings(str(self.env.state_dir), report2, "code", 2, write=True)
        state = read_state(str(self.env.state_dir))
        finding = next(f for f in state["findings"] if f["id"] == "f1")
        self.assertEqual(finding["status"], "closed")
        check = {c["id"]: c for c in validate_evidence(str(self.env.state_dir))["checks"]}
        self.assertEqual(check["REVIEW-03"]["status"], "pass")

    def test_guarded_finalize_uses_evidence_validator(self):
        from sdlclib.git_utils import head_sha
        from sdlclib.hashing import spec_hash, spec_text_hash, test_boundaries_hash
        from sdlclib.jsonio import read_json, sha256_file, write_json_atomic
        from sdlclib.state import state_path

        head = head_sha(str(self.env.worktree))
        spec_path = self.env.worktree / "docs" / "spec.md"
        spec_path.parent.mkdir(parents=True, exist_ok=True)
        spec_path.write_text("spec\n", encoding="utf-8")
        boundaries = ["boundary:check-command:bash run-checks.sh"]
        spec_text = spec_text_hash(str(spec_path))
        boundaries_hash = test_boundaries_hash(boundaries)
        spec_hash_value = spec_hash("docs/spec.md", spec_text, boundaries)
        spec_report = self.env.write_report("spec-accept.md", "spec report\n")
        code_report = self.env.write_report("code-accept.md", "code report\n")
        state = read_json(state_path(str(self.env.state_dir)))
        state["taskSnapshot"]["specRef"] = "docs/spec.md"
        state["taskSnapshot"]["specTextHash"] = spec_text
        state["taskSnapshot"]["specHash"] = spec_hash_value
        state["taskSnapshot"]["testBoundaries"] = boundaries
        state["taskSnapshot"]["testBoundariesHash"] = boundaries_hash
        state["sessions"]["reviews"] = [
            {
                "reviewKind": "spec",
                "kind": "spec",
                "attempt": 1,
                "sessionId": "ses_spec",
                "shaAtReview": head,
                "reportRef": spec_report,
                "reportHash": sha256_file(str(self.env.worktree / spec_report)),
                "verdict": "accept",
                "findingsImported": True,
                "productPathsCleanAfterReview": True,
                "authorizationId": "auth:spec",
            },
            {
                "reviewKind": "code",
                "kind": "code",
                "attempt": 1,
                "sessionId": "ses_code",
                "shaAtReview": head,
                "reportRef": code_report,
                "reportHash": sha256_file(str(self.env.worktree / code_report)),
                "verdict": "accept",
                "findingsImported": True,
                "productPathsCleanAfterReview": True,
                "authorizationId": "auth:code",
            },
        ]
        state["approvals"].extend(
            [
                {
                    "decision": "approved",
                    "scope": "spec+boundaries",
                    "snapshotHash": state["taskSnapshot"]["snapshotHash"],
                    "specHash": spec_hash_value,
                    "testBoundariesHash": boundaries_hash,
                },
                {
                    "decision": "approved",
                    "scope": "acceptance",
                    "snapshotHash": state["taskSnapshot"]["snapshotHash"],
                    "acceptedCommitSha": head,
                },
            ]
        )
        state["publication"]["state"] = "current"
        state["publication"]["bodyHash"] = "0" * 64
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        apply_op(
            str(self.env.state_dir),
            {"op": "record_check", "command": "bash run-checks.sh", "exitCode": 0, "verifiedSha": head, "coverageOf": 0},
            1,
            "check:finalize",
        )
        state = read_json(state_path(str(self.env.state_dir)))
        state["publication"]["state"] = "current"
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        result = apply_op(
            str(self.env.state_dir),
            {"op": "set_stage", "stage": "finalize", "status": "running"},
            2,
            "stage:finalize:evidence",
        )
        self.assertEqual(result["state"]["stage"], "finalize")

    def test_model_evidence_detects_mismatch(self):
        state = read_json(state_path(str(self.env.state_dir)))
        state["sessions"]["planning"] = {"sessionId": "s1", "modelId": "m1", "providerId": "p1"}
        state["metrics"]["usage"] = {
            "available": True,
            "perSession": [
                {"sessionId": "s1", "model": "m2", "provider": "p1", "input": 1, "output": 0, "reasoning": 0, "cacheRead": 0, "cacheWrite": 0, "cost": 0.0, "currency": None, "reported": True}
            ],
            "total": {"input": 1, "output": 0, "reasoning": 0, "cacheRead": 0, "cacheWrite": 0, "cost": 0.0},
            "partial": False,
            "missingProviders": [],
        }
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        check = {c["id"]: c for c in validate_evidence(str(self.env.state_dir))["checks"]}
        self.assertEqual(check["MODEL-01"]["status"], "fail")

    def test_evidence_requires_manual_verification_for_done(self):
        check = {c["id"]: c for c in validate_evidence(str(self.env.state_dir), for_stage="done")["checks"]}
        self.assertEqual(check["GATE-03"]["status"], "fail")
        from sdlclib import events as events_mod

        event = {
            "schemaVersion": "1.1",
            "eventId": "phase1-test-000002",
            "seq": 2,
            "timestamp": "2026-12-01T00:00:00Z",
            "runId": "phase1-test-20261201T000000Z",
            "stage": "verify",
            "eventType": "human",
            "kind": "verification",
            "event": "manual-verification-confirmed",
            "outcome": "ok",
            "evidence": {},
            "idempotencyKey": "manual-verification:1",
            "manualOpFlag": True,
        }
        events_mod.append_event(str(self.env.state_dir), event)
        check = {c["id"]: c for c in validate_evidence(str(self.env.state_dir), for_stage="done")["checks"]}
        self.assertEqual(check["GATE-03"]["status"], "pass")

    def test_closing_review_requires_human_decision_and_later_same_kind(self):
        text = block(
            "code",
            1,
            self.head,
            [{"id": "f1", "severity": "medium", "title": "bug", "path": "src/x.py", "line": 1}],
        )
        report = self._review(1, text, "changes-required", {"medium": 1})
        import_findings(str(self.env.state_dir), report, "code", 1, write=True)
        closing = block("code", 2, self.head, [], closes=["f1"], verdict="accept")
        report2 = self._review(2, closing, "accept", {})
        with self.assertRaises(SdlcError) as ctx:
            import_findings(str(self.env.state_dir), report2, "code", 2, write=True)
        self.assertEqual(ctx.exception.code, "E_FINDINGS_CLOSE_INVALID")

    def test_mutating_writers_check_source_run_and_revision(self):
        from sdlclib.state import commit_findings, state_path

        state = read_json(state_path(str(self.env.state_dir)))
        dummy = {"schemaVersion": "1.1", "eventId": "x", "seq": 1, "timestamp": "x", "runId": state["runId"], "stage": "init", "eventType": "service", "kind": "findings", "event": "x", "outcome": "ok", "evidence": {}, "automatedOpFlag": False, "manualOpFlag": False}
        with self.assertRaises(SdlcError) as ctx:
            commit_findings(str(self.env.state_dir), [], [], None, dummy, "x", expected_revision=state["revision"] - 1, expected_run_id=state["runId"])
        self.assertEqual(ctx.exception.code, "E_CONFLICT")
        with self.assertRaises(SdlcError) as ctx:
            commit_findings(str(self.env.state_dir), [], [], None, dummy, "x", expected_revision=state["revision"], expected_run_id="other-run")
        self.assertEqual(ctx.exception.code, "E_RUN_MISMATCH")

    def test_import_and_decide_are_idempotent(self):
        text = block(
            "code",
            1,
            self.head,
            [{"id": "f1", "severity": "low", "title": "x", "path": "src/x.py", "line": 1}],
        )
        report = self._review(1, text, "changes-required", {"low": 1})
        first = import_findings(str(self.env.state_dir), report, "code", 1, write=True)
        second = import_findings(str(self.env.state_dir), report, "code", 1, write=True)
        self.assertTrue(second["deduplicated"])
        self.assertEqual(len(first["findings"]), len(second["findings"]))
        decide_finding(str(self.env.state_dir), "f1", "rejected", rationale="no", write=True)
        again = decide_finding(str(self.env.state_dir), "f1", "rejected", rationale="no", write=True)
        self.assertTrue(again["deduplicated"])

    def test_waiver_requires_actual_review_limit(self):
        text = block(
            "code",
            1,
            self.head,
            [{"id": "f1", "severity": "low", "title": "x", "path": "src/x.py", "line": 1}],
        )
        report = self._review(1, text, "changes-required", {"low": 1})
        import_findings(str(self.env.state_dir), report, "code", 1, write=True)
        state = read_json(state_path(str(self.env.state_dir)))
        state["approvals"].append(
            {
                "decision": "approved",
                "scope": "limit-exhausted",
                "approvalId": "w-early",
                "snapshotHash": state["taskSnapshot"]["snapshotHash"],
                "limitKind": "code",
                "counter": 2,
                "max": 2,
                "decidedBy": "human",
            }
        )
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        with self.assertRaises(SdlcError) as ctx:
            decide_finding(
                str(self.env.state_dir),
                "f1",
                "accepted-risk",
                waiver_approval="w-early",
                rationale="risk",
                write=True,
            )
        self.assertEqual(ctx.exception.code, "E_WAIVER_INVALID")

    def test_human_waiver_at_review_limit(self):
        text = block(
            "code",
            1,
            self.head,
            [{"id": "f1", "severity": "high", "title": "risk", "path": "src/x.py", "line": 1}],
        )
        report = self._review(1, text, "changes-required", {"high": 1})
        import_findings(str(self.env.state_dir), report, "code", 1, write=True)
        state = read_json(state_path(str(self.env.state_dir)))
        state["codeReReviews"] = 2
        state["approvals"].append(
            {
                "decision": "approved",
                "scope": "limit-exhausted",
                "approvalId": "w1",
                "snapshotHash": state["taskSnapshot"]["snapshotHash"],
                "limitKind": "code",
                "counter": 2,
                "max": 2,
                "allowedActions": ["accepted-risk", "fixed"],
                "decidedBy": "human",
                "evidenceRef": "human limit decision",
            }
        )
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        with self.assertRaises(SdlcError) as ctx:
            decide_finding(
                str(self.env.state_dir),
                "f1",
                "accepted-risk",
                rationale="accepted by human",
                write=True,
            )
        self.assertEqual(ctx.exception.code, "E_WAIVER_REQUIRED")
        decide_finding(
            str(self.env.state_dir),
            "f1",
            "accepted-risk",
            rationale="accepted by human",
            waiver_approval="w1",
            decided_by="human",
            write=True,
        )
        state = read_state(str(self.env.state_dir))
        finding = next(f for f in state["findings"] if f["id"] == "f1")
        self.assertEqual(finding["status"], "waived")
        self.assertTrue(finding["waiverApprovalId"])
        check = {c["id"]: c for c in validate_evidence(str(self.env.state_dir))["checks"]}
        self.assertEqual(check["REVIEW-03"]["status"], "pass")

    def test_waiver_respects_allowed_actions_and_snapshot_binding(self):
        text = block(
            "code",
            1,
            self.head,
            [{"id": "f1", "severity": "high", "title": "risk", "path": "src/x.py", "line": 1}],
        )
        report = self._review(1, text, "changes-required", {"high": 1})
        import_findings(str(self.env.state_dir), report, "code", 1, write=True)
        state = read_json(state_path(str(self.env.state_dir)))
        state["codeReReviews"] = 2
        state["approvals"].extend(
            [
                {
                    "decision": "approved",
                    "scope": "limit-exhausted",
                    "approvalId": "w-fixed-only",
                    "snapshotHash": state["taskSnapshot"]["snapshotHash"],
                    "limitKind": "code",
                    "counter": 2,
                    "max": 2,
                    "allowedActions": ["fixed"],
                    "decidedBy": "human",
                },
                {
                    "decision": "approved",
                    "scope": "limit-exhausted",
                    "approvalId": "w-stale-snapshot",
                    "snapshotHash": "0" * 64,
                    "limitKind": "code",
                    "counter": 2,
                    "max": 2,
                    "allowedActions": ["accepted-risk", "fixed"],
                    "decidedBy": "human",
                },
            ]
        )
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        with self.assertRaises(SdlcError) as ctx:
            decide_finding(
                str(self.env.state_dir),
                "f1",
                "accepted-risk",
                waiver_approval="w-fixed-only",
                rationale="risk",
                write=True,
            )
        self.assertEqual(ctx.exception.code, "E_WAIVER_INVALID")
        with self.assertRaises(SdlcError) as ctx:
            decide_finding(
                str(self.env.state_dir),
                "f1",
                "accepted-risk",
                waiver_approval="w-stale-snapshot",
                rationale="risk",
                write=True,
            )
        self.assertEqual(ctx.exception.code, "E_WAIVER_INVALID")

    def test_unstructured_and_mismatched_reports(self):
        report = self._review(1, "no machine block\n", "changes-required", {})
        with self.assertRaises(SdlcError) as ctx:
            import_findings(str(self.env.state_dir), report, "code", 1, write=True)
        self.assertEqual(ctx.exception.code, "E_FINDINGS_UNSTRUCTURED")

    def test_finding_conflict_is_rejected(self):
        text = block(
            "spec",
            1,
            self.head,
            [{"id": "s1", "severity": "low", "title": "x", "path": "spec.md", "line": 1}],
        )
        report = self._review(1, text, "changes-required", {"low": 1}, kind="spec")
        import_findings(str(self.env.state_dir), report, "spec", 1, write=True)
        decide_finding(str(self.env.state_dir), "s1", "rejected", rationale="no", write=True)
        with self.assertRaises(SdlcError) as ctx:
            decide_finding(str(self.env.state_dir), "s1", "fixed", fix_sha=self.head, write=True)
        self.assertEqual(ctx.exception.code, "E_FINDING_ALREADY_DECIDED")


if __name__ == "__main__":
    unittest.main()
