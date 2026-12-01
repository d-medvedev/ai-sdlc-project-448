import copy
import os
import re

from . import events as events_mod
from .errors import SdlcError, SimulatedCrash
from .git_utils import changed_paths, commit_exists, filter_non_product_paths, head_sha, is_ancestor
from .hashing import projection_hash, sha256_bytes, snapshot_hash, spec_hash, spec_text_hash, test_boundaries_hash
from .jsonio import canonical_json, copy_file_atomic, now_iso, read_json, sha256_file, write_json_atomic
from .lock import file_lock
from .schema import (
    GUARDED_STAGES,
    HUMAN_KINDS,
    ensure_no_sensitive,
    load_config,
    pending_findings_error,
    validate_checks_manifest,
    validate_config,
    validate_event,
    validate_git_context,
    validate_launch_evidence,
    validate_op,
    validate_snapshot,
    validate_state,
)

STATE_FILE = "state.json"
ARCHIVE_DIR = "archive"


def state_path(state_dir):
    return os.path.join(os.path.abspath(state_dir), STATE_FILE)


def _read_state_file(state_dir):
    path = state_path(state_dir)
    if not os.path.exists(path):
        raise SdlcError("E_STATE_MISSING", f"state not found: {path}", exit_code=5)
    return read_json(path)


def _snapshot_with_hashes(snapshot):
    validate_snapshot(snapshot)
    result = copy.deepcopy(snapshot)
    result["snapshotHash"] = snapshot_hash(result)
    result.setdefault("retrievedAt", now_iso())
    for key, default in (
        ("specRef", None),
        ("specTextHash", None),
        ("specHash", None),
        ("testBoundaries", []),
        ("testBoundariesHash", None),
    ):
        result.setdefault(key, default)
    return result


def _empty_publication():
    return {
        "issue": None,
        "state": "disabled",
        "bodyHash": None,
        "lastPublishedAt": None,
        "queue": [],
        "retry": None,
        "checkpoints": {},
    }


def _empty_metrics():
    return {
        "automatedOps": 0,
        "manualOps": 0,
        "gateOps": 0,
        "automatedOpsRatio": None,
        "source": None,
        "waitingIntervals": [],
        "activeHumanIntervals": [],
        "stageTimings": {},
        "findingsSeverity": {},
        "usage": None,
    }


def _initial_state(state_dir, run_id, snapshot, git, manifest, launch):
    return {
        "schemaVersion": 2,
        "revision": 1,
        "runId": run_id,
        "stateDir": os.path.abspath(state_dir),
        "taskSnapshot": _snapshot_with_hashes(snapshot),
        "stage": "init",
        "status": "running",
        "lastCompletedStage": None,
        "baseBranch": git["baseBranch"],
        "baseSha": git["baseSha"],
        "branch": git["branch"],
        "worktree": git["worktree"],
        "visibilityAgreedAt": None,
        "sessions": {"planning": None, "implementation": None, "reviews": []},
        "specReReviews": 0,
        "codeReReviews": 0,
        "approvals": [
            {
                "decision": "approved",
                "time": now_iso(),
                "snapshotHash": snapshot_hash(snapshot),
                "scope": "run-permission",
                "evidenceRef": launch["evidenceRef"],
            }
        ],
        "checksManifest": copy.deepcopy(manifest),
        "checks": [],
        "findings": [],
        "reviewAuthorization": None,
        "pendingAction": None,
        "publication": _empty_publication(),
        "metrics": _empty_metrics(),
        "artifacts": [],
        "evidence": None,
        "acceptedCommitSha": None,
        "finalizeSha": None,
        "mergeSha": None,
        "prRef": None,
        "journal": None,
        "updatedAt": now_iso(),
    }


def _event(state, event_type, kind, name, outcome, evidence, idempotency_key):
    return {
        "schemaVersion": "1.1",
        "eventId": None,
        "seq": None,
        "timestamp": now_iso(),
        "runId": state["runId"],
        "stage": state["stage"],
        "eventType": event_type,
        "kind": kind,
        "event": name,
        "outcome": outcome,
        "evidence": evidence,
        "idempotencyKey": idempotency_key,
        "automatedOpFlag": event_type == "operation",
        "manualOpFlag": event_type == "human",
    }


def _write_state(state_dir, state):
    write_json_atomic(state_path(state_dir), state)


def _write_with_journal(state_dir, state, event):
    pending = copy.deepcopy(state)
    pending["journal"] = {"pendingEvent": events_mod.event_for_result(event, state_dir)}
    _write_state(state_dir, pending)
    return pending


def _finish_after_event(state_dir, state):
    state["journal"] = None
    _write_state(state_dir, state)


def _queue_publication(state, event):
    if event.get("eventType") not in {"checkpoint", "human"}:
        return
    publication = state.setdefault("publication", {})
    queue = publication.setdefault("queue", [])
    checkpoint_id = event.get("eventId")
    if not checkpoint_id or any(item.get("checkpointId") == checkpoint_id for item in queue):
        return
    queue.append(
        {
            "checkpointId": checkpoint_id,
            "eventId": event.get("eventId"),
            "kind": event.get("kind"),
            "desiredHash": sha256_bytes(canonical_json(events_mod.event_for_result(event))),
            "createdAt": event.get("timestamp"),
        }
    )
    if publication.get("state") not in {"disabled", None}:
        publication["state"] = "stale"


def _commit(state_dir, current, new_state, event, idempotency_key=None, failpoint=None, touch_updated_at=True, expected_run_id=None, queue_publication=True):
    new_state = copy.deepcopy(new_state)
    new_state["revision"] = int(current["revision"]) + 1
    if touch_updated_at:
        new_state["updatedAt"] = now_iso()
    with file_lock(state_dir, "state"):
        current_on_disk = _read_state_file(state_dir)
        if expected_run_id is not None and current_on_disk.get("runId") != expected_run_id:
            raise SdlcError(
                "E_RUN_MISMATCH",
                "state runId changed concurrently",
                exit_code=3,
                details={"expected": expected_run_id, "current": current_on_disk.get("runId")},
                retryable=True,
            )
        if current_on_disk.get("revision") != current.get("revision"):
            raise SdlcError(
                "E_CONFLICT",
                "state revision changed concurrently",
                exit_code=3,
                details={"expected": current.get("revision"), "current": current_on_disk.get("revision")},
                retryable=True,
            )
        existing_events = events_mod.read_events(state_dir)
        if idempotency_key:
            found = events_mod.find_by_idempotency(
                existing_events, idempotency_key, run_id=new_state["runId"]
            )
            if found:
                if (found.get("evidence") or {}).get("opHash") not in (
                    None,
                    (event.get("evidence") or {}).get("opHash"),
                ):
                    raise SdlcError(
                        "E_IDEMPOTENCY_CONFLICT",
                        "idempotency key already used for a different op",
                        exit_code=2,
                    )
                return {
                    "state": current_on_disk,
                    "event": events_mod.event_for_result(found, state_dir),
                    "deduplicated": True,
                }
        next_seq = events_mod.last_seq(existing_events) + 1
        event["seq"] = next_seq
        event["eventId"] = events_mod.event_id(new_state["runId"], next_seq)
        validate_event(event)
        if queue_publication:
            _queue_publication(new_state, event)
        _write_with_journal(state_dir, new_state, event)
        if failpoint == "after_state":
            raise SimulatedCrash("after_state")
        events_mod.append_event(state_dir, event)
        if failpoint == "after_event":
            raise SimulatedCrash("after_event")
        _finish_after_event(state_dir, new_state)
        return {"state": new_state, "event": event, "deduplicated": False}


def _archive_current(state_dir, current):
    archive = os.path.join(os.path.abspath(state_dir), ARCHIVE_DIR)
    target = os.path.join(archive, f"state.{current.get('runId', 'unknown')}.json")
    copy_file_atomic(state_path(state_dir), target)
    return target


def init_state(
    state_dir,
    snapshot,
    git,
    manifest,
    launch,
    run_id=None,
    archive_current=False,
    failpoint=None,
):
    state_dir = os.path.abspath(state_dir)
    os.makedirs(state_dir, exist_ok=True)
    cfg = validate_config(load_config(state_dir))
    validate_snapshot(snapshot)
    validate_git_context(git)
    validate_checks_manifest(manifest)
    validate_launch_evidence(launch)
    run_id = run_id or f"{snapshot['id']}-{now_iso().replace('-', '').replace(':', '').replace('T', 'T')}"
    new_state = _initial_state(state_dir, run_id, snapshot, git, manifest, launch)
    event = _event(
        new_state,
        "checkpoint",
        "init",
        "run-initialized",
        "ok",
        {
            "snapshotHash": new_state["taskSnapshot"]["snapshotHash"],
            "baseBranch": new_state["baseBranch"],
            "baseSha": new_state["baseSha"],
            "branch": new_state["branch"],
        },
        f"init:{run_id}",
    )
    with file_lock(state_dir, "state"):
        path = state_path(state_dir)
        if os.path.exists(path):
            current = read_json(path)
            same = (
                current.get("runId") == run_id
                and (current.get("taskSnapshot") or {}).get("snapshotHash")
                == new_state["taskSnapshot"]["snapshotHash"]
            )
            if same and not archive_current:
                return {"state": current, "event": None, "deduplicated": True}
            if current.get("status") == "completed" and archive_current:
                _archive_current(state_dir, current)
                existing = events_mod.read_events(state_dir)
            else:
                raise SdlcError("E_STATE_EXISTS", "state already exists", exit_code=2)
        else:
            existing = events_mod.read_events(state_dir)
        seq = events_mod.last_seq(existing) + 1
        event["seq"] = seq
        event["eventId"] = events_mod.event_id(run_id, seq)
        validate_event(event)
        _write_with_journal(state_dir, new_state, event)
        if failpoint == "after_state":
            raise SimulatedCrash("after_state")
        events_mod.append_event(state_dir, event)
        if failpoint == "after_event":
            raise SimulatedCrash("after_event")
        _finish_after_event(state_dir, new_state)
        return {"state": new_state, "event": event, "deduplicated": False}


def _pending_event_matches(existing, pending):
    return canonical_json(events_mod.event_for_result(existing)) == canonical_json(pending)


def repair_safe(state_dir):
    state_dir = os.path.abspath(state_dir)
    with file_lock(state_dir, "state"):
        state = _read_state_file(state_dir)
        journal = state.get("journal")
        if not journal:
            return {"repaired": False, "reason": "no journal"}
        pending = journal.get("pendingEvent")
        if not isinstance(pending, dict):
            raise SdlcError("E_JOURNAL_INVALID", "journal.pendingEvent invalid", exit_code=2)
        if pending.get("runId") != state.get("runId"):
            raise SdlcError(
                "E_JOURNAL_CONFLICT",
                "pending event runId does not match state runId",
                exit_code=2,
            )
        validate_event(pending)
        existing = events_mod.read_events(state_dir)
        by_id = [e for e in existing if e.get("eventId") == pending.get("eventId")]
        by_key = [
            e
            for e in existing
            if pending.get("idempotencyKey")
            and e.get("runId") == pending.get("runId")
            and e.get("idempotencyKey") == pending.get("idempotencyKey")
        ]
        matches = by_id or by_key
        if len(matches) > 1:
            raise SdlcError(
                "E_JOURNAL_CONFLICT",
                "pending event matches multiple existing events",
                exit_code=2,
            )
        appended = False
        if matches:
            if not _pending_event_matches(matches[0], pending):
                raise SdlcError(
                    "E_JOURNAL_CONFLICT",
                    "pending event differs from existing event; journal not cleared",
                    exit_code=2,
                )
        else:
            next_seq = events_mod.last_seq(existing) + 1
            expected_id = events_mod.event_id(state.get("runId"), next_seq)
            if pending.get("seq") != next_seq or pending.get("eventId") != expected_id:
                raise SdlcError(
                    "E_JOURNAL_CONFLICT",
                    "pending event seq/eventId does not follow the global journal",
                    exit_code=2,
                    details={"expectedSeq": next_seq, "expectedEventId": expected_id},
                )
            events_mod.append_event(state_dir, pending)
            appended = True
        state["journal"] = None
        _write_state(state_dir, state)
        return {"repaired": True, "event_appended": appended, "eventId": pending.get("eventId")}


def read_state(state_dir, summary=False):
    state = _read_state_file(state_dir)
    if state.get("schemaVersion") != 2:
        state = dict(state)
        state["legacy"] = True
        state.setdefault("schemaVersion", 1)
    if not summary:
        return state
    return {
        "runId": state.get("runId"),
        "revision": state.get("revision"),
        "stage": state.get("stage"),
        "status": state.get("status"),
        "lastCompletedStage": state.get("lastCompletedStage"),
        "pendingAction": state.get("pendingAction"),
        "publication": {
            "state": (state.get("publication") or {}).get("state"),
            "queue": len((state.get("publication") or {}).get("queue") or []),
            "retry": (state.get("publication") or {}).get("retry"),
        },
        "counters": {
            "specReReviews": state.get("specReReviews"),
            "codeReReviews": state.get("codeReReviews"),
        },
        "openFindings": sum(
            1 for f in (state.get("findings") or []) if f.get("status") == "open"
        ),
        "acceptedCommitSha": _latest_accepted(state),
        "finalizeSha": state.get("finalizeSha"),
        "mergeSha": state.get("mergeSha"),
        "lastEventSeq": _last_seq_for_state(state_dir),
        "legacy": bool(state.get("legacy")),
    }


def _last_seq_for_state(state_dir):
    try:
        return events_mod.last_seq(events_mod.read_events(state_dir))
    except SdlcError:
        return None


def _latest_accepted(state):
    for approval in reversed(state.get("approvals") or []):
        if approval.get("scope") == "acceptance":
            if approval.get("decision") == "approved" and approval.get("acceptedCommitSha"):
                return approval["acceptedCommitSha"]
            return None
    return None


def _latest_approval(state, scope):
    result = None
    for approval in state.get("approvals") or []:
        if approval.get("scope") == scope:
            result = approval
    return result


def _approval_valid(state, scope, cfg=None):
    approval = _latest_approval(state, scope)
    if not approval:
        return False
    if approval.get("decision") != "approved":
        return False
    snapshot = state.get("taskSnapshot") or {}
    if approval.get("snapshotHash") != snapshot.get("snapshotHash"):
        return False
    if scope == "spec+boundaries":
        return (
            approval.get("specHash") == snapshot.get("specHash")
            and approval.get("testBoundariesHash") == snapshot.get("testBoundariesHash")
        )
    if scope == "acceptance":
        accepted = approval.get("acceptedCommitSha")
        worktree = state.get("worktree")
        try:
            if not (
                accepted
                and worktree
                and commit_exists(worktree, accepted)
                and is_ancestor(worktree, accepted, head_sha(worktree))
            ):
                return False
            # Phase 3 obligation implemented early as fail-closed:
            # acceptance is valid only while product paths from accepted to
            # current HEAD are empty outside .sdlc and dotIgnorePaths.
            current = head_sha(worktree)
            paths = changed_paths(worktree, accepted, current)
            product_paths = filter_non_product_paths(
                paths,
                (cfg or {}).get("acceptance", {}).get("dotIgnorePaths", []),
                run_id=state.get("runId"),
            )
            return not product_paths
        except SdlcError:
            return False
    if scope == "merge":
        # The human merge happens on GitHub; the merge commit may not exist in
        # the local worktree until fetched. GitHub verification of
        # state=MERGED + mergeCommit.oid is GH-01 in evidence, not a local git
        # existence check.
        merge_sha = approval.get("mergeSha")
        return bool(merge_sha and merge_sha == state.get("mergeSha"))
    if scope == "run-permission":
        return True
    return False


def _checks_complete(state, cfg):
    manifest = state.get("checksManifest") or []
    checks = state.get("checks") or []
    worktree = state.get("worktree")
    try:
        current_head = head_sha(worktree)
    except SdlcError:
        return False
    for index, entry in enumerate(manifest):
        matching = [
            c
            for c in checks
            if c.get("coverageOf") == index
            and c.get("command") == entry.get("command")
            and c.get("exitCode") == 0
            and c.get("verifiedSha") == current_head
        ]
        if not matching:
            return False
    return True


def _stage_guard(state, target_stage, cfg):
    findings_error = pending_findings_error({**state, "stage": target_stage})
    if findings_error:
        raise findings_error
    publication = state.get("publication") or {}
    if (
        cfg["publication"].get("enforce")
        and state.get("visibilityAgreedAt")
        and publication.get("state") != "current"
    ):
        raise SdlcError(
            "E_PUBLICATION_STALE",
            "publication is not current; run publish sync before changing stage",
            exit_code=3,
            details={"publication": publication.get("state")},
            retryable=True,
        )
    for scope in cfg["evidence"]["requiredApprovals"].get(target_stage, []):
        if not _approval_valid(state, scope, cfg):
            raise SdlcError(
                "E_APPROVAL_REQUIRED",
                f"approval required for stage {target_stage}: {scope}",
                exit_code=2,
                details={"scope": scope},
            )
    if target_stage in cfg["evidence"].get("requiredChecks", []) and not _checks_complete(state, cfg):
        raise SdlcError(
            "E_CHECKS_REQUIRED",
            f"checks coverage required for stage {target_stage}",
            exit_code=2,
        )
    if target_stage in GUARDED_STAGES:
        from .evidence import validate_object

        report = validate_object(
            {**state, "stage": target_stage}, cfg, state.get("stateDir"), target_stage
        )
        if not report["ok"]:
            raise SdlcError(
                "E_EVIDENCE_FAILED",
                "evidence validation failed",
                exit_code=2,
                details={"blocking": report.get("blocking", [])},
            )


def _apply_op(state, op, cfg):
    new_state = copy.deepcopy(state)
    name = op["op"]
    if name == "set_stage":
        target_stage = op["stage"]
        target_status = op["status"]
        if target_stage not in cfg["stages"]:
            raise SdlcError("E_STAGE_INVALID", f"invalid stage {target_stage}", exit_code=2)
        if target_status not in cfg["statuses"]:
            raise SdlcError("E_STATUS_INVALID", f"invalid status {target_status}", exit_code=2)
        _stage_guard(new_state, target_stage, cfg)
        old_stage = new_state.get("stage")
        new_state["stage"] = target_stage
        new_state["status"] = target_status
        if op.get("lastCompletedStage") is not None:
            new_state["lastCompletedStage"] = op["lastCompletedStage"]
        event = _event(
            new_state,
            "checkpoint",
            "stage",
            "stage-transition",
            "ok",
            {"fromStage": old_stage, "toStage": target_stage, "status": target_status},
            f"stage:{target_stage}:{new_state.get('revision')}",
        )
        event["fromStage"] = old_stage
        event["toStage"] = target_stage
        return new_state, event
    if name == "record_session":
        role = op["role"]
        if role in {"planning", "implementation"}:
            record = copy.deepcopy(new_state.get("sessions", {}).get(role) or {})
            for key in (
                "sessionId",
                "attempt",
                "modelId",
                "providerId",
                "agent",
                "startedAt",
                "completedAt",
                "outcome",
                "artifactRef",
            ):
                if key in op:
                    record[key] = op[key]
            record.setdefault("passes", [])
            if op.get("pass") is not None:
                record["passes"].append(
                    {"pass": op["pass"], "startedAt": op.get("startedAt"), "completedAt": op.get("completedAt")}
                )
            new_state.setdefault("sessions", {})[role] = record
            resumed = bool(op.get("resumed")) or op.get("pass") is not None or int(op.get("attempt", 1)) > 1
            event = _event(
                new_state,
                "operation",
                "resume" if resumed else "delegation",
                "session-resumed" if resumed else "session-delegated",
                "ok",
                {"role": role, "sessionId": op.get("sessionId"), "attempt": op.get("attempt")},
                f"session:{role}:{op.get('sessionId')}:{op.get('attempt')}",
            )
            return new_state, event
        # review
        auth = new_state.get("reviewAuthorization")
        if not auth or auth.get("consumed"):
            raise SdlcError("E_REVIEW_NOT_AUTHORIZED", "review has no active authorization", exit_code=2)
        if auth.get("id") != op["authorizationId"]:
            raise SdlcError("E_REVIEW_NOT_AUTHORIZED", "authorizationId does not match", exit_code=2)
        if auth.get("kind") != op["reviewKind"] or auth.get("attempt") != op["attempt"]:
            raise SdlcError("E_REVIEW_NOT_AUTHORIZED", "authorization kind/attempt mismatch", exit_code=2)
        if auth.get("issuedRevision") != new_state.get("revision"):
            raise SdlcError("E_AUTH_STALE", "review authorization is stale", exit_code=2)
        worktree = new_state["worktree"]
        report_path = os.path.join(worktree, op["reportRef"])
        if not os.path.exists(report_path):
            raise SdlcError(
                "E_REPORT_NOT_FOUND",
                f"review report not found: {op['reportRef']}",
                exit_code=2,
            )
        with open(report_path, "r", encoding="utf-8") as fh:
            report_text = fh.read()
        ensure_no_sensitive(report_text, "review report")
        report_hash = sha256_file(report_path)
        if op.get("reportHash") and op["reportHash"] != report_hash:
            raise SdlcError("E_REPORT_HASH", "reportHash does not match report bytes", exit_code=2)
        review = {
            "sessionId": op["sessionId"],
            "attempt": op["attempt"],
            "kind": op["reviewKind"],
            "reviewKind": op["reviewKind"],
            "shaAtReview": op["shaAtReview"],
            "reportRef": op["reportRef"],
            "reportHash": report_hash,
            "verdict": op["verdict"],
            "findingsSeverity": op.get("findingsSeverity") or {},
            "findingsImported": False,
            "productPathsCleanAfterReview": bool(op.get("productPathsCleanAfterReview", False)),
            "startedAt": op.get("startedAt"),
            "completedAt": op.get("completedAt"),
            "modelId": op.get("modelId"),
            "providerId": op.get("providerId"),
            "agent": op.get("agent"),
            "authorizationId": op.get("authorizationId"),
        }
        new_state.setdefault("sessions", {}).setdefault("reviews", []).append(review)
        new_state["reviewAuthorization"] = None
        kind = op["reviewKind"]
        total = sum(1 for r in new_state["sessions"]["reviews"] if r.get("reviewKind") == kind)
        new_state["specReReviews" if kind == "spec" else "codeReReviews"] = max(0, total - 1)
        event = _event(
            new_state,
            "checkpoint",
            "review",
            "review-recorded",
            op["verdict"],
            {
                "reviewKind": op["reviewKind"],
                "attempt": op["attempt"],
                "shaAtReview": op["shaAtReview"],
                "reportRef": op["reportRef"],
                "reportHash": report_hash,
            },
            f"review:{op['reviewKind']}:{op['attempt']}:{op['sessionId']}",
        )
        return new_state, event
    if name == "record_check":
        manifest = new_state.get("checksManifest") or []
        command = op["command"]
        coverage = op["coverageOf"]
        if coverage >= len(manifest):
            raise SdlcError("E_CHECK_COVERAGE", "coverageOf is outside manifest", exit_code=2)
        if manifest[coverage].get("command") != command:
            raise SdlcError(
                "E_CHECK_COVERAGE_MISMATCH",
                "command does not match checksManifest[coverageOf]",
                exit_code=2,
            )
        worktree = new_state.get("worktree")
        if not commit_exists(worktree, op["verifiedSha"]):
            raise SdlcError("E_CHECK_SHA_NOT_FOUND", "verifiedSha does not exist", exit_code=2)
        current_head = head_sha(worktree)
        if op["verifiedSha"] != current_head:
            raise SdlcError(
                "E_CHECK_STALE_SHA",
                "verifiedSha is not the current worktree HEAD",
                exit_code=2,
                details={"verifiedSha": op["verifiedSha"], "head": current_head},
            )
        check = {
            "command": command,
            "exitCode": op["exitCode"],
            "verifiedSha": op["verifiedSha"],
            "coverageOf": coverage,
            "ranAt": now_iso(),
        }
        if op.get("reason"):
            check["reason"] = op["reason"]
        new_state.setdefault("checks", []).append(check)
        event = _event(
            new_state,
            "operation",
            "check",
            "check-recorded",
            "ok" if op["exitCode"] == 0 else "failed",
            {
                "command": command,
                "exitCode": op["exitCode"],
                "verifiedSha": op["verifiedSha"],
                "coverageOf": coverage,
            },
            f"check:{command}:{op['verifiedSha']}:{len(new_state['checks'])}",
        )
        return new_state, event
    if name == "set_finalize":
        accepted = _latest_accepted(new_state)
        if not accepted:
            raise SdlcError(
                "E_ACCEPTANCE_REQUIRED",
                "finalize requires a positive acceptance approval",
                exit_code=2,
            )
        finalize_sha = op["finalizeSha"]
        worktree = new_state.get("worktree")
        if not commit_exists(worktree, finalize_sha):
            raise SdlcError("E_FINALIZE_SHA_NOT_FOUND", "finalizeSha does not exist", exit_code=2)
        if not is_ancestor(worktree, accepted, finalize_sha):
            raise SdlcError(
                "E_FINALIZE_NOT_DESCENDANT",
                "finalizeSha is not a descendant of acceptedCommitSha",
                exit_code=2,
            )
        if head_sha(worktree) != finalize_sha:
            raise SdlcError(
                "E_FINALIZE_HEAD_MISMATCH",
                "finalizeSha is not the current worktree HEAD",
                exit_code=2,
            )
        product_paths = filter_non_product_paths(
            changed_paths(worktree, accepted, finalize_sha),
            (cfg.get("acceptance") or {}).get("dotIgnorePaths", []),
            run_id=new_state.get("runId"),
        )
        if product_paths:
            raise SdlcError(
                "E_FINALIZE_PRODUCT_DIFF",
                "finalize commit changes product paths",
                exit_code=2,
                details={"paths": product_paths},
            )
        if not op["prePushDiffEmpty"]:
            raise SdlcError(
                "E_FINALIZE_DIFF_NOT_EMPTY",
                "prePushDiffEmpty must be true for a valid finalize",
                exit_code=2,
            )
        new_state["finalizeSha"] = finalize_sha
        event = _event(
            new_state,
            "checkpoint",
            "stage",
            "finalize-recorded",
            "ok",
            {
                "finalizeSha": finalize_sha,
                "prePushDiffEmpty": True,
                "acceptedCommitSha": accepted,
            },
            f"finalize:{finalize_sha}",
        )
        return new_state, event
    if name == "set_pr":
        new_state["prRef"] = {
            "number": op["number"],
            "repository": op["repository"],
            "url": op["url"],
            "head": op["head"],
            "base": op["base"],
        }
        event = _event(
            new_state,
            "checkpoint",
            "stage",
            "pr-recorded",
            "ok",
            {"prRef": new_state["prRef"]},
            f"pr:{op['number']}:{op['repository']}",
        )
        return new_state, event
    raise SdlcError("E_OP_INVALID", f"unknown op {name}", exit_code=2)


def apply_op(state_dir, op, expected_revision, idempotency_key, dry_run=False, failpoint=None):
    state_dir = os.path.abspath(state_dir)
    cfg = validate_config(load_config(state_dir))
    validate_op(op)
    current = _read_state_file(state_dir)
    if current.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    if current.get("journal") is not None:
        raise SdlcError(
            "E_PENDING_JOURNAL",
            "state journal is not empty; run state validate --repair-safe",
            exit_code=2,
        )
    validate_state(current, cfg)
    events = events_mod.read_events(state_dir)
    existing = events_mod.find_by_idempotency(events, idempotency_key, run_id=current.get("runId"))
    if existing:
        op_hash = sha256_bytes(canonical_json(op))
        if (existing.get("evidence") or {}).get("opHash") not in (None, op_hash):
            raise SdlcError(
                "E_IDEMPOTENCY_CONFLICT",
                "idempotency key already used for a different op",
                exit_code=2,
            )
        return {"state": current, "event": events_mod.event_for_result(existing, state_dir), "deduplicated": True}
    if expected_revision is not None and current.get("revision") != expected_revision:
        raise SdlcError(
            "E_CONFLICT",
            f"state revision changed: expected {expected_revision}, got {current.get('revision')}",
            exit_code=3,
            details={"expected": expected_revision, "current": current.get("revision")},
            retryable=True,
        )
    new_state, event = _apply_op(current, op, cfg)
    op_hash = sha256_bytes(canonical_json(op))
    event["idempotencyKey"] = idempotency_key
    event.setdefault("evidence", {})["opHash"] = op_hash
    if new_state.get("publication", {}).get("state") == "current":
        if projection_hash(new_state) != projection_hash(current):
            new_state["publication"]["state"] = "stale"
    if dry_run:
        return {"state": new_state, "event": event, "dry_run": True}
    return _commit(state_dir, current, new_state, event, idempotency_key, failpoint=failpoint)


def commit_findings(state_dir, findings, reviews, approvals, event, idempotency_key, expected_revision=None, expected_run_id=None):
    state_dir = os.path.abspath(state_dir)
    cfg = validate_config(load_config(state_dir))
    current = _read_state_file(state_dir)
    if current.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    if expected_run_id is not None and current.get("runId") != expected_run_id:
        raise SdlcError("E_RUN_MISMATCH", "state runId changed", exit_code=3, retryable=True)
    if current.get("journal") is not None:
        raise SdlcError("E_PENDING_JOURNAL", "unfinished outbox journal", exit_code=2)
    if expected_revision is not None and current.get("revision") != expected_revision:
        raise SdlcError("E_CONFLICT", "state revision changed", exit_code=3, retryable=True)
    validate_state(current, cfg)
    new_state = copy.deepcopy(current)
    new_state["findings"] = findings
    new_state.setdefault("sessions", {})["reviews"] = reviews
    if approvals is not None:
        new_state["approvals"] = approvals
    return _commit(state_dir, current, new_state, event, idempotency_key, touch_updated_at=True, expected_run_id=expected_run_id)


def commit_review_authorization(state_dir, authorization, event, idempotency_key, expected_revision=None, expected_run_id=None):
    state_dir = os.path.abspath(state_dir)
    cfg = validate_config(load_config(state_dir))
    current = _read_state_file(state_dir)
    if current.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    if expected_run_id is not None and current.get("runId") != expected_run_id:
        raise SdlcError("E_RUN_MISMATCH", "state runId changed", exit_code=3, retryable=True)
    if current.get("journal") is not None:
        raise SdlcError("E_PENDING_JOURNAL", "unfinished outbox journal", exit_code=2)
    if expected_revision is not None and current.get("revision") != expected_revision:
        raise SdlcError("E_CONFLICT", "state revision changed", exit_code=3, retryable=True)
    validate_state(current, cfg)
    new_state = copy.deepcopy(current)
    new_state["reviewAuthorization"] = authorization
    return _commit(
        state_dir,
        current,
        new_state,
        event,
        idempotency_key,
        touch_updated_at=False,
        expected_run_id=expected_run_id,
    )


def approval_valid(state, scope, cfg=None):
    return _approval_valid(state, scope, cfg)


def checks_complete(state, cfg):
    return _checks_complete(state, cfg)


def latest_accepted(state):
    return _latest_accepted(state)


def commit_evidence(state_dir, evidence, artifacts, event, idempotency_key, expected_revision=None, expected_run_id=None):
    state_dir = os.path.abspath(state_dir)
    cfg = validate_config(load_config(state_dir))
    current = _read_state_file(state_dir)
    if current.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    if expected_run_id is not None and current.get("runId") != expected_run_id:
        raise SdlcError("E_RUN_MISMATCH", "state runId changed", exit_code=3, retryable=True)
    if current.get("journal") is not None:
        raise SdlcError("E_PENDING_JOURNAL", "unfinished outbox journal", exit_code=2)
    if expected_revision is not None and current.get("revision") != expected_revision:
        raise SdlcError("E_CONFLICT", "state revision changed", exit_code=3, retryable=True)
    validate_state(current, cfg)
    new_state = copy.deepcopy(current)
    new_state["evidence"] = evidence
    if artifacts is not None:
        new_state["artifacts"] = artifacts
    return _commit(state_dir, current, new_state, event, idempotency_key, touch_updated_at=False, expected_run_id=expected_run_id)


def commit_gate(state_dir, updates, event, idempotency_key, expected_revision=None, expected_run_id=None, queue_publication=True):
    state_dir = os.path.abspath(state_dir)
    cfg = validate_config(load_config(state_dir))
    current = _read_state_file(state_dir)
    if current.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    if expected_run_id is not None and current.get("runId") != expected_run_id:
        raise SdlcError("E_RUN_MISMATCH", "state runId changed", exit_code=3, retryable=True)
    if current.get("journal") is not None:
        raise SdlcError("E_PENDING_JOURNAL", "unfinished outbox journal", exit_code=2)
    if expected_revision is not None and current.get("revision") != expected_revision:
        raise SdlcError("E_CONFLICT", "state revision changed", exit_code=3, retryable=True)
    validate_state(current, cfg)
    new_state = copy.deepcopy(current)
    for key, value in updates.items():
        if key not in {"pendingAction", "status", "approvals", "taskSnapshot", "mergeSha", "visibilityAgreedAt", "acceptedCommitSha"}:
            raise SdlcError("E_FIELD_NOT_OWNED", f"gate cannot write {key}", exit_code=2)
        new_state[key] = value
    return _commit(
        state_dir,
        current,
        new_state,
        event,
        idempotency_key,
        touch_updated_at=False,
        expected_run_id=expected_run_id,
        queue_publication=queue_publication,
    )


def commit_publication(state_dir, updates, event, idempotency_key, expected_revision=None, expected_run_id=None):
    state_dir = os.path.abspath(state_dir)
    cfg = validate_config(load_config(state_dir))
    current = _read_state_file(state_dir)
    if current.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    if expected_run_id is not None and current.get("runId") != expected_run_id:
        raise SdlcError("E_RUN_MISMATCH", "state runId changed", exit_code=3, retryable=True)
    if current.get("journal") is not None:
        raise SdlcError("E_PENDING_JOURNAL", "unfinished outbox journal", exit_code=2)
    if expected_revision is not None and current.get("revision") != expected_revision:
        raise SdlcError("E_CONFLICT", "state revision changed", exit_code=3, retryable=True)
    validate_state(current, cfg)
    new_state = copy.deepcopy(current)
    for key, value in updates.items():
        if key not in {"publication", "issueRef"}:
            raise SdlcError("E_FIELD_NOT_OWNED", f"publisher cannot write {key}", exit_code=2)
        new_state[key] = value
    return _commit(
        state_dir,
        current,
        new_state,
        event,
        idempotency_key,
        touch_updated_at=False,
        expected_run_id=expected_run_id,
        queue_publication=False,
    )


def commit_metrics(state_dir, metrics, event, idempotency_key, expected_revision=None, expected_run_id=None):
    state_dir = os.path.abspath(state_dir)
    cfg = validate_config(load_config(state_dir))
    current = _read_state_file(state_dir)
    if current.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    if expected_run_id is not None and current.get("runId") != expected_run_id:
        raise SdlcError(
            "E_RUN_MISMATCH",
            "state runId changed before metrics write",
            exit_code=3,
            details={"expected": expected_run_id, "current": current.get("runId")},
            retryable=True,
        )
    if current.get("journal") is not None:
        raise SdlcError(
            "E_PENDING_JOURNAL",
            "metrics write refused: unfinished outbox journal",
            exit_code=2,
        )
    if expected_revision is not None and current.get("revision") != expected_revision:
        raise SdlcError(
            "E_CONFLICT",
            f"state revision changed: expected {expected_revision}, got {current.get('revision')}",
            exit_code=3,
            details={"expected": expected_revision, "current": current.get("revision")},
            retryable=True,
        )
    validate_state(current, cfg)
    new_state = copy.deepcopy(current)
    new_state["metrics"] = metrics
    return _commit(
        state_dir,
        current,
        new_state,
        event,
        idempotency_key,
        touch_updated_at=False,
        expected_run_id=expected_run_id,
    )


def validate_state_file(state_dir, repair=False):
    state_dir = os.path.abspath(state_dir)
    if repair:
        repair_safe(state_dir)
    cfg = validate_config(load_config(state_dir))
    state = _read_state_file(state_dir)
    if state.get("schemaVersion") != 2:
        return {
            "ok": True,
            "legacy": True,
            "schemaVersion": state.get("schemaVersion"),
            "warnings": ["v1 state is read-only; full v2 validation skipped"],
        }
    if state.get("journal") is not None:
        raise SdlcError(
            "E_PENDING_JOURNAL",
            "state journal is not empty; run state validate --repair-safe",
            exit_code=2,
        )
    status = validate_state(state, cfg)
    if status == "legacy":
        return {"ok": True, "legacy": True}
    events = events_mod.validate_events(state_dir, run_id=state.get("runId"))
    snapshot = state["taskSnapshot"]
    calculated = snapshot_hash(snapshot)
    if calculated != snapshot.get("snapshotHash"):
        raise SdlcError("E_HASH_SNAPSHOT", "snapshotHash mismatch", exit_code=2)
    spec_ref = snapshot.get("specRef")
    if spec_ref:
        spec_path = os.path.join(state["worktree"], spec_ref)
        if not os.path.exists(spec_path):
            raise SdlcError("E_SPEC_MISSING", f"spec file not found: {spec_ref}", exit_code=2)
        text_hash = spec_text_hash(spec_path)
        if text_hash != snapshot.get("specTextHash"):
            raise SdlcError("E_HASH_SPEC_TEXT", "specTextHash mismatch", exit_code=2)
        boundaries = snapshot.get("testBoundaries") or []
        if test_boundaries_hash(boundaries) != snapshot.get("testBoundariesHash"):
            raise SdlcError("E_HASH_BOUNDARIES", "testBoundariesHash mismatch", exit_code=2)
        if spec_hash(spec_ref, text_hash, boundaries) != snapshot.get("specHash"):
            raise SdlcError("E_HASH_SPEC", "specHash mismatch", exit_code=2)
    return {
        "ok": True,
        "legacy": False,
        "schemaVersion": 2,
        "runId": state.get("runId"),
        "revision": state.get("revision"),
        "eventCount": len(events),
        "lastEventSeq": events_mod.last_seq(events),
    }
