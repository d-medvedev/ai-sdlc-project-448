import os
import re

from .errors import SdlcError
from .jsonio import canonical_json, read_json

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
HUMAN_KINDS = {
    "question",
    "approval",
    "acceptance",
    "findings-decision",
    "limit-exhausted",
    "merge",
    "visibility",
    "verification",
    "blocked-exit",
    "restore-issue",
}
PUBLICATION_STATES = {"disabled", "current", "stale", "failed"}
EVENT_TYPES = {"operation", "checkpoint", "human", "service"}
OP_NAMES = {"set_stage", "record_session", "record_check", "set_finalize", "set_pr"}
GUARDED_STAGES = {"finalize", "merge", "verify", "done"}

DEFAULT_REQUIRED_APPROVALS = {
    "implement": ["spec+boundaries"],
    "review-code": ["acceptance"],
    "finalize": ["spec+boundaries", "acceptance"],
    "merge": ["spec+boundaries", "acceptance"],
    "verify": ["spec+boundaries", "acceptance", "merge"],
    "done": ["spec+boundaries", "acceptance", "merge"],
}
DEFAULT_REQUIRED_CHECKS = ["acceptance", "finalize"]

SENSITIVE_PATTERNS = [
    re.compile(r"/Users/"),
    re.compile(r"/home/"),
    re.compile(r"[A-Za-z]:\\\\"),
    re.compile(r"~/"),
    re.compile(r"token\s*=", re.IGNORECASE),
    re.compile(r"secret\s*=", re.IGNORECASE),
    re.compile(r"api[_-]?key", re.IGNORECASE),
    re.compile(r"BEGIN [A-Z ]*PRIVATE KEY"),
]


def _err(code, message, details=None):
    raise SdlcError(code, message, exit_code=2, details=details or {})


def _is_hex40(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[0-9a-fA-F]{40}", value))


def _is_hex64(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[0-9a-fA-F]{64}", value))


def _is_abs(path):
    return isinstance(path, str) and (os.path.isabs(path) or path.startswith("~"))


def _is_safe_relative(path):
    if not isinstance(path, str) or not path or _is_abs(path):
        return False
    parts = path.replace("\\", "/").split("/")
    return ".." not in parts and not path.startswith("/")


def scan_sensitive(text):
    if not isinstance(text, str):
        return []
    return [p.pattern for p in SENSITIVE_PATTERNS if p.search(text)]


def ensure_no_sensitive(text, context="text"):
    hits = scan_sensitive(text)
    if hits:
        raise SdlcError(
            "E_SENSITIVE_CONTENT",
            f"sensitive/absolute content in {context}",
            exit_code=2,
            details={"patterns": hits},
        )


def load_config(state_dir):
    path = os.path.join(os.path.abspath(state_dir), "config.json")
    if not os.path.exists(path):
        raise SdlcError("E_CONFIG_MISSING", f"config not found: {path}", exit_code=5)
    cfg = read_json(path)
    if not isinstance(cfg, dict):
        _err("E_CONFIG_INVALID", "config must be an object")
    cfg.setdefault("schemaVersion", 1)
    cfg.setdefault("stage", {})
    cfg.setdefault("status", {})
    cfg.setdefault("checks", [])
    cfg.setdefault("evidence", {})
    cfg.setdefault("publication", {})
    cfg.setdefault("metrics", {})
    cfg.setdefault("findings", {})
    cfg.setdefault("telemetry", {})
    cfg["stages"] = cfg["stage"].get("enum") or STAGES
    cfg["statuses"] = cfg["status"].get("enum") or STATUSES
    cfg["evidence"].setdefault("requiredApprovals", DEFAULT_REQUIRED_APPROVALS)
    cfg["evidence"].setdefault("requiredChecks", DEFAULT_REQUIRED_CHECKS)
    cfg["publication"].setdefault("enforce", False)
    cfg["metrics"].setdefault(
        "manualKinds", ["decision", "manual-action", "verification", "merge"]
    )
    cfg["metrics"].setdefault("excludedHumanKinds", ["launch"])
    cfg["findings"].setdefault("requireMachineReadable", False)
    cfg["findings"].setdefault("blockFinalizeOnOpen", True)
    cfg["telemetry"].setdefault("enabled", False)
    cfg["telemetry"].setdefault("sink", "null")
    cfg["telemetry"].setdefault(
        "allow",
        [
            "runId",
            "stage",
            "role",
            "sessionId",
            "model",
            "provider",
            "tokens",
            "cost",
            "latencyMs",
            "eventId",
        ],
    )
    cfg["telemetry"].setdefault("spoolPath", ".sdlc/telemetry/spool.jsonl")
    if cfg["publication"].get("enforce") and cfg["schemaVersion"] < 2:
        # Historical MVP config is read-only/soft; new runs should use v2.
        cfg["publication"]["enforce"] = False
    return cfg


def validate_config(cfg):
    if not isinstance(cfg["stages"], list) or not cfg["stages"]:
        _err("E_CONFIG_INVALID", "stage enum is empty")
    if not isinstance(cfg["statuses"], list) or not cfg["statuses"]:
        _err("E_CONFIG_INVALID", "status enum is empty")
    checks = cfg.get("checks")
    if not isinstance(checks, list) or not checks:
        _err("E_CONFIG_INVALID", "checks manifest is empty")
    for entry in checks:
        if not isinstance(entry, dict) or not entry.get("command"):
            _err("E_CONFIG_INVALID", "checks entry requires command")
        if not entry.get("mandatorySource"):
            _err("E_CONFIG_INVALID", "checks entry requires mandatorySource")
    if not isinstance(cfg["evidence"]["requiredApprovals"], dict):
        _err("E_CONFIG_INVALID", "evidence.requiredApprovals must be an object")
    telemetry = cfg.get("telemetry") or {}
    if not isinstance(telemetry.get("enabled"), bool):
        _err("E_CONFIG_INVALID", "telemetry.enabled must be boolean")
    if telemetry.get("sink") not in {"null", "spool"}:
        _err("E_CONFIG_INVALID", "telemetry.sink must be null or spool")
    allow = telemetry.get("allow")
    if not isinstance(allow, list) or any(not isinstance(item, str) for item in allow):
        _err("E_CONFIG_INVALID", "telemetry.allow must be an array of strings")
    if not isinstance(telemetry.get("spoolPath"), str) or not telemetry.get("spoolPath"):
        _err("E_CONFIG_INVALID", "telemetry.spoolPath must be a non-empty string")
    return cfg


def validate_snapshot(snapshot):
    required = ["source", "id", "title", "description", "acceptanceCriteria"]
    for key in required:
        if key not in snapshot:
            _err("E_SNAPSHOT_INVALID", f"snapshot missing {key}")
    source = snapshot["source"]
    if not isinstance(source, dict) or source.get("type") != "markdown":
        _err("E_SNAPSHOT_INVALID", "source.type must be markdown")
    ref = source.get("ref")
    if not _is_safe_relative(ref):
        _err("E_SNAPSHOT_INVALID", "source.ref must be a safe relative path")
    if not isinstance(snapshot["acceptanceCriteria"], list) or not snapshot["acceptanceCriteria"]:
        _err("E_SNAPSHOT_INVALID", "acceptanceCriteria must be a non-empty array")
    for key in ("id", "title", "description"):
        if not isinstance(snapshot[key], str) or not snapshot[key].strip():
            _err("E_SNAPSHOT_INVALID", f"{key} must be non-empty")
    return snapshot


def validate_git_context(git):
    required = ["baseBranch", "baseSha", "branch", "worktree"]
    for key in required:
        if key not in git:
            _err("E_GIT_INVALID", f"git context missing {key}")
    if git["baseBranch"] != "main":
        _err("E_GIT_INVALID", "baseBranch must be main")
    if not _is_hex40(git["baseSha"]):
        _err("E_GIT_INVALID", "baseSha must be a 40-char git SHA")
    if not isinstance(git["branch"], str) or not git["branch"]:
        _err("E_GIT_INVALID", "branch must be non-empty")
    if not _is_abs(git["worktree"]):
        _err("E_GIT_INVALID", "worktree must be an absolute path")
    return git


def validate_checks_manifest(manifest):
    if not isinstance(manifest, list) or not manifest:
        _err("E_CHECKS_MANIFEST", "checksManifest must be non-empty")
    for entry in manifest:
        if not isinstance(entry, dict) or not entry.get("command"):
            _err("E_CHECKS_MANIFEST", "manifest entry requires command")
        if not entry.get("mandatorySource"):
            _err("E_CHECKS_MANIFEST", "manifest entry requires mandatorySource")
    return manifest


def validate_launch_evidence(evidence):
    if not isinstance(evidence, dict):
        _err("E_LAUNCH_EVIDENCE", "launch evidence must be an object")
    if not evidence.get("evidenceRef"):
        _err("E_LAUNCH_EVIDENCE", "launch evidence requires evidenceRef")
    return evidence


def validate_approvals(approvals):
    if not isinstance(approvals, list):
        _err("E_APPROVALS", "approvals must be an array")
    by_question = {}
    for approval in approvals:
        if not isinstance(approval, dict) or not approval.get("scope"):
            _err("E_APPROVALS", "approval requires scope")
        qid = approval.get("questionId")
        if not qid:
            continue
        signature = (
            approval.get("decision"),
            approval.get("evidenceHash"),
            approval.get("option"),
        )
        previous = by_question.get(qid)
        if previous is not None and previous != signature:
            raise SdlcError(
                "E_QUESTION_CONFLICT",
                f"conflicting answers for closed question {qid}",
                exit_code=2,
                details={"questionId": qid},
            )
        by_question[qid] = signature


def pending_findings_error(state):
    """Reject finalize/verify/done if a review registered findings but they were
    not imported, or if findings remain open. This is the Phase-1 backstop used
    by state apply and state validate."""
    if state.get("stage") not in GUARDED_STAGES:
        return None
    for review in (state.get("sessions") or {}).get("reviews") or []:
        if review.get("verdict") == "changes-required" and not review.get("findingsImported"):
            return SdlcError(
                "E_FINDINGS_NOT_IMPORTED",
                "review has registered findings that were not imported",
                exit_code=2,
                details={"review": review.get("reviewKind"), "attempt": review.get("attempt")},
            )
    for finding in state.get("findings") or []:
        if finding.get("status") == "open":
            return SdlcError(
                "E_OPEN_FINDINGS",
                "open findings block guarded stages",
                exit_code=2,
                details={"findingId": finding.get("id")},
            )
    return None


def validate_state(state, cfg):
    if not isinstance(state, dict):
        _err("E_STATE_INVALID", "state must be an object")
    if state.get("schemaVersion") != 2:
        return "legacy"
    allowed = {
        "schemaVersion",
        "revision",
        "runId",
        "stateDir",
        "taskSnapshot",
        "stage",
        "status",
        "lastCompletedStage",
        "baseBranch",
        "baseSha",
        "branch",
        "worktree",
        "visibilityAgreedAt",
        "sessions",
        "specReReviews",
        "codeReReviews",
        "approvals",
        "checksManifest",
        "checks",
        "findings",
        "reviewAuthorization",
        "pendingAction",
        "publication",
        "metrics",
        "artifacts",
        "evidence",
        "acceptedCommitSha",
        "finalizeSha",
        "mergeSha",
        "prRef",
        "issueRef",
        "journal",
        "updatedAt",
    }
    unknown = set(state) - allowed
    if unknown:
        _err("E_STATE_UNKNOWN_FIELD", "unknown state fields", {"fields": sorted(unknown)})
    required = [
        "schemaVersion",
        "revision",
        "runId",
        "stateDir",
        "taskSnapshot",
        "stage",
        "status",
        "baseBranch",
        "baseSha",
        "branch",
        "worktree",
        "sessions",
        "specReReviews",
        "codeReReviews",
        "approvals",
        "checksManifest",
        "checks",
        "findings",
        "publication",
        "metrics",
        "artifacts",
    ]
    for key in required:
        if key not in state:
            _err("E_STATE_INVALID", f"state missing {key}")
    if not isinstance(state.get("revision"), int) or state["revision"] < 1:
        _err("E_STATE_INVALID", "revision must be a positive integer")
    if state.get("stage") not in cfg["stages"]:
        _err("E_STATE_INVALID", f"invalid stage: {state.get('stage')}")
    if state.get("status") not in cfg["statuses"]:
        _err("E_STATE_INVALID", f"invalid status: {state.get('status')}")
    if not _is_abs(state.get("stateDir")):
        _err("E_STATE_INVALID", "stateDir must be absolute")
    if not _is_abs(state.get("worktree")):
        _err("E_STATE_INVALID", "worktree must be absolute")
    if not _is_hex40(state.get("baseSha")):
        _err("E_STATE_INVALID", "baseSha must be a git SHA")
    snapshot = state.get("taskSnapshot")
    if not isinstance(snapshot, dict):
        _err("E_STATE_INVALID", "taskSnapshot must be an object")
    source_ref = (snapshot.get("source") or {}).get("ref")
    if not isinstance(source_ref, str) or _is_abs(source_ref):
        _err("E_STATE_INVALID", "taskSnapshot.source.ref must be relative")
    if snapshot.get("specRef") is not None and not _is_safe_relative(snapshot.get("specRef")):
        _err("E_STATE_INVALID", "taskSnapshot.specRef must be a safe relative path")
    if not _is_hex64(snapshot.get("snapshotHash")):
        _err("E_STATE_INVALID", "taskSnapshot.snapshotHash must be sha256")
    for key in ("specRef", "specTextHash", "specHash", "testBoundariesHash"):
        value = snapshot.get(key)
        if value is not None and key.endswith("Hash") and not _is_hex64(value):
            _err("E_STATE_INVALID", f"taskSnapshot.{key} must be sha256")
    if not isinstance(state.get("sessions"), dict):
        _err("E_STATE_INVALID", "sessions must be an object")
    for key in ("specReReviews", "codeReReviews"):
        if not isinstance(state.get(key), int) or state[key] < 0:
            _err("E_STATE_INVALID", f"{key} must be a non-negative integer")
    reviews = state["sessions"].get("reviews", [])
    if not isinstance(reviews, list):
        _err("E_STATE_INVALID", "sessions.reviews must be an array")
    for review in reviews:
        if not isinstance(review, dict) or not review.get("reviewKind"):
            _err("E_STATE_INVALID", "review requires reviewKind")
        if review.get("verdict") not in {"accept", "changes-required"}:
            _err("E_STATE_INVALID", "review verdict invalid")
        if not isinstance(review.get("attempt"), int) or review["attempt"] < 1:
            _err("E_STATE_INVALID", "review attempt invalid")
        if review.get("reportRef") is not None and not _is_safe_relative(review.get("reportRef")):
            _err("E_STATE_INVALID", "review reportRef must be a safe relative path")
    validate_approvals(state.get("approvals"))
    validate_checks_manifest(state.get("checksManifest"))
    checks = state.get("checks")
    if not isinstance(checks, list):
        _err("E_STATE_INVALID", "checks must be an array")
    for check in checks:
        if not isinstance(check, dict) or not check.get("command"):
            _err("E_STATE_INVALID", "check entry requires command")
        if not isinstance(check.get("exitCode"), int):
            _err("E_STATE_INVALID", "check entry requires integer exitCode")
        if not _is_hex40(check.get("verifiedSha")):
            _err("E_STATE_INVALID", "check verifiedSha must be a git SHA")
        if not isinstance(check.get("coverageOf"), int):
            _err("E_STATE_INVALID", "check coverageOf must be an integer")
    findings = state.get("findings")
    if not isinstance(findings, list):
        _err("E_STATE_INVALID", "findings must be an array")
    publication = state.get("publication")
    if not isinstance(publication, dict) or publication.get("state") not in PUBLICATION_STATES:
        _err("E_STATE_INVALID", "publication.state invalid")
    if not isinstance(publication.get("queue"), list):
        _err("E_STATE_INVALID", "publication.queue must be an array")
    pending = state.get("pendingAction")
    if pending is not None:
        if not isinstance(pending, dict) or pending.get("kind") not in HUMAN_KINDS:
            _err("E_STATE_INVALID", "pendingAction must be a human gate or null")
    if not isinstance(state.get("artifacts"), list):
        _err("E_STATE_INVALID", "artifacts must be an array")
    if state.get("journal") is not None and not isinstance(state.get("journal"), dict):
        _err("E_STATE_INVALID", "journal must be object or null")
    findings_error = pending_findings_error(state)
    if findings_error:
        raise findings_error
    return "v2"


def validate_event(event):
    required = [
        "schemaVersion",
        "eventId",
        "seq",
        "timestamp",
        "runId",
        "stage",
        "eventType",
        "event",
        "outcome",
        "evidence",
    ]
    for key in required:
        if key not in event:
            _err("E_EVENT_INVALID", f"event missing {key}")
    if event.get("eventType") not in EVENT_TYPES:
        _err("E_EVENT_INVALID", "invalid eventType")
    if not isinstance(event.get("seq"), int) or event["seq"] < 1:
        _err("E_EVENT_INVALID", "seq must be >= 1")
    if not isinstance(event.get("evidence"), dict):
        _err("E_EVENT_INVALID", "event evidence must be an object")
    if event.get("eventType") == "human" and not event.get("kind"):
        _err("E_EVENT_INVALID", "human event requires kind")
    ensure_no_sensitive(canonical_json(event).decode("utf-8"), "event")
    return event


OP_FIELDS = {
    "set_stage": {"op", "stage", "status", "lastCompletedStage"},
    "record_session": {
        "op",
        "role",
        "sessionId",
        "attempt",
        "modelId",
        "providerId",
        "agent",
        "startedAt",
        "completedAt",
        "outcome",
        "artifactRef",
        "reviewKind",
        "shaAtReview",
        "reportRef",
        "reportHash",
        "verdict",
        "findingsSeverity",
        "productPathsCleanAfterReview",
        "authorizationId",
        "pass",
        "resumed",
    },
    "record_check": {"op", "command", "exitCode", "verifiedSha", "coverageOf", "reason"},
    "set_finalize": {"op", "finalizeSha", "prePushDiffEmpty"},
    "set_pr": {"op", "number", "repository", "url", "head", "base"},
}


def validate_op(op):
    if not isinstance(op, dict) or op.get("op") not in OP_NAMES:
        _err("E_OP_INVALID", "unknown state op")
    unknown = set(op) - OP_FIELDS[op["op"]]
    if unknown:
        _err("E_OP_INVALID", "unknown op fields", {"fields": sorted(unknown)})
    name = op["op"]
    if name == "set_stage":
        if not op.get("stage") or not op.get("status"):
            _err("E_OP_INVALID", "set_stage requires stage and status")
    elif name == "record_session":
        if op.get("role") not in {"planning", "implementation", "review"}:
            _err("E_OP_INVALID", "record_session.role invalid")
        if not op.get("sessionId"):
            _err("E_OP_INVALID", "record_session requires sessionId")
        if not isinstance(op.get("attempt"), int) or op["attempt"] < 1:
            _err("E_OP_INVALID", "record_session.attempt invalid")
        if op["role"] == "review":
            for key in ("reviewKind", "shaAtReview", "reportRef", "verdict", "authorizationId"):
                if not op.get(key):
                    _err("E_OP_INVALID", f"review session requires {key}")
            if op["reviewKind"] not in {"spec", "code"}:
                _err("E_OP_INVALID", "reviewKind must be spec or code")
            if op["verdict"] not in {"accept", "changes-required"}:
                _err("E_OP_INVALID", "review verdict invalid")
            if not _is_hex40(op["shaAtReview"]):
                _err("E_OP_INVALID", "shaAtReview must be a git SHA")
            if not _is_safe_relative(op["reportRef"]):
                _err("E_OP_INVALID", "reportRef must be a safe relative path")
    elif name == "record_check":
        if not op.get("command"):
            _err("E_OP_INVALID", "record_check requires command")
        if not isinstance(op.get("exitCode"), int):
            _err("E_OP_INVALID", "exitCode must be integer")
        if not _is_hex40(op.get("verifiedSha")):
            _err("E_OP_INVALID", "verifiedSha must be a git SHA")
        if not isinstance(op.get("coverageOf"), int) or op["coverageOf"] < 0:
            _err("E_OP_INVALID", "coverageOf must be >= 0")
    elif name == "set_finalize":
        if not _is_hex40(op.get("finalizeSha")):
            _err("E_OP_INVALID", "finalizeSha must be a git SHA")
        if not isinstance(op.get("prePushDiffEmpty"), bool):
            _err("E_OP_INVALID", "prePushDiffEmpty must be boolean")
    elif name == "set_pr":
        if not isinstance(op.get("number"), int) or op["number"] < 1:
            _err("E_OP_INVALID", "PR number invalid")
        if not re.fullmatch(r"[^/\s]+/[^/\s]+", str(op.get("repository", ""))):
            _err("E_OP_INVALID", "PR repository must be owner/repo")
        if not str(op.get("url", "")).startswith(("https://", "http://")):
            _err("E_OP_INVALID", "PR url must be http(s)")
        for key in ("repository", "url", "head", "base"):
            if not op.get(key):
                _err("E_OP_INVALID", f"set_pr requires {key}")
    ensure_no_sensitive(canonical_json(op).decode("utf-8"), "op")
    return op

