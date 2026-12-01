import json
import os
import re

from . import events as events_mod
from .errors import SdlcError
from .git_utils import commit_exists
from .jsonio import now_iso, read_json, sha256_file
from .schema import ensure_no_sensitive
from .state import commit_findings, read_state

BLOCK_RE = re.compile(r"<!--\s*sdlc:findings\s*(\{.*?\})\s*-->", re.DOTALL)
SEVERITIES = {"high", "medium", "low"}


def _report_path(state, report_ref):
    if not isinstance(report_ref, str) or report_ref.startswith("/") or ".." in report_ref.split("/"):
        raise SdlcError("E_REPORT_PATH", "reportRef must be a safe relative path", exit_code=2)
    path = os.path.join(state["worktree"], report_ref)
    if not os.path.exists(path):
        raise SdlcError("E_REPORT_NOT_FOUND", f"report not found: {report_ref}", exit_code=2)
    return path


def parse_block(text):
    match = BLOCK_RE.search(text)
    if not match:
        raise SdlcError("E_FINDINGS_UNSTRUCTURED", "report has no sdlc:findings block", exit_code=2)
    try:
        data = json.loads(match.group(1))
    except json.JSONDecodeError as exc:
        raise SdlcError("E_FINDINGS_INVALID", f"invalid findings JSON: {exc}", exit_code=2)
    if not isinstance(data, dict):
        raise SdlcError("E_FINDINGS_INVALID", "findings block must be an object", exit_code=2)
    findings = data.get("findings")
    if not isinstance(findings, list):
        raise SdlcError("E_FINDINGS_INVALID", "findings must be an array", exit_code=2)
    ids = set()
    for finding in findings:
        if not isinstance(finding, dict):
            raise SdlcError("E_FINDINGS_INVALID", "finding must be an object", exit_code=2)
        fid = finding.get("id")
        if not isinstance(fid, str) or not fid:
            raise SdlcError("E_FINDINGS_INVALID", "finding id is required", exit_code=2)
        if fid in ids:
            raise SdlcError("E_FINDINGS_INVALID", f"duplicate finding id {fid}", exit_code=2)
        ids.add(fid)
        if finding.get("severity") not in SEVERITIES:
            raise SdlcError("E_FINDINGS_INVALID", f"invalid severity for {fid}", exit_code=2)
        if not isinstance(finding.get("path"), str) or finding["path"].startswith("/") or ".." in finding["path"].split("/"):
            raise SdlcError("E_FINDINGS_INVALID", f"invalid path for {fid}", exit_code=2)
        if not isinstance(finding.get("line"), int) or finding["line"] < 1:
            raise SdlcError("E_FINDINGS_INVALID", f"invalid line for {fid}", exit_code=2)
    closes = data.get("closes") or []
    if not isinstance(closes, list) or any(not isinstance(x, str) for x in closes):
        raise SdlcError("E_FINDINGS_INVALID", "closes must be an array of ids", exit_code=2)
    return data


def _severity_counts(findings):
    result = {}
    for finding in findings:
        severity = finding.get("severity")
        if severity:
            result[severity] = result.get(severity, 0) + 1
    return result


def _review_index(state, kind, attempt):
    reviews = (state.get("sessions") or {}).get("reviews") or []
    for index, review in enumerate(reviews):
        if review.get("reviewKind") == kind and review.get("attempt") == attempt:
            return index, review
    raise SdlcError("E_REVIEW_NOT_FOUND", "review entry not found", exit_code=2)


def import_findings(state_dir, report_path, kind, attempt, write=False):
    state = read_state(state_dir)
    if state.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    report_abs = _report_path(state, report_path)
    with open(report_abs, "r", encoding="utf-8") as fh:
        text = fh.read()
    ensure_no_sensitive(text, "review report")
    report_hash = sha256_file(report_abs)
    index, review = _review_index(state, kind, attempt)
    if review.get("reportHash") != report_hash:
        raise SdlcError("E_REPORT_CHANGED", "report changed after review", exit_code=2)
    idempotency_key = f"findings-import:{kind}:{attempt}:{report_hash}"
    existing = events_mod.find_by_idempotency(
        events_mod.read_events(state_dir), idempotency_key, run_id=state.get("runId")
    )
    if existing:
        return {
            "ok": True,
            "written": bool(write),
            "deduplicated": True,
            "findings": state.get("findings") or [],
            "review": review,
        }
    block = parse_block(text)
    if block.get("reviewKind") != kind or block.get("attempt") != attempt:
        raise SdlcError("E_FINDINGS_MISMATCH", "findings block kind/attempt mismatch", exit_code=2)
    if block.get("shaAtReview") != review.get("shaAtReview"):
        raise SdlcError("E_FINDINGS_MISMATCH", "findings shaAtReview mismatch", exit_code=2)
    if block.get("verdict") != review.get("verdict"):
        raise SdlcError("E_FINDINGS_MISMATCH", "findings verdict mismatch", exit_code=2)
    if _severity_counts(block["findings"]) != (review.get("findingsSeverity") or {}):
        raise SdlcError("E_FINDINGS_MISMATCH", "severity counts mismatch", exit_code=2)
    findings = list(state.get("findings") or [])
    known = {f.get("id"): f for f in findings}
    review_ref = f"{kind}:{attempt}"
    for new in block["findings"]:
        if new["id"] in known:
            raise SdlcError("E_FINDING_DUPLICATE", f"finding id already registered: {new['id']}", exit_code=2)
        findings.append(
            {
                "id": new["id"],
                "reviewKind": kind,
                "attempt": attempt,
                "severity": new["severity"],
                "title": new.get("title", ""),
                "path": new["path"],
                "line": new["line"],
                "status": "open",
                "reviewRef": review_ref,
                "decision": None,
                "decidedBy": None,
                "fixSha": None,
                "waiverApprovalId": None,
                "rationale": None,
                "closedBy": None,
            }
        )
        known[new["id"]] = findings[-1]
    for closed_id in block.get("closes") or []:
        if closed_id not in known:
            raise SdlcError("E_FINDINGS_MISMATCH", f"closes unknown finding {closed_id}", exit_code=2)
        closed = known[closed_id]
        if closed.get("reviewKind") != kind:
            raise SdlcError("E_FINDINGS_CLOSE_INVALID", "closure must come from same review kind", exit_code=2)
        if int(closed.get("attempt", 0)) >= attempt:
            raise SdlcError("E_FINDINGS_CLOSE_INVALID", "closure must come from a later review", exit_code=2)
        if not closed.get("decision") or closed.get("decidedBy") != "human":
            raise SdlcError("E_FINDINGS_CLOSE_INVALID", "finding requires a human decision before closure", exit_code=2)
        if closed.get("status") == "open":
            raise SdlcError("E_FINDINGS_CLOSE_INVALID", "open finding cannot be closed", exit_code=2)
        closed["status"] = "closed"
        closed["closedBy"] = review_ref
    review["findingsImported"] = True
    review["closes"] = block.get("closes") or []
    reviews = list(state["sessions"]["reviews"])
    reviews[index] = review
    event = {
        "schemaVersion": "1.1",
        "eventId": None,
        "seq": None,
        "timestamp": now_iso(),
        "runId": state.get("runId"),
        "stage": state.get("stage"),
        "eventType": "checkpoint",
        "kind": "findings",
        "event": "findings-imported",
        "outcome": "ok",
        "evidence": {
            "reviewKind": kind,
            "attempt": attempt,
            "reportHash": report_hash,
            "findingsCount": len(block["findings"]),
        },
        "idempotencyKey": f"findings-import:{kind}:{attempt}:{report_hash}",
        "automatedOpFlag": False,
        "manualOpFlag": False,
    }
    result = {"ok": True, "written": bool(write), "findings": findings, "review": review}
    if write:
        committed = commit_findings(
            state_dir,
            findings,
            reviews,
            None,
            event,
            event["idempotencyKey"],
            expected_revision=state.get("revision"),
            expected_run_id=state.get("runId"),
        )
        result["state"] = committed["state"]
        result["deduplicated"] = committed.get("deduplicated", False)
    return result


def _limit_reached(state, kind):
    max_repeats = 2
    try:
        cfg = read_json(os.path.join(os.path.abspath(state.get("stateDir")), "config.json"))
        max_repeats = int(cfg.get(f"max{'Spec' if kind == 'spec' else 'Code'}ReReviews", 2))
    except Exception:
        pass
    counter = state.get("specReReviews" if kind == "spec" else "codeReReviews", 0)
    return counter >= max_repeats, counter, max_repeats


def _waiver_approval(state, approval_id):
    for approval in state.get("approvals") or []:
        if approval.get("approvalId") == approval_id or approval.get("id") == approval_id:
            return approval
    return None


def decide_finding(
    state_dir,
    finding_id,
    decision,
    fix_sha=None,
    rationale=None,
    waiver_approval=None,
    waiver_reason=None,
    decided_by="human",
    write=True,
):
    if decision not in {"fixed", "rejected", "accepted-risk"}:
        raise SdlcError("E_FINDING_DECISION", "invalid finding decision", exit_code=2)
    if decided_by != "human":
        raise SdlcError("E_HUMAN_REQUIRED", "finding decision must be recorded as human", exit_code=2)
    state = read_state(state_dir)
    if state.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    findings = list(state.get("findings") or [])
    target = next((f for f in findings if f.get("id") == finding_id), None)
    if target is None:
        raise SdlcError("E_FINDING_NOT_FOUND", f"finding not found: {finding_id}", exit_code=2)
    if target.get("decision") is not None and target.get("status") in {"decided", "waived", "closed"}:
        if (target.get("decision"), target.get("fixSha"), target.get("waiverApprovalId"), target.get("rationale")) == (
            decision,
            fix_sha,
            waiver_approval,
            rationale,
        ):
            return {"ok": True, "written": bool(write), "deduplicated": True, "finding": target}
        raise SdlcError("E_FINDING_ALREADY_DECIDED", "finding already has a different decision", exit_code=2)
    kind = target.get("reviewKind")
    limit_reached, counter, max_repeats = _limit_reached(state, kind)
    approvals = list(state.get("approvals") or [])
    if decision == "fixed":
        if not fix_sha or not commit_exists(state.get("worktree"), fix_sha):
            raise SdlcError("E_FIX_SHA", "fixed decision requires existing fixSha", exit_code=2)
        target["fixSha"] = fix_sha
        if limit_reached and not waiver_approval:
            raise SdlcError(
                "E_WAIVER_REQUIRED",
                "fixed decision at review limit requires human waiver",
                exit_code=2,
            )
    elif decision == "rejected":
        if not rationale:
            raise SdlcError("E_FINDING_RATIONALE", "rejected decision requires rationale", exit_code=2)
        target["rationale"] = rationale
        target["status"] = "closed"
    if decision == "accepted-risk" or (decision == "fixed" and limit_reached):
        if not limit_reached:
            raise SdlcError("E_WAIVER_INVALID", "waiver requested before review limit", exit_code=2)
        if not waiver_approval:
            raise SdlcError("E_WAIVER_REQUIRED", "human limit-exhausted approval is required", exit_code=2)
        waiver = _waiver_approval(state, waiver_approval)
        allowed = (waiver or {}).get("allowedActions")
        if not isinstance(allowed, list):
            allowed = []
        counter = (waiver or {}).get("counter")
        maximum = (waiver or {}).get("max")
        if (
            not waiver
            or waiver.get("decision") != "approved"
            or waiver.get("scope") != "limit-exhausted"
            or waiver.get("limitKind") != kind
            or waiver.get("decidedBy") != "human"
            or waiver.get("snapshotHash") != (state.get("taskSnapshot") or {}).get("snapshotHash")
            or not isinstance(counter, int)
            or not isinstance(maximum, int)
            or maximum != max_repeats
            or counter < maximum
            or decision not in allowed
        ):
            raise SdlcError("E_WAIVER_INVALID", "waiver approval is invalid", exit_code=2)
        target["waiverApprovalId"] = waiver_approval
        target["status"] = "waived"
    target["decision"] = decision
    target["decidedBy"] = decided_by
    if rationale:
        target["rationale"] = rationale
    if decision == "fixed" and target.get("status") != "waived":
        target["status"] = "decided"
    approvals.append(
        {
            "decision": "approved",
            "time": now_iso(),
            "scope": "findings-decision",
            "findingId": finding_id,
            "severity": target.get("severity"),
            "fixSha": target.get("fixSha"),
            "waiverApprovalId": target.get("waiverApprovalId"),
            "snapshotHash": (state.get("taskSnapshot") or {}).get("snapshotHash"),
            "decidedBy": decided_by,
        }
    )
    reviews = list((state.get("sessions") or {}).get("reviews") or [])
    event = {
        "schemaVersion": "1.1",
        "eventId": None,
        "seq": None,
        "timestamp": now_iso(),
        "runId": state.get("runId"),
        "stage": state.get("stage"),
        "eventType": "checkpoint",
        "kind": "findings",
        "event": "finding-decided",
        "outcome": "ok",
        "evidence": {
            "findingId": finding_id,
            "decision": decision,
            "fixSha": target.get("fixSha"),
            "waiverApprovalId": target.get("waiverApprovalId"),
        },
        "idempotencyKey": f"finding-decide:{finding_id}:{decision}:{fix_sha or waiver_approval or 'none'}",
        "automatedOpFlag": False,
        "manualOpFlag": False,
    }
    result = {"ok": True, "written": bool(write), "finding": target}
    if write:
        committed = commit_findings(
            state_dir,
            findings,
            reviews,
            approvals,
            event,
            event["idempotencyKey"],
            expected_revision=state.get("revision"),
            expected_run_id=state.get("runId"),
        )
        result["state"] = committed["state"]
        result["deduplicated"] = committed.get("deduplicated", False)
    return result
