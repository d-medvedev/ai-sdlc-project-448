"""Phase 7 — tool-only end-to-end scenarios (Init -> Done, gates, duplicates).

Real OpenCode TUI sessions, real GitHub and the target training project are
out of scope here.  Everything below runs against temp git/state and a fake
``gh``.  See ``docs/reviews/phase7-e2e.md`` for the honest status matrix.
"""
import os
import re
import unittest

from sdlclib import audit, publisher
from sdlclib.errors import SdlcError
from sdlclib.evidence import validate as validate_evidence
from sdlclib.jsonio import read_json, sha256_file
from sdlclib.state import read_state, state_path, validate_state_file
from sdlclib import events as events_mod
from tests.phase7_support import (
    FakeGh,
    RunHarness,
    complete_happy_path,
    start_visibility,
    write_spec,
)
from tests.support import temp_env

CHECKPOINT_RE = re.compile(r"<!-- sdlc:checkpoint:([^ >]+)")


class Phase7HappyPathTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init(run_id="phase7-e2e")
        self.fake = FakeGh()
        self._old_gh = publisher._gh
        publisher._gh = self.fake
        self.addCleanup(self._restore_gh)

    def _restore_gh(self):
        publisher._gh = self._old_gh

    def test_full_happy_path_init_to_done_and_final_bundle(self):
        harness, bundle = complete_happy_path(self.env)
        state = read_state(str(self.env.state_dir))

        self.assertEqual(state["stage"], "done")
        self.assertEqual(state["status"], "completed")
        self.assertIsNotNone(state["finalizeSha"])
        self.assertIsNotNone(state["mergeSha"])
        self.assertIsNone(state["pendingAction"])
        self.assertEqual(state["publication"]["state"], "current")
        self.assertEqual(state["publication"]["queue"], [])
        self.assertEqual(state["publication"]["retry"], None)
        self.assertTrue(validate_state_file(str(self.env.state_dir))["ok"])

        # Human decisions are recorded only through gates/findings, and the
        # two independent reviews are bound to authorizations.
        scopes = [approval.get("scope") for approval in state["approvals"]]
        self.assertIn("visibility", scopes)
        self.assertIn("spec+boundaries", scopes)
        self.assertIn("acceptance", scopes)
        self.assertIn("merge", scopes)
        self.assertEqual(len(state["sessions"]["reviews"]), 2)
        self.assertTrue(all(r.get("authorizationId") for r in state["sessions"]["reviews"]))
        self.assertTrue(all(r.get("findingsImported") for r in state["sessions"]["reviews"]))
        self.assertEqual(state["codeReReviews"], 0)
        self.assertEqual(state["specReReviews"], 0)

        # Metrics use the explicit automated/(automated+manual) denominator.
        metrics = state["metrics"]
        self.assertEqual(metrics["manualOps"], 6, metrics)
        self.assertEqual(metrics["automatedOps"], 3, metrics)
        self.assertEqual(
            metrics["automatedOpsRatio"],
            metrics["automatedOps"] / (metrics["automatedOps"] + metrics["manualOps"]),
        )

        # Final bundle is a self-contained, acyclic snapshot.
        self.assertTrue(validate_state_file(str(self.env.state_dir))["ok"])
        verified = audit.verify_bundle(str(self.env.state_dir), bundle["path"])
        self.assertTrue(verified["ok"], verified["problems"])
        self.assertFalse(verified["stale"])
        self.assertFalse(verified["historical"])
        self.assertTrue(os.path.exists(bundle["path"]))
        bundle_obj = read_json(bundle["path"])
        self.assertEqual(len(bundle_obj["reviews"]), 2)
        for review in bundle_obj["reviews"]:
            self.assertEqual(review["report"]["sha256"], review["reportHash"])
        self.assertEqual(bundle_obj["state"]["sha256"], sha256_file(state_path(str(self.env.state_dir))))
        self.assertEqual(
            bundle_obj["events"]["sha256"],
            sha256_file(events_mod.events_path(str(self.env.state_dir))),
        )

        # Independent bundle check through the public evidence command.
        report = validate_evidence(str(self.env.state_dir), bundle=bundle["path"])
        checks = {check["id"]: check for check in report["checks"]}
        self.assertTrue(report["ok"], report["blocking"])
        self.assertEqual(checks["BUNDLE-01"]["status"], "pass")
        self.assertEqual(checks["MET-01"]["status"], "pass")
        self.assertFalse(report["written"])

        # One Issue per runId, history comments are unique, repeated sync is
        # idempotent, and the PR was recorded once.
        self.assertEqual(self.fake.issue_creates, 1)
        comments = self.fake.comments[1]
        markers = [CHECKPOINT_RE.search(item["body"]).group(1) for item in comments]
        self.assertEqual(len(markers), len(set(markers)))
        before = len(comments)
        publisher.sync(str(self.env.state_dir))
        self.assertEqual(len(self.fake.comments[1]), before)
        self.assertEqual(state["prRef"]["number"], 1)

        # Audit bundle must not mutate state/events.
        state_hash = sha256_file(state_path(str(self.env.state_dir)))
        events_hash = sha256_file(events_mod.events_path(str(self.env.state_dir)))
        audit.bundle(str(self.env.state_dir))
        self.assertEqual(sha256_file(state_path(str(self.env.state_dir))), state_hash)
        self.assertEqual(sha256_file(events_mod.events_path(str(self.env.state_dir))), events_hash)

    def test_human_gates_are_recorded_before_answering_and_visibility_is_tui_only(self):
        harness = RunHarness(self.env)
        with self.assertRaises(SdlcError) as ctx:
            harness.ask("visibility", "gate-visibility", publish="always", text="Publish?")
        self.assertEqual(ctx.exception.code, "E_VISIBILITY_PUBLISH")
        with self.assertRaises(SdlcError) as ctx:
            harness.ask("question", "gate-early", text="Proceed?")
        self.assertEqual(ctx.exception.code, "E_VISIBILITY_REQUIRED")

        harness.ask("visibility", "gate-visibility", publish="never", text="Publish?")
        pending = harness.state()
        self.assertEqual(pending["status"], "waiting-human")
        self.assertEqual(pending["pendingAction"]["questionId"], "gate-visibility")
        self.assertEqual(self.fake.issues, [])
        harness.answer("gate-visibility", scope="visibility")
        state = harness.state()
        self.assertIsNone(state["pendingAction"])
        self.assertEqual(state["status"], "running")
        self.assertTrue(state["visibilityAgreedAt"])

        harness.ask("question", "gate-grill", text="Approve the plan?")
        self.assertEqual(harness.state()["status"], "waiting-human")
        harness.answer("gate-grill")
        with self.assertRaises(SdlcError) as ctx:
            harness.answer("gate-grill", decision="rejected", option="no", evidence={"note": "other"})
        self.assertEqual(ctx.exception.code, "E_QUESTION_ALREADY_ANSWERED")
        # No duplicate question/decision comments after repeated sync.
        before = len(self.fake.comments[1])
        publisher.sync(str(self.env.state_dir))
        publisher.sync(str(self.env.state_dir))
        self.assertEqual(len(self.fake.comments[1]), before)

    def test_repeated_reviews_hit_the_configured_limit_and_do_not_reset_counters(self):
        harness = RunHarness(self.env)
        write_spec(self.env)
        for attempt in (1, 2, 3):
            harness.review(
                "code",
                attempt,
                verdict="changes-required",
                findings=[
                    {
                        "id": f"code-finding-{attempt}",
                        "severity": "medium",
                        "title": "needs a fix",
                        "path": "src/wordfreq.py",
                        "line": 1,
                    }
                ],
            )
        state = harness.state()
        self.assertEqual(state["codeReReviews"], 2)
        self.assertEqual(len(state["sessions"]["reviews"]), 3)
        with self.assertRaises(SdlcError) as ctx:
            harness.authorize("code")
        self.assertEqual(ctx.exception.code, "E_REVIEW_LIMIT")
        self.assertTrue(ctx.exception.details["requiresHuman"])
        self.assertEqual(ctx.exception.details["nextAttempt"], 4)
        # Open findings block the guarded finalize stage.
        with self.assertRaises(SdlcError) as ctx:
            harness.apply({"op": "set_stage", "stage": "finalize", "status": "running"})
        self.assertEqual(ctx.exception.code, "E_OPEN_FINDINGS")

    def test_spec_review_limit_exhaustion_keeps_counter(self):
        harness = RunHarness(self.env)
        write_spec(self.env)
        for attempt in (1, 2, 3):
            harness.review(
                "spec",
                attempt,
                verdict="changes-required",
                findings=[
                    {
                        "id": f"spec-finding-{attempt}",
                        "severity": "low",
                        "title": "spec issue",
                        "path": "docs/spec.md",
                        "line": 1,
                    }
                ],
            )
        state = harness.state()
        self.assertEqual(state["specReReviews"], 2)
        with self.assertRaises(SdlcError) as ctx:
            harness.authorize("spec")
        self.assertEqual(ctx.exception.code, "E_REVIEW_LIMIT")
        self.assertEqual(ctx.exception.details["kind"], "spec")

    def test_blocked_state_requires_human_exit_and_keeps_counters(self):
        harness = RunHarness(self.env)
        write_spec(self.env)
        start_visibility(harness)
        harness.review(
            "spec",
            1,
            verdict="changes-required",
            findings=[
                {
                    "id": "spec-finding-blocked",
                    "severity": "low",
                    "title": "blocked exit check",
                    "path": "docs/spec.md",
                    "line": 1,
                }
            ],
        )
        before = harness.state()
        harness.sync()
        harness.apply({"op": "set_stage", "stage": "init", "status": "blocked"})
        self.assertEqual(harness.state()["status"], "blocked")
        harness.ask("blocked-exit", "gate-blocked", text="Exit blocked?")
        self.assertEqual(harness.state()["status"], "waiting-human")
        self.assertEqual(harness.state()["pendingAction"]["kind"], "blocked-exit")
        harness.answer("gate-blocked", scope="blocked-exit")
        after = harness.state()
        self.assertEqual(after["status"], "running")
        self.assertIsNone(after["pendingAction"])
        self.assertEqual(after["specReReviews"], before["specReReviews"])
        self.assertEqual(len(after["sessions"]["reviews"]), len(before["sessions"]["reviews"]))

    def test_rejected_spec_approval_does_not_start_implementation(self):
        harness = RunHarness(self.env)
        write_spec(self.env)
        start_visibility(harness)
        harness.ask("approval", "gate-spec", text="Approve spec?")
        harness.answer("gate-spec", decision="rejected", option="no", scope="spec+boundaries")
        state = harness.state()
        self.assertIsNone(state["sessions"]["implementation"])
        self.assertIsNone(state["taskSnapshot"]["specHash"])
        with self.assertRaises(SdlcError) as ctx:
            harness.apply({"op": "set_stage", "stage": "implement", "status": "running"})
        self.assertEqual(ctx.exception.code, "E_APPROVAL_REQUIRED")


if __name__ == "__main__":
    unittest.main()
