import copy
import os
import unittest

from sdlclib.errors import SdlcError
from sdlclib.git_utils import head_sha
from sdlclib.jsonio import read_json, write_json_atomic
from sdlclib.state import apply_op, read_state, state_path, validate_state_file
from tests.support import git_commit, temp_env


class StateOpsTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init()

    def test_init_creates_v2_state_and_event(self):
        state = read_state(str(self.env.state_dir))
        self.assertEqual(state["schemaVersion"], 2)
        self.assertEqual(state["stage"], "init")
        self.assertEqual(state["approvals"][0]["scope"], "run-permission")
        self.assertEqual(state["publication"]["state"], "disabled")
        lines = (self.env.state_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 1)
        self.assertEqual(read_json(state_path(str(self.env.state_dir)))["revision"], 1)
        self.assertTrue(validate_state_file(str(self.env.state_dir))["ok"])

    def test_expected_revision_conflict_is_rejected(self):
        op = {
            "op": "record_session",
            "role": "planning",
            "sessionId": "ses_plan",
            "attempt": 1,
        }
        apply_op(str(self.env.state_dir), op, 1, "session:one")
        with self.assertRaises(SdlcError) as ctx:
            apply_op(str(self.env.state_dir), op, 1, "session:two")
        self.assertEqual(ctx.exception.code, "E_CONFLICT")

    def test_init_same_run_and_snapshot_is_idempotent(self):
        again = self.env.init()
        self.assertTrue(again["deduplicated"])
        self.assertEqual(again["state"]["revision"], 1)

    def test_init_archives_completed_state_without_touching_events(self):
        path = state_path(str(self.env.state_dir))
        state = read_json(path)
        state["status"] = "completed"
        write_json_atomic(path, state)
        before = (self.env.state_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()
        result = self.env.init(run_id="phase1-test-20261202T000000Z", archive_current=True)
        self.assertFalse(result["deduplicated"])
        self.assertEqual(result["state"]["runId"], "phase1-test-20261202T000000Z")
        archive = self.env.state_dir / "archive" / "state.phase1-test-20261201T000000Z.json"
        self.assertTrue(archive.exists())
        after = (self.env.state_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(after), len(before) + 1)

    def test_record_session_planning_and_idempotency(self):
        op = {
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
            "artifactRef": "docs/spec.md",
        }
        first = apply_op(str(self.env.state_dir), op, 1, "session:plan")
        self.assertFalse(first["deduplicated"])
        self.assertEqual(first["state"]["revision"], 2)
        self.assertEqual(first["state"]["sessions"]["planning"]["sessionId"], "ses_plan")
        second = apply_op(str(self.env.state_dir), op, 999, "session:plan")
        self.assertTrue(second["deduplicated"])
        self.assertEqual(second["state"]["revision"], 2)
        lines = (self.env.state_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 2)

    def test_idempotency_conflict_is_rejected(self):
        op1 = {"op": "set_pr", "number": 1, "repository": "a/b", "url": "https://example/1", "head": "h", "base": "main"}
        apply_op(str(self.env.state_dir), op1, 1, "same-key")
        op2 = {"op": "set_pr", "number": 2, "repository": "a/b", "url": "https://example/2", "head": "h", "base": "main"}
        with self.assertRaises(SdlcError) as ctx:
            apply_op(str(self.env.state_dir), op2, 2, "same-key")
        self.assertEqual(ctx.exception.code, "E_IDEMPOTENCY_CONFLICT")

    def test_record_check_requires_manifest_command_and_current_head(self):
        head = head_sha(str(self.env.worktree))
        op = {
            "op": "record_check",
            "command": "bash run-checks.sh",
            "exitCode": 0,
            "verifiedSha": head,
            "coverageOf": 0,
        }
        result = apply_op(str(self.env.state_dir), op, 1, "check:1")
        self.assertEqual(result["state"]["checks"][0]["exitCode"], 0)
        bad = dict(op, command="python3 -m unittest")
        with self.assertRaises(SdlcError) as ctx:
            apply_op(str(self.env.state_dir), bad, 2, "check:2")
        self.assertEqual(ctx.exception.code, "E_CHECK_COVERAGE_MISMATCH")
        old = head
        new = git_commit(str(self.env.worktree))
        stale = dict(op, verifiedSha=old)
        with self.assertRaises(SdlcError) as ctx:
            apply_op(str(self.env.state_dir), stale, 2, "check:stale")
        self.assertEqual(ctx.exception.code, "E_CHECK_STALE_SHA")
        missing = dict(op, verifiedSha="f" * 40)
        with self.assertRaises(SdlcError) as ctx:
            apply_op(str(self.env.state_dir), missing, 2, "check:missing")
        self.assertEqual(ctx.exception.code, "E_CHECK_SHA_NOT_FOUND")
        # The old check must not satisfy the acceptance gate at the new HEAD.
        with self.assertRaises(SdlcError) as ctx:
            apply_op(
                str(self.env.state_dir),
                {"op": "set_stage", "stage": "acceptance", "status": "running"},
                2,
                "stage:acceptance",
            )
        self.assertEqual(ctx.exception.code, "E_CHECKS_REQUIRED")

    def test_set_finalize_requires_acceptance_and_valid_git_invariants(self):
        accepted = head_sha(str(self.env.worktree))
        state = read_json(state_path(str(self.env.state_dir)))
        state["approvals"].append(
            {
                "decision": "approved",
                "scope": "acceptance",
                "snapshotHash": state["taskSnapshot"]["snapshotHash"],
                "acceptedCommitSha": accepted,
            }
        )
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        finalize = git_commit(str(self.env.worktree))
        result = apply_op(
            str(self.env.state_dir),
            {"op": "set_finalize", "finalizeSha": finalize, "prePushDiffEmpty": True},
            1,
            "finalize:1",
        )
        self.assertEqual(result["state"]["finalizeSha"], finalize)
        apply_op(
            str(self.env.state_dir),
            {"op": "set_pr", "number": 1, "repository": "a/b", "url": "https://example/1", "head": "h", "base": "main"},
            2,
            "pr:1",
        )
        state = read_state(str(self.env.state_dir))
        self.assertEqual(state["prRef"]["number"], 1)
        with self.assertRaises(SdlcError) as ctx:
            apply_op(
                str(self.env.state_dir),
                {"op": "set_stage", "stage": "plan", "status": "running", "approvals": []},
                3,
                "bad:1",
            )
        self.assertEqual(ctx.exception.code, "E_OP_INVALID")

    def test_publication_stale_blocks_stage_change(self):
        path = state_path(str(self.env.state_dir))
        state = read_json(path)
        state["visibilityAgreedAt"] = "2026-12-01T00:00:00Z"
        state["publication"]["state"] = "stale"
        write_json_atomic(path, state)
        with self.assertRaises(SdlcError) as ctx:
            apply_op(
                str(self.env.state_dir),
                {"op": "set_stage", "stage": "plan", "status": "running"},
                1,
                "stage:plan",
            )
        self.assertEqual(ctx.exception.code, "E_PUBLICATION_STALE")

    def test_stage_guard_blocks_missing_spec_approval(self):
        with self.assertRaises(SdlcError) as ctx:
            apply_op(
                str(self.env.state_dir),
                {"op": "set_stage", "stage": "implement", "status": "running", "lastCompletedStage": "spec-approval"},
                1,
                "stage:implement",
            )
        self.assertEqual(ctx.exception.code, "E_APPROVAL_REQUIRED")

    def test_findings_imported_is_not_an_input_field(self):
        report_ref = self.env.write_report()
        review = {
            "op": "record_session",
            "role": "review",
            "reviewKind": "code",
            "attempt": 1,
            "sessionId": "ses_review",
            "shaAtReview": "d" * 40,
            "reportRef": report_ref,
            "verdict": "changes-required",
            "findingsImported": True,
        }
        with self.assertRaises(SdlcError) as ctx:
            apply_op(str(self.env.state_dir), review, 1, "review:ownership")
        self.assertEqual(ctx.exception.code, "E_OP_INVALID")

    def test_publication_queue_is_built_for_checkpoints(self):
        state = read_json(state_path(str(self.env.state_dir)))
        state["visibilityAgreedAt"] = "2026-12-01T00:00:00Z"
        state["publication"]["state"] = "current"
        state["publication"]["bodyHash"] = "0" * 64
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        result = apply_op(
            str(self.env.state_dir),
            {"op": "set_stage", "stage": "plan", "status": "running"},
            1,
            "stage:plan:queue",
        )
        queue = result["state"]["publication"]["queue"]
        self.assertEqual(len(queue), 1)
        self.assertEqual(queue[0]["checkpointId"], result["event"]["eventId"])
        self.assertEqual(result["state"]["publication"]["state"], "stale")
        again = apply_op(
            str(self.env.state_dir),
            {"op": "set_stage", "stage": "plan", "status": "running"},
            1,
            "stage:plan:queue",
        )
        self.assertTrue(again["deduplicated"])
        self.assertEqual(len(again["state"]["publication"]["queue"]), 1)

    def test_event_classification_for_delegation_resume_and_stage(self):
        first = apply_op(
            str(self.env.state_dir),
            {"op": "record_session", "role": "planning", "sessionId": "ses_plan", "attempt": 1},
            1,
            "session:delegation",
        )
        self.assertEqual(first["event"]["eventType"], "operation")
        self.assertEqual(first["event"]["kind"], "delegation")
        self.assertEqual(first["event"]["event"], "session-delegated")
        second = apply_op(
            str(self.env.state_dir),
            {"op": "record_session", "role": "planning", "sessionId": "ses_plan", "attempt": 2, "pass": 2},
            2,
            "session:resume",
        )
        self.assertEqual(second["event"]["kind"], "resume")
        self.assertEqual(second["event"]["event"], "session-resumed")
        stage = apply_op(
            str(self.env.state_dir),
            {"op": "set_stage", "stage": "plan", "status": "running"},
            3,
            "stage:classify",
        )
        self.assertEqual(stage["event"]["eventType"], "checkpoint")
        self.assertEqual(stage["event"]["kind"], "stage")
        self.assertEqual(stage["event"]["fromStage"], "init")
        self.assertEqual(stage["event"]["toStage"], "plan")

    def test_rejected_and_stale_approvals_do_not_satisfy_gate(self):
        path = state_path(str(self.env.state_dir))
        state = read_json(path)
        state["taskSnapshot"]["specRef"] = "docs/spec.md"
        state["taskSnapshot"]["specTextHash"] = "a" * 64
        state["taskSnapshot"]["specHash"] = "b" * 64
        state["taskSnapshot"]["testBoundaries"] = ["boundary:check-command:bash run-checks.sh"]
        state["taskSnapshot"]["testBoundariesHash"] = "c" * 64
        approval = {
            "decision": "rejected",
            "scope": "spec+boundaries",
            "snapshotHash": state["taskSnapshot"]["snapshotHash"],
            "specHash": "b" * 64,
            "testBoundariesHash": "c" * 64,
        }
        state["approvals"].append(approval)
        write_json_atomic(path, state)
        with self.assertRaises(SdlcError) as ctx:
            apply_op(
                str(self.env.state_dir),
                {"op": "set_stage", "stage": "implement", "status": "running"},
                1,
                "stage:rejected-approval",
            )
        self.assertEqual(ctx.exception.code, "E_APPROVAL_REQUIRED")
        state = read_json(path)
        state["approvals"][-1]["decision"] = "approved"
        state["approvals"][-1]["specHash"] = "d" * 64
        write_json_atomic(path, state)
        with self.assertRaises(SdlcError) as ctx:
            apply_op(
                str(self.env.state_dir),
                {"op": "set_stage", "stage": "implement", "status": "running"},
                1,
                "stage:stale-approval",
            )
        self.assertEqual(ctx.exception.code, "E_APPROVAL_REQUIRED")
        state = read_json(path)
        state["approvals"][-1]["specHash"] = state["taskSnapshot"]["specHash"]
        write_json_atomic(path, state)
        result = apply_op(
            str(self.env.state_dir),
            {"op": "set_stage", "stage": "implement", "status": "running"},
            1,
            "stage:valid-approval",
        )
        self.assertEqual(result["state"]["stage"], "implement")

    def test_acceptance_approval_requires_real_commit(self):
        state = read_json(state_path(str(self.env.state_dir)))
        state["approvals"].append(
            {
                "decision": "approved",
                "scope": "acceptance",
                "snapshotHash": state["taskSnapshot"]["snapshotHash"],
                "acceptedCommitSha": "f" * 40,
            }
        )
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        with self.assertRaises(SdlcError) as ctx:
            apply_op(
                str(self.env.state_dir),
                {"op": "set_stage", "stage": "review-code", "status": "running"},
                1,
                "stage:bad-acceptance",
            )
        self.assertEqual(ctx.exception.code, "E_APPROVAL_REQUIRED")

    def test_acceptance_approval_is_stale_after_product_diff(self):
        state = read_json(state_path(str(self.env.state_dir)))
        accepted = head_sha(str(self.env.worktree))
        state["approvals"].append(
            {
                "decision": "approved",
                "scope": "acceptance",
                "snapshotHash": state["taskSnapshot"]["snapshotHash"],
                "acceptedCommitSha": accepted,
            }
        )
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        git_commit(str(self.env.worktree), relpath="src/wordfreq.py", message="product change")
        with self.assertRaises(SdlcError) as ctx:
            apply_op(
                str(self.env.state_dir),
                {"op": "set_stage", "stage": "review-code", "status": "running"},
                1,
                "stage:stale-acceptance",
            )
        self.assertEqual(ctx.exception.code, "E_APPROVAL_REQUIRED")

    def test_acceptance_approval_survives_archive_only_diff(self):
        state = read_json(state_path(str(self.env.state_dir)))
        accepted = head_sha(str(self.env.worktree))
        state["approvals"].append(
            {
                "decision": "approved",
                "scope": "acceptance",
                "snapshotHash": state["taskSnapshot"]["snapshotHash"],
                "acceptedCommitSha": accepted,
            }
        )
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        git_commit(str(self.env.worktree), relpath="docs/archive/run/keep.txt", message="archive")
        result = apply_op(
            str(self.env.state_dir),
            {"op": "set_stage", "stage": "review-code", "status": "running"},
            1,
            "stage:archive-only",
        )
        self.assertEqual(result["state"]["stage"], "review-code")

    def test_unimported_findings_block_finalize(self):
        report_ref = self.env.write_report()
        auth = self.env.authorize_review("code")
        review = {
            "op": "record_session",
            "role": "review",
            "reviewKind": "code",
            "attempt": 1,
            "sessionId": "ses_review",
            "shaAtReview": "d" * 40,
            "reportRef": report_ref,
            "verdict": "changes-required",
            "findingsSeverity": {"medium": 1},
            "authorizationId": auth["id"],
        }
        apply_op(str(self.env.state_dir), review, 2, "review:1")
        with self.assertRaises(SdlcError) as ctx:
            apply_op(
                str(self.env.state_dir),
                {"op": "set_stage", "stage": "finalize", "status": "running"},
                3,
                "stage:finalize",
            )
        self.assertEqual(ctx.exception.code, "E_FINDINGS_NOT_IMPORTED")

    def test_validate_state_blocks_unimported_findings_at_finalize(self):
        report_ref = self.env.write_report()
        auth = self.env.authorize_review("code")
        review = {
            "op": "record_session",
            "role": "review",
            "reviewKind": "code",
            "attempt": 1,
            "sessionId": "ses_review",
            "shaAtReview": "d" * 40,
            "reportRef": report_ref,
            "verdict": "changes-required",
            "findingsSeverity": {"medium": 1},
            "authorizationId": auth["id"],
        }
        apply_op(str(self.env.state_dir), review, 2, "review:validate")
        path = state_path(str(self.env.state_dir))
        state = read_json(path)
        state["stage"] = "finalize"
        write_json_atomic(path, state)
        with self.assertRaises(SdlcError) as ctx:
            validate_state_file(str(self.env.state_dir))
        self.assertEqual(ctx.exception.code, "E_FINDINGS_NOT_IMPORTED")

    def test_review_report_sensitive_content_rejected(self):
        report_ref = self.env.write_report(text="worktree: /Users/example/project\n")
        auth = self.env.authorize_review("code")
        review = {
            "op": "record_session",
            "role": "review",
            "reviewKind": "code",
            "attempt": 1,
            "sessionId": "ses_review",
            "shaAtReview": "d" * 40,
            "reportRef": report_ref,
            "verdict": "changes-required",
            "authorizationId": auth["id"],
        }
        with self.assertRaises(SdlcError) as ctx:
            apply_op(str(self.env.state_dir), review, 2, "review:sensitive")
        self.assertEqual(ctx.exception.code, "E_SENSITIVE_CONTENT")


if __name__ == "__main__":
    unittest.main()
