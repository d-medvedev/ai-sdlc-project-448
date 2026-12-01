"""Phase 7 — negative/recovery/isolation scenarios for V1.1.

All scenarios are tool-only: temp git, temp stateDir and a fake ``gh``.  Real
OpenCode TUI, real GitHub and the pilot project remain manual/pilot work.
"""
import unittest

from sdlclib import events as events_mod
from sdlclib import audit, metrics, publisher
from sdlclib.errors import SimulatedCrash, SdlcError
from sdlclib.git_utils import filter_non_product_paths
from sdlclib.jsonio import read_json, write_json_atomic
from sdlclib.schema import load_config, validate_config
from sdlclib.state import (
    apply_op,
    approval_valid,
    read_state,
    repair_safe,
    state_path,
    validate_state_file,
)
from tests.phase7_support import (
    BOUNDARY_CHECK,
    BOUNDARY_DATASET,
    FakeGh,
    RunHarness,
    complete_happy_path,
    start_visibility,
    write_spec,
)
from tests.support import temp_env

PILOT_DOT_IGNORE = [
    ".sdlc/**",
    "docs/reviews/<runId>/**",
    "openspec/changes/archive/**",
    "docs/archive/**",
]


def set_dot_ignore(env, patterns):
    path = env.state_dir / "config.json"
    cfg = read_json(str(path))
    cfg["acceptance"]["dotIgnorePaths"] = list(patterns)
    write_json_atomic(str(path), cfg)


def reach_acceptance(env):
    harness = RunHarness(env)
    write_spec(env)
    start_visibility(harness)
    harness.transition("plan")
    harness.ask("approval", "gate-spec", text="Approve spec and boundaries?")
    harness.answer(
        "gate-spec",
        evidence={
            "specRef": "docs/spec.md",
            "testBoundaries": [BOUNDARY_CHECK, BOUNDARY_DATASET],
        },
        scope="spec+boundaries",
    )
    product_sha = harness.commit()
    harness.check()
    harness.transition("acceptance")
    harness.ask("acceptance", "gate-accept", text="Accept this result?")
    harness.answer("gate-accept", evidence={"acceptedCommitSha": product_sha})
    return harness, product_sha


class Phase7ScenarioTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init(run_id="phase7-scenario")
        self.fake = FakeGh()
        self._old_gh = publisher._gh
        publisher._gh = self.fake
        self.addCleanup(self._restore_gh)

    def _restore_gh(self):
        publisher._gh = self._old_gh

    def test_product_change_after_acceptance_invalidates_it_but_service_paths_do_not(self):
        set_dot_ignore(self.env, PILOT_DOT_IGNORE)
        harness, accepted = reach_acceptance(self.env)
        cfg = validate_config(load_config(str(self.env.state_dir)))
        state = harness.state()
        self.assertEqual(state["acceptedCommitSha"], accepted)
        self.assertTrue(approval_valid(state, "acceptance", cfg))

        run_id = state["runId"]
        harness.commit(f"docs/archive/{run_id}/finalize.md", message="project archive")
        harness.commit(
            "openspec/changes/archive/phase7/proposal.md", message="openspec archive"
        )
        harness.commit(f"docs/reviews/{run_id}/attempt-3.md", message="project review report")
        state = harness.state()
        self.assertTrue(
            approval_valid(state, "acceptance", cfg),
            "service/archive paths must not invalidate acceptance",
        )
        # runId placeholder is expanded from state, not from the report claim.
        self.assertEqual(
            filter_non_product_paths(
                [f"docs/reviews/{run_id}/x.md"],
                ["docs/reviews/<runId>/**"],
                run_id=run_id,
            ),
            [],
        )
        self.assertEqual(
            filter_non_product_paths(
                ["docs/reviews/another-run/x.md"],
                ["docs/reviews/<runId>/**"],
                run_id=run_id,
            ),
            ["docs/reviews/another-run/x.md"],
        )

        # A product commit after acceptance invalidates the accepted SHA and
        # blocks the next guarded stage until a new human acceptance.
        harness.commit("src/wordfreq.py", text="# changed product\n", message="product change")
        state = harness.state()
        self.assertFalse(approval_valid(state, "acceptance", cfg))
        with self.assertRaises(SdlcError) as ctx:
            harness.apply({"op": "set_stage", "stage": "merge", "status": "running"})
        self.assertEqual(ctx.exception.code, "E_APPROVAL_REQUIRED")

    def test_openspec_archive_and_runid_report_paths_do_not_invalidate_finalize(self):
        set_dot_ignore(self.env, PILOT_DOT_IGNORE)
        harness, accepted = reach_acceptance(self.env)
        run_id = harness.state()["runId"]
        # Project finalize/OpenSpec archive belongs to the project, not .sdlc.
        harness.commit(
            "openspec/changes/archive/phase7/proposal.md", message="openspec archive"
        )
        harness.commit(f"docs/archive/{run_id}/finalize.md", message="project archive")
        harness.commit(f"docs/reviews/{run_id}/attempt-2.md", message="review report")
        finalize_sha = harness.commit(
            "docs/archive/finalize-manifest.md", message="finalize manifest"
        )
        harness.apply(
            {"op": "set_finalize", "finalizeSha": finalize_sha, "prePushDiffEmpty": True},
            f"finalize:{finalize_sha}",
        )
        state = harness.state()
        self.assertEqual(state["finalizeSha"], finalize_sha)
        self.assertTrue(approval_valid(state, "acceptance", validate_config(load_config(str(self.env.state_dir)))))

        # A later product commit cannot be finalized under the old acceptance.
        product_sha = harness.commit(
            "src/wordfreq.py", text="# product after finalize\n", message="product"
        )
        with self.assertRaises(SdlcError) as ctx:
            harness.apply(
                {"op": "set_finalize", "finalizeSha": product_sha, "prePushDiffEmpty": True},
                f"finalize:product:{product_sha}",
            )
        self.assertEqual(ctx.exception.code, "E_FINALIZE_PRODUCT_DIFF")

    def test_pr_record_is_single_and_idempotent(self):
        harness = RunHarness(self.env)
        op = {
            "op": "set_pr",
            "number": 1,
            "repository": "example/repo",
            "url": "https://example/pull/1",
            "head": "sdlc/phase7-scenario",
            "base": "main",
        }
        first = harness.apply(op, "pr:1:example/repo")
        second = harness.apply(op, "pr:1:example/repo")
        self.assertTrue(second["deduplicated"])
        self.assertEqual(first["state"]["prRef"]["number"], 1)
        # A retry with a different idempotency key must not create a second PR
        # reference; there is exactly one mutable prRef slot.
        harness.apply(op, "pr:1:example/repo:retry")
        state = read_state(str(self.env.state_dir))
        self.assertEqual(state["prRef"]["number"], 1)
        self.assertEqual(state["prRef"]["url"], "https://example/pull/1")

    def test_resume_after_stopped_waiting_human_keeps_pending_without_duplicates(self):
        harness = RunHarness(self.env)
        start_visibility(harness)
        harness.ask("question", "gate-stop", text="Stop here?")
        self.assertEqual(harness.state()["status"], "waiting-human")
        comments_before = len(self.fake.comments[1])

        # Simulated restart/resume sequence from SKILL §1.2.
        self.assertTrue(validate_state_file(str(self.env.state_dir), repair=True)["ok"])
        summary = harness.summary()
        self.assertEqual(summary["pendingAction"]["questionId"], "gate-stop")
        self.assertEqual(summary["status"], "waiting-human")
        publisher.sync(str(self.env.state_dir))
        self.assertEqual(harness.state()["pendingAction"]["questionId"], "gate-stop")
        self.assertEqual(len(self.fake.comments[1]), comments_before)

        harness.answer("gate-stop")
        self.assertEqual(harness.state()["status"], "running")
        self.assertEqual(self.fake.issue_creates, 1)
        self.assertEqual(len(self.fake.comments[1]), comments_before + 1)

        # Active states forbid a new run in the same stateDir.
        with self.assertRaises(SdlcError) as ctx:
            self.env.init(run_id="another-run")
        self.assertEqual(ctx.exception.code, "E_STATE_EXISTS")
        self.assertEqual(harness.state()["runId"], "phase7-scenario")

    def test_state_write_crash_is_repaired_without_duplicate_events(self):
        harness = RunHarness(self.env)
        harness.planning()
        lines_before = len(events_mod.raw_lines(str(self.env.state_dir)))
        op = {
            "op": "record_session",
            "role": "implementation",
            "sessionId": "ses-crash",
            "attempt": 1,
            "modelId": "model",
            "providerId": "provider",
            "agent": "general",
            "outcome": "succeeded",
        }
        with self.assertRaises(SimulatedCrash):
            apply_op(
                str(self.env.state_dir),
                op,
                harness.revision(),
                "implementation:crash",
                failpoint="after_state",
            )
        self.assertIsNotNone(read_state(str(self.env.state_dir))["journal"])
        repaired = repair_safe(str(self.env.state_dir))
        self.assertTrue(repaired["repaired"])
        self.assertTrue(repaired["event_appended"])
        retried = apply_op(
            str(self.env.state_dir),
            op,
            harness.revision(),
            "implementation:crash",
        )
        self.assertTrue(retried["deduplicated"])
        self.assertEqual(
            len(events_mod.raw_lines(str(self.env.state_dir))), lines_before + 1
        )
        self.assertTrue(validate_state_file(str(self.env.state_dir))["ok"])

        # A corrupt/truncated event line is fail-closed: no state or history
        # is silently rewritten.
        events_file = events_mod.events_path(str(self.env.state_dir))
        with open(events_file, "a", encoding="utf-8") as fh:
            fh.write('{"broken":\n')
        state_before = read_json(state_path(str(self.env.state_dir)))
        with self.assertRaises(SdlcError) as ctx:
            validate_state_file(str(self.env.state_dir))
        self.assertEqual(ctx.exception.code, "E_EVENTS_CORRUPT")
        self.assertEqual(read_json(state_path(str(self.env.state_dir))), state_before)

    def test_publication_failure_preserves_question_and_retry_has_no_duplicates(self):
        harness = RunHarness(self.env)
        start_visibility(harness)
        comments_before = len(self.fake.comments[1])
        self.fake.fail_comments = True
        with self.assertRaises(SdlcError) as ctx:
            harness.ask("question", "gate-publish-fail", text="Continue?")
        self.assertEqual(ctx.exception.code, "E_PUBLISH_FAILED")
        self.assertFalse(ctx.exception.details["ask_allowed"])
        state = harness.state()
        self.assertEqual(state["pendingAction"]["questionId"], "gate-publish-fail")
        self.assertEqual(state["status"], "waiting-human")
        self.assertEqual(state["publication"]["state"], "failed")
        self.assertTrue(state["publication"]["retry"])
        self.assertEqual(self.fake.issue_creates, 1)
        self.assertEqual(len(self.fake.comments[1]), comments_before)

        # Stale/failed publication blocks the stage change, not the question.
        with self.assertRaises(SdlcError) as ctx:
            harness.apply({"op": "set_stage", "stage": "plan", "status": "running"})
        self.assertEqual(ctx.exception.code, "E_PUBLICATION_STALE")

        self.fake.fail_comments = False
        publisher.sync(str(self.env.state_dir))
        self.assertEqual(harness.state()["publication"]["state"], "current")
        self.assertEqual(harness.state()["pendingAction"]["questionId"], "gate-publish-fail")
        retried = harness.ask("question", "gate-publish-fail", text="Continue?")
        self.assertTrue(retried["ask_allowed"])
        self.assertEqual(len(self.fake.comments[1]), comments_before + 1)
        harness.answer("gate-publish-fail")
        self.assertEqual(harness.state()["status"], "running")
        self.assertEqual(self.fake.issue_creates, 1)
        self.assertEqual(len(self.fake.comments[1]), comments_before + 2)

    def test_transient_failure_on_current_projection_recovers(self):
        harness = RunHarness(self.env)
        start_visibility(harness)
        state = harness.state()
        self.assertEqual(state["publication"]["state"], "current")
        comments_before = len(self.fake.comments[1])
        self.fake.fail = True
        with self.assertRaises(SdlcError) as ctx:
            publisher.sync(str(self.env.state_dir))
        self.assertEqual(ctx.exception.code, "E_GH")
        state = harness.state()
        self.assertEqual(state["publication"]["state"], "failed")
        self.assertTrue(state["publication"]["retry"])
        self.fake.fail = False
        publisher.sync(str(self.env.state_dir))
        state = harness.state()
        self.assertEqual(state["publication"]["state"], "current")
        self.assertIsNone(state["publication"]["retry"])
        self.assertEqual(self.fake.issue_creates, 1)
        self.assertEqual(len(self.fake.comments[1]), comments_before)

    def test_second_run_is_isolated_and_previous_bundle_still_verifies(self):
        _, first_bundle = complete_happy_path(self.env)
        events_after_first = len(events_mod.raw_lines(str(self.env.state_dir)))
        first_bundle_obj = read_json(first_bundle["path"])

        second = self.env.init(run_id="phase7-second", archive_current=True)
        state = read_state(str(self.env.state_dir))
        self.assertEqual(state["runId"], "phase7-second")
        self.assertEqual(second["state"]["runId"], "phase7-second")
        self.assertTrue((self.env.state_dir / "archive" / "state.phase7-scenario.json").exists())
        self.assertEqual(
            len(events_mod.raw_lines(str(self.env.state_dir))), events_after_first + 1
        )
        self.assertTrue(validate_state_file(str(self.env.state_dir))["ok"])

        # Metrics for the new run do not count the previous run's events.
        collected = metrics.collect(str(self.env.state_dir), write=True)
        self.assertEqual(collected["metrics"]["source"]["runId"], "phase7-second")
        self.assertEqual(collected["metrics"]["automatedOps"], 0)
        self.assertEqual(collected["metrics"]["manualOps"], 0)

        # The old bundle remains independently verifiable from its snapshot.
        old = audit.verify_bundle(str(self.env.state_dir), first_bundle["path"])
        self.assertTrue(old["ok"], old["problems"])
        self.assertTrue(old["historical"])
        self.assertFalse(old["stale"])
        self.assertEqual(old["throughSeq"], first_bundle_obj["throughSeq"])
        new_bundle = audit.bundle(str(self.env.state_dir))
        self.assertTrue(audit.verify_bundle(str(self.env.state_dir), new_bundle["path"])["ok"])
        self.assertNotEqual(new_bundle["path"], first_bundle["path"])

        # Active second run still forbids a third one.
        with self.assertRaises(SdlcError) as ctx:
            self.env.init(run_id="phase7-third")
        self.assertEqual(ctx.exception.code, "E_STATE_EXISTS")


if __name__ == "__main__":
    unittest.main()
