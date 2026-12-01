import json
import os
import re

from . import events as events_mod
from . import publisher
from .errors import SdlcError
from .git_utils import commit_exists, head_sha
from .hashing import spec_hash, spec_text_hash, test_boundaries_hash
from .jsonio import canonical_json, now_iso, sha256_bytes
from .schema import ensure_no_sensitive, load_config, validate_config
from .state import commit_gate, read_state

# F2: a gate kind may only produce the approval scopes listed here.  The
# mapping is mechanics (which command may write which tool-owned field), the
# scope enum itself remains data in config.json.
GATE_SCOPES = {
    "visibility": {"default": "visibility", "allowed": {"visibility"}},
    "question": {"default": "question", "allowed": {"question", "blocked-exit"}},
    "approval": {"default": "spec+boundaries", "allowed": {"spec+boundaries"}},
    "acceptance": {"default": "acceptance", "allowed": {"acceptance"}},
    "findings-decision": {"default": None, "allowed": set()},
    "limit-exhausted": {"default": "limit-exhausted", "allowed": {"limit-exhausted"}},
    "merge": {"default": "merge", "allowed": {"merge"}},
    "verification": {"default": None, "allowed": set()},
    "blocked-exit": {"default": "blocked-exit", "allowed": {"blocked-exit"}},
}

BOUNDARY_RE = re.compile(
    r"^boundary:(check-command|include-path|exclude-path|dataset|env):(.+)$"
)


def _question(data):
    if not isinstance(data, dict) or not data.get("text"):
        raise SdlcError("E_QUESTION_INVALID", "question.text is required", exit_code=2)
    if not isinstance(data.get("options"), list) or not data["options"]:
        raise SdlcError("E_QUESTION_INVALID", "question.options is required", exit_code=2)
    for option in data["options"]:
        if not isinstance(option, dict) or not option.get("id"):
            raise SdlcError("E_QUESTION_INVALID", "question option requires id", exit_code=2)
    ensure_no_sensitive(canonical_json(data).decode("utf-8"), "question")
    return data


def _pending(state, question_id):
    pending = state.get("pendingAction")
    if pending and pending.get("questionId") == question_id:
        return pending
    return None


def _answered(state, state_dir, question_id):
    for approval in state.get("approvals") or []:
        if approval.get("questionId") == question_id:
            return approval
    # Verification/findings-decision gates write only a human event; use the
    # same idempotency key for the lost-response path (F5).
    key = f"gate:{question_id}:answer"
    event = events_mod.find_by_idempotency(
        events_mod.read_events(state_dir), key, run_id=state.get("runId")
    )
    if event:
        evidence = event.get("evidence") or {}
        return {
            "approvalId": question_id,
            "questionId": question_id,
            "scope": evidence.get("scope"),
            "decision": evidence.get("decision"),
            "option": evidence.get("option"),
            "evidenceHash": evidence.get("evidenceHash"),
            "eventId": event.get("eventId"),
        }
    return None


def _gate_event(
    kind,
    question_id,
    correlation,
    stage,
    question=None,
    event_type="checkpoint",
    outcome="pending",
    decision=None,
    option=None,
):
    evidence = {"questionId": question_id, "gateKind": kind}
    if question:
        evidence["questionText"] = question.get("text")
        if question.get("context"):
            evidence["context"] = question.get("context")
        evidence["options"] = [
            {
                "id": item.get("id"),
                "label": item.get("label"),
                "consequences": item.get("consequences"),
            }
            for item in question.get("options") or []
        ]
        if question.get("refs"):
            evidence["refs"] = list(question["refs"])
    if decision is not None:
        evidence["decision"] = decision
    if option is not None:
        evidence["option"] = option
        for item in (question or {}).get("options") or []:
            if item.get("id") == option:
                evidence["optionLabel"] = item.get("label")
                evidence["optionConsequences"] = item.get("consequences")
    human = event_type == "human"
    if human and kind == "verification":
        event_kind = "verification"
        event_name = (
            "manual-verification-confirmed"
            if decision == "approved"
            else "manual-verification-rejected"
        )
        outcome = "ok" if decision == "approved" else "rejected"
    elif human:
        event_kind = "decision"
        event_name = f"{kind}-answered"
    else:
        event_kind = "gate-question"
        event_name = f"{kind}-question"
    return {
        "schemaVersion": "1.1",
        "eventId": None,
        "seq": None,
        "timestamp": now_iso(),
        "runId": None,
        "stage": stage,
        "eventType": event_type,
        "kind": event_kind,
        "event": event_name,
        "outcome": outcome,
        "correlationId": correlation,
        "evidence": evidence,
        "idempotencyKey": f"gate:{question_id}:{'ask' if not human else 'answer'}",
        "automatedOpFlag": False,
        "manualOpFlag": human,
    }


def _scopes_for_kind(kind):
    mapping = GATE_SCOPES.get(kind)
    if mapping is None:
        raise SdlcError("E_GATE_KIND", f"unknown gate kind {kind}", exit_code=2)
    return mapping


def _publication_settled(state, kind):
    if kind == "visibility":
        return True
    publication = state.get("publication") or {}
    return (
        publication.get("state") == "current"
        and not publication.get("queue")
        and not publication.get("retry")
    )


def _ensure_question_published(state_dir, kind):
    if kind == "visibility":
        return
    try:
        publisher.sync(state_dir)
    except SdlcError as exc:
        raise SdlcError(
            "E_PUBLISH_FAILED",
            f"question persisted but publication failed: {exc.code}",
            exit_code=4,
            details={"ask_allowed": False},
            retryable=True,
        )
    state = read_state(state_dir)
    if not _publication_settled(state, kind):
        raise SdlcError(
            "E_PUBLISH_FAILED",
            "question publication is not current",
            exit_code=4,
            details={"ask_allowed": False, "publication": (state.get("publication") or {}).get("state")},
            retryable=True,
        )


def ask(state_dir, kind, question, publish="always", question_id=None):
    state = read_state(state_dir)
    if state.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    validate_config(load_config(state_dir))
    data = _question(question)
    if kind not in GATE_SCOPES:
        raise SdlcError("E_GATE_KIND", f"unknown gate kind {kind}", exit_code=2)
    if kind == "visibility":
        if publish != "never":
            raise SdlcError("E_VISIBILITY_PUBLISH", "visibility question must be TUI-only", exit_code=2)
    elif not state.get("visibilityAgreedAt"):
        raise SdlcError("E_VISIBILITY_REQUIRED", "visibility agreement required before publishing", exit_code=3)
    question_id = question_id or f"q:{state.get('runId')}:{sha256_bytes(canonical_json(data))[:12]}"
    pending = _pending(state, question_id)
    if pending:
        if canonical_json(pending.get("question") or {}) != canonical_json(data):
            raise SdlcError(
                "E_PENDING_CONFLICT",
                "questionId is already pending with a different question body",
                exit_code=2,
                details={"questionId": question_id},
            )
        # F1: a repeated ask is only allowed once the question publication has
        # actually completed.  A retry must never tell the LLM to ask while the
        # publication is still unfinished.
        if publish == "always" or kind != "visibility":
            _ensure_question_published(state_dir, kind)
        return {
            "ok": True,
            "ask_allowed": True,
            "questionId": question_id,
            "deduplicated": True,
        }
    if _answered(state, state_dir, question_id):
        raise SdlcError("E_QUESTION_ALREADY_ANSWERED", "question already answered", exit_code=2)
    if state.get("pendingAction"):
        raise SdlcError("E_PENDING_CONFLICT", "another question is pending", exit_code=3)
    correlation = question_id
    updates = {
        "pendingAction": {
            "kind": kind,
            "questionId": question_id,
            "correlationId": correlation,
            "startedAt": now_iso(),
            "question": data,
        },
        "status": "waiting-human",
    }
    event = _gate_event(kind, question_id, correlation, state.get("stage"), data)
    event["runId"] = state.get("runId")
    result = commit_gate(
        state_dir,
        updates,
        event,
        event["idempotencyKey"],
        expected_revision=state.get("revision"),
        expected_run_id=state.get("runId"),
        queue_publication=(publish == "always"),
    )
    if publish == "always":
        _ensure_question_published(state_dir, kind)
        published = read_state(state_dir)
        return {
            "ok": True,
            "ask_allowed": True,
            "questionId": question_id,
            "publishState": (published.get("publication") or {}).get("state"),
            "deduplicated": result.get("deduplicated", False),
        }
    return {
        "ok": True,
        "ask_allowed": True,
        "questionId": question_id,
        "publishState": "tui-only",
        "deduplicated": result.get("deduplicated", False),
    }


def _verify_merge(state, merge_sha):
    pr = state.get("prRef") or {}
    repo = pr.get("repository")
    number = pr.get("number")
    if not repo or not number or not merge_sha:
        raise SdlcError("E_MERGE_EVIDENCE", "prRef and mergeSha are required", exit_code=2)
    out = publisher._gh(
        ["pr", "view", str(number), "--repo", repo, "--json", "state,mergeCommit"]
    )
    try:
        data = json.loads(out)
    except json.JSONDecodeError:
        raise SdlcError("E_GH_JSON", "invalid gh pr view output", exit_code=4)
    oid = (data.get("mergeCommit") or {}).get("oid")
    if data.get("state") != "MERGED" or oid != merge_sha:
        raise SdlcError("E_MERGE_MISMATCH", "merge SHA does not match GitHub", exit_code=2)


def _safe_relative(path):
    return (
        isinstance(path, str)
        and path
        and not os.path.isabs(path)
        and not path.startswith("~")
        and ".." not in path.replace("\\", "/").split("/")
    )


def _validate_boundaries(state, boundaries):
    if not isinstance(boundaries, list) or not boundaries:
        raise SdlcError("E_SPEC_EVIDENCE", "testBoundaries must be non-empty", exit_code=2)
    commands = {entry.get("command") for entry in state.get("checksManifest") or []}
    check_commands = []
    for boundary in boundaries:
        if not isinstance(boundary, str):
            raise SdlcError("E_SPEC_EVIDENCE", "boundary must be a string", exit_code=2)
        match = BOUNDARY_RE.match(boundary)
        if not match:
            raise SdlcError(
                "E_SPEC_EVIDENCE", f"invalid boundary record: {boundary}", exit_code=2
            )
        if match.group(1) == "check-command":
            check_commands.append(match.group(2))
    if not check_commands:
        raise SdlcError(
            "E_SPEC_EVIDENCE",
            "testBoundaries must contain at least one check-command boundary",
            exit_code=2,
        )
    for command in check_commands:
        if command not in commands:
            raise SdlcError(
                "E_SPEC_EVIDENCE",
                "check-command boundary does not match checksManifest",
                exit_code=2,
                details={"command": command},
            )


def _spec_binding(state, evidence):
    spec_ref = evidence.get("specRef")
    if not _safe_relative(spec_ref):
        raise SdlcError("E_SPEC_EVIDENCE", "specRef must be a safe relative path", exit_code=2)
    boundaries = evidence.get("testBoundaries")
    _validate_boundaries(state, boundaries)
    boundaries = sorted(boundaries)
    path = os.path.join(state.get("worktree"), spec_ref)
    if not os.path.exists(path):
        raise SdlcError("E_SPEC_MISSING", "spec file not found", exit_code=2)
    text_hash = spec_text_hash(path)
    b_hash = test_boundaries_hash(boundaries)
    return spec_ref, text_hash, b_hash, spec_hash(spec_ref, text_hash, boundaries), boundaries


def _limit_binding(state, cfg, evidence):
    kind = evidence.get("limitKind")
    if kind not in {"spec", "code"}:
        raise SdlcError("E_WAIVER_EVIDENCE", "limitKind must be spec or code", exit_code=2)
    counter = state.get("specReReviews" if kind == "spec" else "codeReReviews", 0)
    maximum = int(cfg.get("maxSpecReReviews" if kind == "spec" else "maxCodeReReviews", 2))
    if counter < maximum:
        raise SdlcError(
            "E_WAIVER_EVIDENCE",
            "review limit has not been reached",
            exit_code=2,
            details={"counter": counter, "max": maximum},
        )
    if evidence.get("counter") != counter or evidence.get("max") != maximum:
        raise SdlcError(
            "E_WAIVER_EVIDENCE",
            "waiver evidence does not match the current review counters",
            exit_code=2,
            details={"expectedCounter": counter, "expectedMax": maximum},
        )
    allowed = evidence.get("allowedActions", ["accepted-risk", "fixed"])
    if (
        not isinstance(allowed, list)
        or not allowed
        or set(allowed) - {"accepted-risk", "fixed"}
    ):
        raise SdlcError("E_WAIVER_EVIDENCE", "allowedActions is invalid", exit_code=2)
    return kind, counter, maximum, allowed


def answer(state_dir, question_id, decision, option, evidence, write_approval=None):
    ensure_no_sensitive(canonical_json(evidence).decode("utf-8"), "gate evidence")
    state = read_state(state_dir)
    pending = _pending(state, question_id)
    existing = _answered(state, state_dir, question_id)
    evidence_hash = sha256_bytes(canonical_json(evidence))
    if existing:
        same = (
            existing.get("evidenceHash") == evidence_hash
            and existing.get("decision") == decision
            and existing.get("option") == option
            and (write_approval is None or existing.get("scope") == write_approval)
        )
        if same:
            return {"ok": True, "approval": existing, "deduplicated": True}
        raise SdlcError(
            "E_QUESTION_ALREADY_ANSWERED",
            "conflicting answer for closed question",
            exit_code=2,
        )
    if not pending:
        raise SdlcError("E_NO_PENDING_QUESTION", "question is not pending", exit_code=2)
    kind = pending.get("kind")
    mapping = _scopes_for_kind(kind)
    question = pending.get("question") or {}
    option_ids = {item.get("id") for item in question.get("options") or []}
    if option_ids and option not in option_ids:
        raise SdlcError(
            "E_GATE_OPTION", "option is not one of the pending question options", exit_code=2
        )
    if write_approval is not None:
        if write_approval not in mapping["allowed"]:
            raise SdlcError(
                "E_APPROVAL_SCOPE",
                f"scope {write_approval} is not allowed for gate kind {kind}",
                exit_code=2,
                details={"kind": kind, "allowed": sorted(mapping["allowed"])},
            )
        scope = write_approval
    else:
        scope = mapping["default"]
    cfg = validate_config(load_config(state_dir))
    scope_enum = (cfg.get("approvals") or {}).get("scopeEnum")
    if scope is not None and isinstance(scope_enum, list) and scope not in scope_enum:
        raise SdlcError("E_APPROVAL_SCOPE", f"scope {scope} is not in config scopeEnum", exit_code=2)

    approval = None
    if scope is not None:
        approval = {
            "approvalId": question_id,
            "decision": decision,
            "time": now_iso(),
            "scope": scope,
            "questionId": question_id,
            "evidenceHash": evidence_hash,
            "option": option,
            "decidedBy": "human",
            "snapshotHash": (state.get("taskSnapshot") or {}).get("snapshotHash"),
        }
    updates = {
        "pendingAction": None,
        "status": "running",
    }
    if approval is not None:
        updates["approvals"] = list(state.get("approvals") or []) + [approval]
    if decision == "approved" and scope == "spec+boundaries":
        spec_ref, text_hash, b_hash, s_hash, boundaries = _spec_binding(state, evidence)
        snapshot = dict(state.get("taskSnapshot") or {})
        snapshot.update(
            {
                "specRef": spec_ref,
                "specTextHash": text_hash,
                "specHash": s_hash,
                "testBoundaries": boundaries,
                "testBoundariesHash": b_hash,
            }
        )
        updates["taskSnapshot"] = snapshot
        approval.update({"specHash": s_hash, "testBoundariesHash": b_hash})
    elif decision == "approved" and scope == "acceptance":
        accepted = evidence.get("acceptedCommitSha")
        worktree = state.get("worktree")
        if not accepted or not commit_exists(worktree, accepted):
            raise SdlcError("E_ACCEPTANCE_EVIDENCE", "acceptedCommitSha does not exist", exit_code=2)
        head = head_sha(worktree)
        if accepted != head:
            raise SdlcError("E_ACCEPTANCE_EVIDENCE", "acceptedCommitSha must be current HEAD", exit_code=2)
        approval["acceptedCommitSha"] = accepted
        updates["acceptedCommitSha"] = accepted
    elif decision == "approved" and scope == "merge":
        merge_sha = evidence.get("mergeSha")
        _verify_merge(state, merge_sha)
        approval["mergeSha"] = merge_sha
        updates["mergeSha"] = merge_sha
    elif decision == "approved" and scope == "limit-exhausted":
        limit_kind, counter, maximum, allowed = _limit_binding(state, cfg, evidence)
        approval.update(
            {
                "limitKind": limit_kind,
                "counter": counter,
                "max": maximum,
                "allowedActions": allowed,
                "evidenceRef": evidence.get("evidenceRef"),
            }
        )
    if decision == "approved" and scope == "visibility":
        updates["visibilityAgreedAt"] = now_iso()
    event = _gate_event(
        kind,
        question_id,
        pending.get("correlationId"),
        state.get("stage"),
        question,
        event_type="human",
        outcome="ok",
        decision=decision,
        option=option,
    )
    event["runId"] = state.get("runId")
    event["evidence"]["evidenceHash"] = evidence_hash
    event["evidence"]["scope"] = scope
    if approval is not None:
        event["evidence"]["approvalId"] = question_id
    result = commit_gate(
        state_dir,
        updates,
        event,
        event["idempotencyKey"],
        expected_revision=state.get("revision"),
        expected_run_id=state.get("runId"),
    )
    try:
        published = publisher.sync(state_dir)
        publish_state = "ok"
    except SdlcError as exc:
        published = {"error": exc.code}
        publish_state = "failed"
    return {
        "ok": True,
        "approval": approval,
        "publishState": publish_state,
        "published": published,
        "deduplicated": result.get("deduplicated", False),
    }
