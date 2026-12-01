"""Shared tool-only harness for Phase 7 scenario/E2E tests.

The harness drives the deterministic CLI/library surface exactly as the SKILL
prescribes.  GitHub is always a fake in-process ``gh``: Phase 7 tests must not
perform real GitHub WRITE calls.
"""
import json
import subprocess

from sdlclib import gates, metrics, publisher
from sdlclib.errors import SdlcError
from sdlclib.evidence import validate as validate_evidence
from sdlclib.findings import import_findings
from sdlclib.git_utils import head_sha
from sdlclib.limits import authorize
from sdlclib.state import apply_op, read_state

RUN_CHECKS = "bash run-checks.sh"
BOUNDARY_CHECK = f"boundary:check-command:{RUN_CHECKS}"
BOUNDARY_DATASET = "boundary:dataset:phase7"


class FakeGh:
    """Minimal fake of the ``gh`` subset used by publisher/gates/evidence.

    It keeps one issue per runId (searched in the title, like the publisher)
    and one comment list per issue, so duplicate detection is meaningful.
    """

    def __init__(self):
        self.issues = []
        self.comments = {}
        self.issue_creates = 0
        self.fail = False
        self.fail_comments = False
        self.pr = {"state": "MERGED", "mergeCommit": {"oid": "c" * 40}}

    def _issue(self, number):
        for issue in self.issues:
            if issue["number"] == number:
                return issue
        raise SdlcError("E_GH_TEST", f"unknown issue {number}", exit_code=4)

    def __call__(self, args):
        if self.fail:
            raise SdlcError("E_GH", "simulated gh failure", exit_code=4)
        cmd = args[:2]
        if cmd == ["issue", "list"]:
            term = args[args.index("--search") + 1]
            run_id = term.split(" in:title")[0]
            return json.dumps(
                [
                    {
                        "number": issue["number"],
                        "title": issue["title"],
                        "url": issue["url"],
                    }
                    for issue in self.issues
                    if run_id in issue["title"]
                ]
            )
        if cmd == ["issue", "create"]:
            title = args[args.index("--title") + 1]
            body = args[args.index("--body") + 1]
            number = len(self.issues) + 1
            issue = {
                "number": number,
                "url": f"https://example/issue/{number}",
                "title": title,
                "body": body,
            }
            self.issues.append(issue)
            self.comments[number] = []
            self.issue_creates += 1
            return issue["url"]
        if cmd == ["issue", "view"]:
            number = int(args[2])
            issue = self._issue(number)
            return json.dumps(
                {**issue, "comments": [dict(item) for item in self.comments[number]]}
            )
        if cmd == ["issue", "comment"]:
            if self.fail_comments:
                raise SdlcError("E_GH", "simulated comment failure", exit_code=4)
            number = int(args[2])
            body = args[args.index("--body") + 1]
            self.comments[number].append(
                {
                    "body": body,
                    "url": f"https://example/comment/{number}/{len(self.comments[number]) + 1}",
                }
            )
            return ""
        if cmd == ["issue", "edit"]:
            number = int(args[2])
            body = args[args.index("--body") + 1]
            self._issue(number)["body"] = body
            return ""
        if cmd == ["pr", "view"]:
            return json.dumps(self.pr)
        raise SdlcError("E_GH_TEST", f"unexpected gh args: {args}", exit_code=4)


def question(text="Proceed?", context=None, options=None, refs=None):
    return {
        "text": text,
        "options": options
        or [
            {"id": "yes", "label": "Yes", "consequences": "continue"},
            {"id": "no", "label": "No", "consequences": "stop"},
        ],
        "refs": refs or [],
        **({"context": context} if context else {}),
    }


class RunHarness:
    """Small, explicit driver for one tool-only run."""

    def __init__(self, env):
        self.env = env

    @property
    def state_dir(self):
        return str(self.env.state_dir)

    @property
    def worktree(self):
        return str(self.env.worktree)

    def state(self):
        return read_state(self.state_dir)

    def summary(self):
        return read_state(self.state_dir, summary=True)

    def revision(self):
        return self.state()["revision"]

    def apply(self, op, key=None):
        return apply_op(
            self.state_dir,
            op,
            self.revision(),
            key or f"op:{op['op']}:{self.revision()}",
        )

    def sync(self):
        return publisher.sync(self.state_dir)

    def transition(self, stage, status="running", last_completed=None):
        # Publication is caught up before the guarded stage change, then the
        # new stage checkpoint is published.
        self.sync()
        op = {"op": "set_stage", "stage": stage, "status": status}
        if last_completed is not None:
            op["lastCompletedStage"] = last_completed
        self.apply(op, f"stage:{stage}:{self.revision()}")
        return self.sync()

    def ask(self, kind, question_id, publish="always", **kwargs):
        return gates.ask(
            self.state_dir,
            kind,
            question(**kwargs),
            publish=publish,
            question_id=question_id,
        )

    def answer(self, question_id, decision="approved", option="yes", evidence=None, scope=None):
        return gates.answer(
            self.state_dir,
            question_id,
            decision,
            option,
            evidence or {"note": "human decision"},
            write_approval=scope,
        )

    def authorize(self, kind):
        return authorize(self.state_dir, kind)["authorization"]

    def planning(self, session_id="ses-plan-1", attempt=1):
        return self.apply(
            {
                "op": "record_session",
                "role": "planning",
                "sessionId": session_id,
                "attempt": attempt,
                "modelId": "cloudru/GigaChat/GigaChat-4-708B-A41",
                "providerId": "cloudru",
                "agent": "general",
                "startedAt": "2026-12-01T00:00:00Z",
                "completedAt": "2026-12-01T00:01:00Z",
                "outcome": "succeeded",
                "artifactRef": "docs/spec.md",
            },
            f"planning:{session_id}:{attempt}",
        )

    def implementation(self, session_id="ses-impl-1", attempt=1):
        return self.apply(
            {
                "op": "record_session",
                "role": "implementation",
                "sessionId": session_id,
                "attempt": attempt,
                "modelId": "cloudru/GigaChat/GigaChat-4-708B-A41",
                "providerId": "cloudru",
                "agent": "general",
                "startedAt": "2026-12-01T00:02:00Z",
                "completedAt": "2026-12-01T00:03:00Z",
                "outcome": "succeeded",
            },
            f"implementation:{session_id}:{attempt}",
        )

    def review(self, kind, attempt, verdict="accept", findings=None, extra_text=""):
        findings = list(findings or [])
        head = head_sha(self.worktree)
        run_id = self.state()["runId"]
        ref = f"docs/reviews/{run_id}/{kind}-attempt-{attempt}.md"
        block = {
            "schemaVersion": 1,
            "reviewKind": kind,
            "attempt": attempt,
            "verdict": verdict,
            "shaAtReview": head,
            "findings": findings,
            "closes": [],
        }
        text = (
            "<!-- sdlc:findings\n"
            + json.dumps(block, ensure_ascii=False, indent=2)
            + "\n-->\n# Independent review\n"
            + extra_text
        )
        path = self.env.worktree / ref
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        auth = self.authorize(kind)
        severity = {}
        for finding in findings:
            severity[finding["severity"]] = severity.get(finding["severity"], 0) + 1
        self.apply(
            {
                "op": "record_session",
                "role": "review",
                "reviewKind": kind,
                "attempt": attempt,
                "sessionId": f"ses-review-{kind}-{attempt}",
                "shaAtReview": head,
                "reportRef": ref,
                "verdict": verdict,
                "findingsSeverity": severity,
                "productPathsCleanAfterReview": True,
                "authorizationId": auth["id"],
            },
            f"review:{kind}:{attempt}:{self.revision()}",
        )
        imported = import_findings(self.state_dir, ref, kind, attempt, write=True)
        return ref, imported

    def check(self, coverage=0, exit_code=0):
        head = head_sha(self.worktree)
        return self.apply(
            {
                "op": "record_check",
                "command": RUN_CHECKS,
                "exitCode": exit_code,
                "verifiedSha": head,
                "coverageOf": coverage,
            },
            f"check:{coverage}:{head}:{self.revision()}",
        )

    def commit(self, relpath="src/wordfreq.py", text="# product\n", message="product change"):
        target = self.env.worktree / relpath
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        subprocess.run(["git", "-C", self.worktree, "add", relpath], check=True)
        subprocess.run(
            ["git", "-C", self.worktree, "commit", "-qm", message], check=True
        )
        return subprocess.check_output(
            ["git", "-C", self.worktree, "rev-parse", "HEAD"], text=True
        ).strip()


def write_spec(env, text="# Specification\n\nWord frequency slice.\n"):
    path = env.worktree / "docs" / "spec.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return "docs/spec.md"


def start_visibility(harness, question_id="gate-visibility"):
    harness.ask("visibility", question_id, publish="never", text="Publish to a private Issue?")
    return harness.answer(
        question_id,
        evidence={"channel": "private issue", "repository": "example/repo"},
        scope="visibility",
    )


def complete_happy_path(env, merge_sha="c" * 40):
    """Drive Init -> Done through the deterministic tools only.

    Returns ``(harness, bundle_result)``.  GitHub is whatever fake is patched
    into ``publisher._gh`` by the test.
    """
    harness = RunHarness(env)
    write_spec(env)
    start_visibility(harness)

    harness.transition("plan")
    harness.planning()
    harness.ask("question", "gate-grill", text="Is the plan acceptable?")
    harness.answer("gate-grill")

    harness.transition("review-spec")
    harness.review("spec", 1, verdict="accept")
    harness.sync()

    harness.transition("spec-approval")
    harness.ask("approval", "gate-spec", text="Approve spec and boundaries?")
    harness.answer(
        "gate-spec",
        evidence={
            "specRef": "docs/spec.md",
            "testBoundaries": [BOUNDARY_CHECK, BOUNDARY_DATASET],
        },
        scope="spec+boundaries",
    )

    harness.transition("implement")
    harness.implementation()
    product_sha = harness.commit()

    harness.transition("checks")
    harness.check()

    harness.transition("acceptance")
    harness.ask("acceptance", "gate-accept", text="Accept this result?")
    harness.answer("gate-accept", evidence={"acceptedCommitSha": product_sha})

    harness.transition("review-code")
    harness.review("code", 1, verdict="accept")
    harness.sync()

    harness.transition("resolve")
    harness.transition("finalize")
    finalize_report = validate_evidence(
        harness.state_dir, for_stage="finalize", write=True
    )
    if not finalize_report["ok"]:
        raise AssertionError(f"finalize evidence failed: {finalize_report['blocking']}")
    harness.apply(
        {
            "op": "set_finalize",
            "finalizeSha": product_sha,
            "prePushDiffEmpty": True,
        },
        f"finalize:{product_sha}",
    )
    harness.apply(
        {
            "op": "set_pr",
            "number": 1,
            "repository": "example/repo",
            "url": "https://example/pull/1",
            "head": "sdlc/phase7-e2e",
            "base": "main",
        },
        "pr:1:example/repo",
    )
    harness.sync()

    harness.transition("merge")
    harness.ask("merge", "gate-merge", text="Merge the pull request?")
    harness.answer("gate-merge", evidence={"mergeSha": merge_sha})

    harness.transition("verify")
    harness.ask("verification", "gate-verify", text="Verify the merged result?")
    harness.answer("gate-verify", evidence={"decision": "approved"})
    done_report = validate_evidence(harness.state_dir, for_stage="done", write=True)
    if not done_report["ok"]:
        raise AssertionError(f"done evidence failed: {done_report['blocking']}")

    harness.sync()
    harness.transition("done", status="completed", last_completed="verify")
    metrics.collect(harness.state_dir, write=True)
    harness.sync()

    from sdlclib import audit

    bundle = audit.bundle(harness.state_dir)
    return harness, bundle
