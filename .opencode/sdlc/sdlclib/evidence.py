import os

from . import events as events_mod
from .errors import SdlcError
from .git_utils import changed_paths, commit_exists, filter_non_product_paths, head_sha
from .hashing import snapshot_hash, spec_hash, spec_text_hash, test_boundaries_hash
from .jsonio import now_iso, sha256_file
from .schema import GUARDED_STAGES, load_config, validate_config, validate_state
from .state import (
    approval_valid,
    checks_complete,
    commit_evidence,
    latest_accepted,
    read_state,
)


def _check(check_id, ok, details=None, blocking=True):
    return {
        "id": check_id,
        "status": "pass" if ok else ("fail" if blocking else "warning"),
        "details": details or {},
    }


def _valid_waiver(state, approval_id, finding):
    snapshot = (state.get("taskSnapshot") or {}).get("snapshotHash")
    for approval in state.get("approvals") or []:
        if approval.get("approvalId") != approval_id and approval.get("id") != approval_id:
            continue
        allowed = approval.get("allowedActions")
        if not isinstance(allowed, list):
            allowed = []
        counter = approval.get("counter")
        maximum = approval.get("max")
        return (
            approval.get("decision") == "approved"
            and approval.get("scope") == "limit-exhausted"
            and approval.get("decidedBy") == "human"
            and approval.get("snapshotHash") == snapshot
            and approval.get("limitKind") == finding.get("reviewKind")
            and isinstance(counter, int)
            and isinstance(maximum, int)
            and maximum > 0
            and counter >= maximum
            and finding.get("decision") in allowed
        )
    return False


def _findings_closure(state):
    problems = []
    for finding in state.get("findings") or []:
        status = finding.get("status")
        decision = finding.get("decision")
        if status == "closed":
            continue
        if status == "waived":
            if not finding.get("waiverApprovalId") or not _valid_waiver(
                state, finding.get("waiverApprovalId"), finding
            ):
                problems.append(f"{finding.get('id')}: invalid waiver")
            continue
        if status == "decided" and decision == "rejected":
            continue
        if status == "decided" and decision == "fixed":
            problems.append(f"{finding.get('id')}: fixed finding awaits closing review")
            continue
        problems.append(f"{finding.get('id')}: not closed")
    return problems


def _reviews_check(state, state_dir):
    problems = []
    for review in (state.get("sessions") or {}).get("reviews") or []:
        report_ref = review.get("reportRef")
        if report_ref:
            path = os.path.join(state.get("worktree"), report_ref)
            if not os.path.exists(path):
                problems.append(f"{review.get('reviewKind')}:{review.get('attempt')}: report missing")
                continue
            if sha256_file(path) != review.get("reportHash"):
                problems.append(f"{review.get('reviewKind')}:{review.get('attempt')}: report hash mismatch")
        if review.get("shaAtReview") and not commit_exists(
            state.get("worktree"), review.get("shaAtReview")
        ):
            problems.append(f"{review.get('reviewKind')}:{review.get('attempt')}: review SHA missing")
        if not review.get("findingsImported"):
            problems.append(f"{review.get('reviewKind')}:{review.get('attempt')}: findings not imported")
            continue
        if not review.get("productPathsCleanAfterReview"):
            problems.append(f"{review.get('reviewKind')}:{review.get('attempt')}: product paths not clean after review")
    return problems


def _limit_check(state, cfg):
    problems = []
    max_spec = int(cfg.get("maxSpecReReviews", 2))
    max_code = int(cfg.get("maxCodeReReviews", 2))
    for review in (state.get("sessions") or {}).get("reviews") or []:
        if not review.get("authorizationId"):
            problems.append(f"{review.get('reviewKind')}:{review.get('attempt')}: missing authorization")
    if state.get("specReReviews", 0) > max_spec:
        problems.append("specReReviews exceeds max")
    if state.get("codeReReviews", 0) > max_code:
        problems.append("codeReReviews exceeds max")
    return problems


def _manual_verification(state_dir, run_id):
    latest = None
    for event in events_mod.read_events(state_dir):
        if event.get("runId") != run_id:
            continue
        if event.get("eventType") != "human":
            continue
        if not (
            event.get("kind") == "verification"
            or event.get("event") in {"manual-verification-confirmed", "manual-verification-rejected"}
        ):
            continue
        latest = event
    if latest is None:
        return False
    if latest.get("outcome") != "ok":
        return False
    decision = (latest.get("evidence") or {}).get("decision")
    return decision in (None, "approved", "confirmed", "ok")


def _hash_check(state):
    snapshot = state.get("taskSnapshot") or {}
    if snapshot_hash(snapshot) != snapshot.get("snapshotHash"):
        return False, "snapshotHash mismatch"
    spec_ref = snapshot.get("specRef")
    if spec_ref:
        path = os.path.join(state.get("worktree"), spec_ref)
        if not os.path.exists(path):
            return False, "spec file missing"
        text_hash = spec_text_hash(path)
        boundaries = snapshot.get("testBoundaries") or []
        if text_hash != snapshot.get("specTextHash"):
            return False, "specTextHash mismatch"
        if test_boundaries_hash(boundaries) != snapshot.get("testBoundariesHash"):
            return False, "testBoundariesHash mismatch"
        if spec_hash(spec_ref, text_hash, boundaries) != snapshot.get("specHash"):
            return False, "specHash mismatch"
    return True, ""


def _model_check(state):
    usage = (state.get("metrics") or {}).get("usage") or {}
    if usage.get("available") is not True:
        return None, "usage unavailable"
    sessions = state.get("sessions") or {}
    expected = {}
    for role in ("planning", "implementation"):
        session = sessions.get(role) or {}
        if session.get("sessionId"):
            expected[session["sessionId"]] = (session.get("modelId"), session.get("providerId"))
    for review in sessions.get("reviews") or []:
        if review.get("sessionId"):
            expected[review["sessionId"]] = (review.get("modelId"), review.get("providerId"))
    for session in usage.get("perSession") or []:
        sid = session.get("sessionId")
        if sid in expected:
            model, provider = expected[sid]
            if model and session.get("model") and session.get("model") != model:
                return False, f"model mismatch for {sid}"
            if provider and session.get("provider") and session.get("provider") != provider:
                return False, f"provider mismatch for {sid}"
    return True, ""


def validate_object(state, cfg, state_dir, for_stage=None, bundle_path=None):
    checks = []
    try:
        validate_state(state, cfg)
        checks.append(_check("SCHEMA-01", True))
    except SdlcError as exc:
        checks.append(_check("SCHEMA-01", False, {"error": exc.code}))
    try:
        events = events_mod.validate_events(state_dir)
        checks.append(_check("EVENTS-01", True, {"count": len(events)}))
    except SdlcError as exc:
        checks.append(_check("EVENTS-01", False, {"error": exc.code}))
    hash_ok, hash_details = _hash_check(state)
    checks.append(_check("HASH-01", hash_ok, {"reason": hash_details}))
    required_kinds = set()
    if for_stage in GUARDED_STAGES or state.get("stage") in GUARDED_STAGES:
        required_kinds = {"spec", "code"}
    actual_kinds = {
        r.get("reviewKind")
        for r in (state.get("sessions") or {}).get("reviews") or []
        if r.get("findingsImported")
    }
    missing_kinds = sorted(required_kinds - actual_kinds)
    checks.append(_check("REVIEW-00", not missing_kinds, {"missing": missing_kinds}))
    review_problems = _reviews_check(state, state_dir)
    checks.append(_check("REVIEW-01", not review_problems, {"problems": review_problems}))
    checks.append(_check("REVIEW-03", not _findings_closure(state), {"problems": _findings_closure(state)}))
    checks.append(_check("CHECKS-01", checks_complete(state, cfg)))
    limit_problems = _limit_check(state, cfg)
    checks.append(_check("LIMIT-01", not limit_problems, {"problems": limit_problems}))
    gate_problems = []
    if for_stage in GUARDED_STAGES and state.get("pendingAction") is not None:
        gate_problems.append("pendingAction is not cleared")
    for scope in cfg["evidence"]["requiredApprovals"].get(for_stage or state.get("stage"), []):
        if not approval_valid(state, scope, cfg):
            gate_problems.append(f"invalid approval: {scope}")
    checks.append(_check("GATE-02", not gate_problems, {"problems": gate_problems}))
    manual_ok = _manual_verification(state_dir, state.get("runId"))
    checks.append(
        _check(
            "GATE-03",
            manual_ok,
            {"requiredFor": "done"},
            blocking=(for_stage == "done" or state.get("stage") == "done"),
        )
    )
    if for_stage in {"verify", "done"} or state.get("stage") in {"verify", "done"}:
        try:
            from .gates import _verify_merge

            _verify_merge(state, state.get("mergeSha"))
            checks.append(_check("GH-01", True, {}))
        except Exception as exc:
            checks.append(_check("GH-01", False, {"error": getattr(exc, "code", str(exc))}))
    else:
        checks.append(_check("GH-01", False, {"phase": 4}, blocking=False))
    checks.append(_check("PUB-02", False, {"phase": 4}, blocking=False))
    try:
        head = head_sha(state.get("worktree"))
        git_ok = commit_exists(state.get("worktree"), state.get("baseSha"))
        checks.append(_check("GIT-01", bool(head and git_ok), {"head": head}))
    except SdlcError as exc:
        checks.append(_check("GIT-01", False, {"error": exc.code}))
    accepted = latest_accepted(state)
    diff_problems = []
    if accepted and state.get("worktree"):
        try:
            current = head_sha(state.get("worktree"))
            paths = changed_paths(state.get("worktree"), accepted, current)
            diff_problems = filter_non_product_paths(
                paths,
                (cfg.get("acceptance") or {}).get("dotIgnorePaths", []),
                run_id=state.get("runId"),
            )
        except SdlcError as exc:
            diff_problems = [exc.code]
    checks.append(_check("GIT-02", not diff_problems, {"productPaths": diff_problems}))
    publication = state.get("publication") or {}
    pub_ok = (
        publication.get("state") == "current"
        and not publication.get("queue")
        and not publication.get("retry")
    )
    checks.append(_check("PUB-01", pub_ok, {"state": publication.get("state")}))
    # Metrics/usage are warning-only until a final audit bundle is requested.
    metrics = state.get("metrics") or {}
    try:
        from .metrics import collect as collect_metrics

        collect_metrics(state_dir, check=True)
        metric_ok = True
        metric_details = {}
    except Exception as exc:
        metric_ok = False
        metric_details = {"error": getattr(exc, "code", str(exc))}
    checks.append(
        _check(
            "MET-01",
            metric_ok,
            metric_details,
            blocking=bundle_path is not None,
        )
    )
    usage = metrics.get("usage") or {}
    usage_ok = usage.get("available") is True and not usage.get("partial")
    checks.append(
        _check(
            "USAGE-01",
            usage_ok,
            {"available": usage.get("available"), "partial": usage.get("partial")},
            blocking=False,
        )
    )
    model_ok, model_details = _model_check(state)
    checks.append(
        _check(
            "MODEL-01",
            bool(model_ok),
            {"reason": model_details},
            blocking=model_ok is False,
        )
    )
    try:
        from .telemetry import validate_spool

        tel_ok, tel_details = validate_spool(state_dir, cfg)
    except Exception as exc:
        tel_ok, tel_details = False, {"error": getattr(exc, "code", str(exc))}
    checks.append(_check("TEL-01", tel_ok, tel_details, blocking=False))
    from .audit import default_bundle_path, verify_bundle

    selected_bundle = bundle_path
    if selected_bundle is None:
        candidate = default_bundle_path(state_dir, state.get("runId"))
        if os.path.exists(candidate):
            selected_bundle = candidate
    if selected_bundle:
        bundle_result = verify_bundle(state_dir, selected_bundle)
        checks.append(
            _check(
                "BUNDLE-01",
                bundle_result["ok"],
                {
                    "problems": bundle_result.get("problems", []),
                    "stale": bundle_result.get("stale", False),
                    "throughSeq": bundle_result.get("throughSeq"),
                },
                blocking=bundle_path is not None,
            )
        )
    else:
        checks.append(
            _check(
                "BUNDLE-01",
                False,
                {"reason": "audit bundle is not created yet"},
                blocking=False,
            )
        )
    blocking = [c["id"] for c in checks if c["status"] == "fail"]
    return {
        "schemaVersion": 1,
        "validatedAt": now_iso(),
        "forStage": for_stage,
        "status": "pass" if not blocking else "fail",
        "checks": checks,
        "blocking": blocking,
        "ok": not blocking,
    }


def validate(state_dir, for_stage=None, write=False, bundle=None):
    state_dir = os.path.abspath(state_dir)
    state = read_state(state_dir)
    if state.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    cfg = validate_config(load_config(state_dir))
    report = validate_object(
        state, cfg, state_dir, for_stage=for_stage, bundle_path=bundle
    )
    report["throughSeq"] = events_mod.last_seq(events_mod.read_events(state_dir))
    report["eventsPrefixSha256"] = events_mod.prefix_hash(state_dir, report["throughSeq"])
    if write and report["ok"] and not bundle:
        event = {
            "schemaVersion": "1.1",
            "eventId": None,
            "seq": None,
            "timestamp": now_iso(),
            "runId": state.get("runId"),
            "stage": state.get("stage"),
            "eventType": "service",
            "kind": "evidence",
            "event": "evidence-validated",
            "outcome": "ok",
            "evidence": {
                "throughSeq": report["throughSeq"],
                "eventsPrefixSha256": report["eventsPrefixSha256"],
                "forStage": for_stage,
            },
            "idempotencyKey": "evidence:{run}:{stage}:{seq}:{hash}".format(
                run=state.get("runId"),
                stage=for_stage or state.get("stage"),
                seq=report["throughSeq"],
                hash=report["eventsPrefixSha256"],
            ),
            "automatedOpFlag": False,
            "manualOpFlag": False,
        }
        result = commit_evidence(
            state_dir,
            {
                "validatedAt": report["validatedAt"],
                "throughSeq": report["throughSeq"],
                "eventsPrefixSha256": report["eventsPrefixSha256"],
                "status": report["status"],
                "checks": report["checks"],
            },
            state.get("artifacts") or [],
            event,
            event["idempotencyKey"],
            expected_revision=state.get("revision"),
            expected_run_id=state.get("runId"),
        )
        report["written"] = True
        report["deduplicated"] = result.get("deduplicated", False)
    else:
        report["written"] = False
    return report
