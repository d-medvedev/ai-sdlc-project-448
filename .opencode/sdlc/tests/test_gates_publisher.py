import json
import unittest

from sdlclib import gates, metrics, publisher
from sdlclib.errors import SdlcError
from sdlclib.evidence import validate as validate_evidence
from sdlclib.findings import decide_finding
from sdlclib.git_utils import head_sha
from sdlclib.jsonio import read_json, write_json_atomic
from sdlclib.state import approval_valid, commit_gate, read_state, state_path
from tests.support import temp_env


class FakeGh:
    def __init__(self):
        self.issue = None
        self.comments = []
        self.fail = False
        self.tamper_body = False
        self.tamper_comment = False
        self.pr = {"state": "MERGED", "mergeCommit": {"oid": "a" * 40}}

    @staticmethod
    def _tamper(text):
        if "stage:" in text:
            return text.replace("stage:", "stag e:", 1)
        return text + "tampered\n"

    def __call__(self, args):
        if self.fail:
            raise SdlcError("E_GH", "simulated gh failure", exit_code=4)
        cmd = args[:2]
        if cmd == ["issue", "list"]:
            return json.dumps([self.issue] if self.issue else [])
        if cmd == ["issue", "create"]:
            body = args[args.index("--body") + 1]
            self.issue = {"number": 1, "url": "https://example/issue/1", "title": "[run] SDLC", "body": body}
            return self.issue["url"]
        if cmd == ["issue", "view"]:
            issue = dict(self.issue)
            if self.tamper_body and issue.get("body"):
                issue["body"] = self._tamper(issue["body"])
            comments = [dict(item) for item in self.comments]
            if self.tamper_comment:
                for item in comments:
                    item["body"] = self._tamper(item.get("body") or "")
            return json.dumps({**issue, "comments": comments})
        if cmd == ["issue", "comment"]:
            body = args[args.index("--body") + 1]
            self.comments.append({"body": body, "url": f"https://example/comment/{len(self.comments)+1}"})
            return ""
        if cmd == ["issue", "edit"]:
            body = args[args.index("--body") + 1]
            self.issue["body"] = body
            return ""
        if cmd == ["pr", "view"]:
            return json.dumps(self.pr)
        raise SdlcError("E_GH_TEST", f"unexpected gh args: {args}", exit_code=4)


class GatePublisherTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init()
        state = read_json(state_path(str(self.env.state_dir)))
        state["visibilityAgreedAt"] = "2026-12-01T00:00:00Z"
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        self.fake = FakeGh()
        self._old_gh = publisher._gh
        publisher._gh = self.fake

    def tearDown(self):
        publisher._gh = self._old_gh

    def question(self, text="Approve?"):
        return {"text": text, "options": [{"id": "yes", "label": "Yes", "consequences": "ok"}], "refs": []}

    def test_ask_answer_publish_no_duplicates_and_body_current(self):
        asked = gates.ask(str(self.env.state_dir), "question", self.question(), publish="always", question_id="q1")
        self.assertTrue(asked["ask_allowed"])
        self.assertIn("openQuestion: Approve?", self.fake.issue["body"])
        self.assertEqual(len(self.fake.comments), 1)
        answered = gates.answer(str(self.env.state_dir), "q1", "approved", "yes", {"note": "human"})
        self.assertEqual(answered["publishState"], "ok")
        self.assertNotIn("openQuestion:", self.fake.issue["body"])
        self.assertEqual(len(self.fake.comments), 2)
        # Repeated publish does not duplicate comments/body.
        publisher.sync(str(self.env.state_dir))
        self.assertEqual(len(self.fake.comments), 2)
        state = read_state(str(self.env.state_dir))
        self.assertIsNone(state["pendingAction"])
        self.assertTrue(any(a.get("questionId") == "q1" for a in state["approvals"]))

    def test_conflicting_answer_is_rejected(self):
        gates.ask(str(self.env.state_dir), "question", self.question(), publish="always", question_id="q2")
        gates.answer(str(self.env.state_dir), "q2", "approved", "yes", {"note": "human"})
        with self.assertRaises(SdlcError) as ctx:
            gates.answer(str(self.env.state_dir), "q2", "rejected", "no", {"note": "other"})
        self.assertEqual(ctx.exception.code, "E_QUESTION_ALREADY_ANSWERED")

    def test_publication_failure_keeps_pending_action(self):
        self.fake.fail = True
        with self.assertRaises(SdlcError) as ctx:
            gates.ask(str(self.env.state_dir), "question", self.question(), publish="always", question_id="q3")
        self.assertEqual(ctx.exception.code, "E_PUBLISH_FAILED")
        state = read_state(str(self.env.state_dir))
        self.assertEqual(state["pendingAction"]["questionId"], "q3")
        self.assertEqual(state["publication"]["state"], "failed")
        self.fake.fail = False
        publisher.sync(str(self.env.state_dir))
        self.assertEqual(read_state(str(self.env.state_dir))["pendingAction"]["questionId"], "q3")

    def test_merge_requires_matching_github_merge_sha(self):
        state = read_json(state_path(str(self.env.state_dir)))
        state["prRef"] = {"number": 7, "repository": "o/r", "url": "https://example/pr/7", "head": "h", "base": "main"}
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        gates.ask(str(self.env.state_dir), "merge", self.question("Merge?"), publish="always", question_id="m1")
        with self.assertRaises(SdlcError) as ctx:
            gates.answer(str(self.env.state_dir), "m1", "approved", "yes", {"mergeSha": "b" * 40})
        self.assertEqual(ctx.exception.code, "E_MERGE_MISMATCH")
        self.fake.pr = {"state": "MERGED", "mergeCommit": {"oid": "c" * 40}}
        result = gates.answer(str(self.env.state_dir), "m1", "approved", "yes", {"mergeSha": "c" * 40})
        self.assertEqual(result["publishState"], "ok")
        self.assertEqual(read_state(str(self.env.state_dir))["mergeSha"], "c" * 40)

    def test_spec_answer_binds_actual_hashes(self):
        spec = self.env.worktree / "docs" / "spec.md"
        spec.parent.mkdir(parents=True, exist_ok=True)
        spec.write_text("spec\n", encoding="utf-8")
        gates.ask(str(self.env.state_dir), "approval", self.question("Approve spec?"), publish="always", question_id="s1")
        result = gates.answer(
            str(self.env.state_dir),
            "s1",
            "approved",
            "yes",
            {"specRef": "docs/spec.md", "testBoundaries": ["boundary:check-command:bash run-checks.sh"]},
            write_approval="spec+boundaries",
        )
        self.assertEqual(result["publishState"], "ok")
        state = read_state(str(self.env.state_dir))
        self.assertTrue(state["taskSnapshot"]["specHash"])
        self.assertTrue(any(a.get("scope") == "spec+boundaries" for a in state["approvals"]))

    # F1 regression
    def test_repeat_ask_requires_finished_publication_and_identical_question(self):
        self.fake.fail = True
        with self.assertRaises(SdlcError) as ctx:
            gates.ask(str(self.env.state_dir), "question", self.question("Retry?"), publish="always", question_id="q-retry")
        self.assertEqual(ctx.exception.code, "E_PUBLISH_FAILED")
        with self.assertRaises(SdlcError) as ctx:
            gates.ask(str(self.env.state_dir), "question", self.question("Retry?"), publish="always", question_id="q-retry")
        self.assertEqual(ctx.exception.code, "E_PUBLISH_FAILED")
        self.assertFalse(ctx.exception.details["ask_allowed"])
        self.fake.fail = False
        retried = gates.ask(str(self.env.state_dir), "question", self.question("Retry?"), publish="always", question_id="q-retry")
        self.assertTrue(retried["ask_allowed"])
        self.assertTrue(retried["deduplicated"])
        with self.assertRaises(SdlcError) as ctx:
            gates.ask(str(self.env.state_dir), "question", self.question("Different?"), publish="always", question_id="q-retry")
        self.assertEqual(ctx.exception.code, "E_PENDING_CONFLICT")

    # F2 regressions
    def test_conflicting_option_on_repeated_answer_is_rejected(self):
        gates.ask(str(self.env.state_dir), "question", self.question(), publish="always", question_id="q-option")
        gates.answer(str(self.env.state_dir), "q-option", "approved", "yes", {"note": "human"})
        with self.assertRaises(SdlcError) as ctx:
            gates.answer(str(self.env.state_dir), "q-option", "approved", "no", {"note": "human"})
        self.assertEqual(ctx.exception.code, "E_QUESTION_ALREADY_ANSWERED")

    def test_answer_scope_must_match_gate_kind(self):
        gates.ask(str(self.env.state_dir), "question", self.question(), publish="always", question_id="q-scope")
        with self.assertRaises(SdlcError) as ctx:
            gates.answer(
                str(self.env.state_dir),
                "q-scope",
                "approved",
                "yes",
                {"note": "human"},
                write_approval="merge",
            )
        self.assertEqual(ctx.exception.code, "E_APPROVAL_SCOPE")

    def test_spec_approval_rejects_boundaries_not_in_manifest(self):
        spec = self.env.worktree / "docs" / "spec.md"
        spec.parent.mkdir(parents=True, exist_ok=True)
        spec.write_text("spec\n", encoding="utf-8")
        gates.ask(str(self.env.state_dir), "approval", self.question("Approve spec?"), publish="always", question_id="s-bad")
        with self.assertRaises(SdlcError) as ctx:
            gates.answer(
                str(self.env.state_dir),
                "s-bad",
                "approved",
                "yes",
                {"specRef": "docs/spec.md", "testBoundaries": ["boundary:check-command:bash other.sh"]},
                write_approval="spec+boundaries",
            )
        self.assertEqual(ctx.exception.code, "E_SPEC_EVIDENCE")

    def test_limit_waiver_evidence_must_match_actual_counters(self):
        evidence = {"limitKind": "code", "counter": 2, "max": 2}
        gates.ask(str(self.env.state_dir), "limit-exhausted", self.question("Waive?"), publish="always", question_id="w-stale")
        with self.assertRaises(SdlcError) as ctx:
            gates.answer(str(self.env.state_dir), "w-stale", "approved", "yes", evidence)
        self.assertEqual(ctx.exception.code, "E_WAIVER_EVIDENCE")
        state = read_json(state_path(str(self.env.state_dir)))
        state["codeReReviews"] = 2
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        result = gates.answer(str(self.env.state_dir), "w-stale", "approved", "yes", evidence)
        self.assertEqual(result["approval"]["approvalId"], "w-stale")
        self.assertEqual(result["approval"]["limitKind"], "code")
        self.assertEqual(result["approval"]["counter"], 2)
        self.assertEqual(result["approval"]["max"], 2)
        self.assertIn("accepted-risk", result["approval"]["allowedActions"])

    # F3 regressions
    def test_body_readback_verifies_actual_content_not_only_marker(self):
        gates.ask(str(self.env.state_dir), "question", self.question(), publish="always", question_id="q-body")
        gates.answer(str(self.env.state_dir), "q-body", "approved", "yes", {"note": "human"})
        self.fake.tamper_body = True
        with self.assertRaises(SdlcError) as ctx:
            publisher.sync(str(self.env.state_dir))
        self.assertEqual(ctx.exception.code, "E_READBACK")

    def test_comment_readback_verifies_actual_content_not_only_marker(self):
        gates.ask(str(self.env.state_dir), "question", self.question(), publish="always", question_id="q-comment")
        gates.answer(str(self.env.state_dir), "q-comment", "approved", "yes", {"note": "human"})
        self.fake.tamper_comment = True
        with self.assertRaises(SdlcError) as ctx:
            publisher.sync(str(self.env.state_dir))
        self.assertEqual(ctx.exception.code, "E_READBACK")

    # F4 regression
    def test_gate_comments_preserve_question_decision_consequences_and_refs(self):
        question = {
            "text": "Choose deployment?",
            "options": [
                {"id": "yes", "label": "Yes", "consequences": "ship it"},
                {"id": "no", "label": "No", "consequences": "stop here"},
            ],
            "refs": ["sha:abc123"],
            "context": "release decision",
        }
        gates.ask(str(self.env.state_dir), "question", question, publish="always", question_id="q-history")
        gates.answer(str(self.env.state_dir), "q-history", "approved", "yes", {"note": "human"})
        bodies = [item["body"] for item in self.fake.comments]
        self.assertEqual(len(bodies), 2)
        for body in bodies:
            self.assertIn("questionText: Choose deployment?", body)
            self.assertIn("option: yes | Yes | ship it", body)
            self.assertIn("option: no | No | stop here", body)
            self.assertIn("ref: sha:abc123", body)
        decision = bodies[1]
        self.assertIn("decision: approved", decision)
        self.assertIn("selectedOption: yes", decision)
        self.assertIn("selectedOptionConsequences: ship it", decision)

    # F5 regression
    def test_rejected_manual_verification_does_not_satisfy_done_gate(self):
        verification_question = {
            "text": "Verified?",
            "options": [
                {"id": "yes", "label": "Yes", "consequences": "proceed"},
                {"id": "no", "label": "No", "consequences": "stop"},
            ],
            "refs": [],
        }
        gates.ask(str(self.env.state_dir), "verification", verification_question, publish="always", question_id="v-reject")
        gates.answer(str(self.env.state_dir), "v-reject", "rejected", "no", {"note": "not verified"})
        checks = {c["id"]: c for c in validate_evidence(str(self.env.state_dir), for_stage="done")["checks"]}
        self.assertEqual(checks["GATE-03"]["status"], "fail")
        metrics_result = metrics.collect(str(self.env.state_dir))["metrics"]
        self.assertGreaterEqual(metrics_result["manualOps"], 1)
        self.assertTrue(all(not item["open"] for item in metrics_result["waitingIntervals"]))
        gates.ask(str(self.env.state_dir), "verification", verification_question, publish="always", question_id="v-approve")
        gates.answer(str(self.env.state_dir), "v-approve", "approved", "yes", {"note": "verified"})
        checks = {c["id"]: c for c in validate_evidence(str(self.env.state_dir), for_stage="done")["checks"]}
        self.assertEqual(checks["GATE-03"]["status"], "pass")

    # F6 regression
    def test_limit_waiver_approval_id_is_shared_by_findings_and_evidence(self):
        state = read_json(state_path(str(self.env.state_dir)))
        state["codeReReviews"] = 2
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        gates.ask(str(self.env.state_dir), "limit-exhausted", self.question("Waive?"), publish="always", question_id="w-shared")
        result = gates.answer(
            str(self.env.state_dir),
            "w-shared",
            "approved",
            "yes",
            {"limitKind": "code", "counter": 2, "max": 2},
        )
        self.assertEqual(result["approval"]["approvalId"], "w-shared")
        state = read_json(state_path(str(self.env.state_dir)))
        state["findings"].append(
            {
                "id": "f1",
                "reviewKind": "code",
                "attempt": 1,
                "severity": "high",
                "title": "risk",
                "path": "src/x.py",
                "line": 1,
                "status": "open",
                "decision": None,
                "decidedBy": None,
                "fixSha": None,
                "waiverApprovalId": None,
                "rationale": None,
                "closedBy": None,
            }
        )
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        decide_finding(
            str(self.env.state_dir),
            "f1",
            "accepted-risk",
            rationale="accepted by human",
            waiver_approval="w-shared",
            write=True,
        )
        checks = {c["id"]: c for c in validate_evidence(str(self.env.state_dir))["checks"]}
        self.assertEqual(checks["REVIEW-03"]["status"], "pass")

    def test_merge_approval_does_not_require_local_merge_commit(self):
        state = read_json(state_path(str(self.env.state_dir)))
        merge_sha = "f" * 40
        state["mergeSha"] = merge_sha
        state["approvals"].append(
            {
                "decision": "approved",
                "scope": "merge",
                "snapshotHash": state["taskSnapshot"]["snapshotHash"],
                "mergeSha": merge_sha,
            }
        )
        write_json_atomic(state_path(str(self.env.state_dir)), state)
        self.assertTrue(approval_valid(state, "merge"))

    # F7 regression
    def test_new_checkpoint_is_not_lost_when_body_is_unchanged(self):
        gates.ask(str(self.env.state_dir), "question", self.question(), publish="always", question_id="q-first")
        gates.answer(str(self.env.state_dir), "q-first", "approved", "yes", {"note": "human"})
        before_comment_count = len(self.fake.comments)
        state = read_state(str(self.env.state_dir))
        event = {
            "schemaVersion": "1.1",
            "eventId": None,
            "seq": None,
            "timestamp": "2026-12-01T00:00:00Z",
            "runId": state["runId"],
            "stage": state["stage"],
            "eventType": "human",
            "kind": "decision",
            "event": "noop-decision",
            "outcome": "ok",
            "evidence": {"note": "body unchanged"},
            "idempotencyKey": "noop-decision:1",
            "automatedOpFlag": False,
            "manualOpFlag": True,
        }
        commit_gate(
            str(self.env.state_dir),
            {"status": "running"},
            event,
            event["idempotencyKey"],
            expected_revision=state["revision"],
            expected_run_id=state["runId"],
        )
        publisher.sync(str(self.env.state_dir))
        self.assertEqual(len(self.fake.comments), before_comment_count + 1)
        state = read_state(str(self.env.state_dir))
        self.assertEqual(state["publication"]["queue"], [])
        self.assertIn(event["eventId"], state["publication"]["checkpoints"])
        publisher.sync(str(self.env.state_dir))
        self.assertEqual(len(self.fake.comments), before_comment_count + 1)


if __name__ == "__main__":
    unittest.main()
