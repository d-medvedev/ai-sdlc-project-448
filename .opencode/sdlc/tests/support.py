import os
import subprocess
import tempfile
from pathlib import Path

from sdlclib.jsonio import write_json_atomic
from sdlclib.limits import authorize
from sdlclib.state import init_state

ROOT = Path(__file__).resolve().parents[1]
STAGES = [
    "init",
    "plan",
    "review-spec",
    "spec-approval",
    "implement",
    "checks",
    "acceptance",
    "review-code",
    "resolve",
    "finalize",
    "merge",
    "verify",
    "done",
]
STATUSES = ["ready", "running", "waiting-human", "stopped", "blocked", "completed"]


def make_config(state_dir):
    cfg = {
        "schemaVersion": 2,
        "models": {},
        "prompts": {},
        "checks": [
            {"command": "bash run-checks.sh", "mandatorySource": "docs/prompts/implement.md"}
        ],
        "maxSpecReReviews": 2,
        "maxCodeReReviews": 2,
        "issues": {"repository": "example/repo"},
        "git": {},
        "pr": {},
        "acceptance": {"dotIgnorePaths": ["docs/archive/**", "docs/reviews/**"]},
        "approvals": {"bindings": {}},
        "stage": {"enum": STAGES},
        "status": {"enum": STATUSES},
        "evidence": {
            "requiredApprovals": {
                "implement": ["spec+boundaries"],
                "review-code": ["acceptance"],
                "finalize": ["spec+boundaries", "acceptance"],
                "merge": ["spec+boundaries", "acceptance"],
                "verify": ["spec+boundaries", "acceptance", "merge"],
                "done": ["spec+boundaries", "acceptance", "merge"],
            },
            "requiredChecks": ["acceptance", "finalize"],
        },
        "publication": {"enforce": True},
        "metrics": {
            "manualKinds": ["decision", "manual-action", "verification", "merge"],
            "excludedHumanKinds": ["launch"],
        },
        "findings": {"requireMachineReadable": True, "blockFinalizeOnOpen": True},
        "telemetry": {"enabled": False, "sink": "null"},
    }
    write_json_atomic(os.path.join(state_dir, "config.json"), cfg)
    return cfg


class Env:
    def __init__(self, tmp):
        self.tmp = Path(tmp)
        self.state_dir = self.tmp / ".sdlc"
        self.worktree = self.tmp / "worktree"
        self.worktree.mkdir(parents=True, exist_ok=True)
        self.state_dir.mkdir(parents=True, exist_ok=True)
        make_config(str(self.state_dir))
        self.base_sha = git_init(str(self.worktree))
        self.snapshot = {
            "source": {"type": "markdown", "ref": "docs/task.md"},
            "id": "phase1-test",
            "title": "Phase 1 test",
            "description": "Synthetic task",
            "acceptanceCriteria": ["1. test"],
        }
        self.git = {
            "baseBranch": "main",
            "baseSha": self.base_sha,
            "branch": "sdlc/phase1-test",
            "worktree": str(self.worktree),
        }
        self.manifest = [
            {"command": "bash run-checks.sh", "mandatorySource": "docs/prompts/implement.md"}
        ]
        self.launch = {"evidenceRef": "human launch: /sdlc docs/task.md"}

    def init(self, run_id="phase1-test-20261201T000000Z", **kwargs):
        return init_state(
            str(self.state_dir),
            self.snapshot,
            self.git,
            self.manifest,
            self.launch,
            run_id=run_id,
            **kwargs,
        )

    def write_report(self, name="attempt-1.md", text="verdict: changes-required\n"):
        path = self.worktree / "docs" / "reviews" / "run" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        return str(path.relative_to(self.worktree))

    def authorize_review(self, kind="code"):
        result = authorize(str(self.state_dir), kind)
        return result["authorization"]


def temp_env():
    tmp = tempfile.mkdtemp(prefix="sdlc-phase1-")
    return Env(tmp)


def git_init(path):
    subprocess.run(["git", "init", "-q"], cwd=path, check=True)
    subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=path, check=True)
    subprocess.run(["git", "config", "user.name", "Test"], cwd=path, check=True)
    Path(path, "f.txt").write_text("x", encoding="utf-8")
    subprocess.run(["git", "add", "f.txt"], cwd=path, check=True)
    subprocess.run(["git", "commit", "-qm", "init"], cwd=path, check=True)
    out = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=path, text=True).strip()
    return out


def git_commit(path, relpath="docs/archive/run/keep.txt", message="next"):
    target = Path(path, relpath)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(message + "\n", encoding="utf-8")
    subprocess.run(["git", "add", relpath], cwd=path, check=True)
    subprocess.run(["git", "commit", "-qm", message], cwd=path, check=True)
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=path, text=True).strip()
