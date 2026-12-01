from datetime import datetime

from . import events as events_mod
from .errors import SdlcError
from .hashing import events_prefix_hash
from .jsonio import canonical_json, now_iso, read_json, sha256_bytes
from .schema import load_config, validate_config
from .state import commit_metrics, read_state


MANUAL_DEFAULT = ["decision", "manual-action", "verification", "merge"]


def _dt(value):
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _seconds(start, end):
    a = _dt(start)
    b = _dt(end)
    if a is None or b is None:
        return None
    return max(0, int((b - a).total_seconds()))


def _correlation(event):
    if event.get("correlationId"):
        return event["correlationId"]
    evidence = event.get("evidence") or {}
    return evidence.get("correlationId") or evidence.get("questionId")


def _event_seq(event):
    return int(event.get("seq", event.get("_line", 0)))


def _in_run(events, run_id):
    return [e for e in events if e.get("runId") == run_id]


def last_workflow_seq(events, run_id):
    values = [
        _event_seq(e)
        for e in _in_run(events, run_id)
        if e.get("eventType") in {"operation", "checkpoint", "human"}
    ]
    return max(values) if values else 0


def _included(events, run_id, through_seq):
    return [
        e
        for e in _in_run(events, run_id)
        if _event_seq(e) <= through_seq
    ]


def _waiting_intervals(included):
    open_questions = {}
    intervals = []
    for event in sorted(included, key=_event_seq):
        kind = event.get("kind")
        cid = _correlation(event)
        if kind == "gate-question" and cid:
            open_questions[cid] = event
        elif (
            event.get("eventType") == "human"
            and kind in {"decision", "verification", "merge", "manual-action"}
            and cid
        ):
            start = open_questions.pop(cid, None)
            if start:
                intervals.append(
                    {
                        "correlationId": cid,
                        "startedAt": start.get("timestamp"),
                        "endedAt": event.get("timestamp"),
                        "durationSec": _seconds(start.get("timestamp"), event.get("timestamp")),
                        "open": False,
                    }
                )
    for cid, start in open_questions.items():
        intervals.append(
            {
                "correlationId": cid,
                "startedAt": start.get("timestamp"),
                "endedAt": None,
                "durationSec": None,
                "open": True,
            }
        )
    intervals.sort(key=lambda item: item.get("startedAt") or "")
    total = sum(i["durationSec"] or 0 for i in intervals if not i["open"])
    return intervals, total


def _active_human_intervals(included):
    starts = {}
    intervals = []
    for event in sorted(included, key=_event_seq):
        kind = event.get("kind")
        cid = _correlation(event)
        if kind == "human-active-start" and cid:
            starts[cid] = event
        elif kind == "human-active-end" and cid:
            start = starts.pop(cid, None)
            if start:
                intervals.append(
                    {
                        "correlationId": cid,
                        "startedAt": start.get("timestamp"),
                        "endedAt": event.get("timestamp"),
                        "durationSec": _seconds(start.get("timestamp"), event.get("timestamp")),
                        "open": False,
                    }
                )
    for cid, start in starts.items():
        intervals.append(
            {
                "correlationId": cid,
                "startedAt": start.get("timestamp"),
                "endedAt": None,
                "durationSec": None,
                "open": True,
            }
        )
    intervals.sort(key=lambda item: item.get("startedAt") or "")
    total = sum(i["durationSec"] or 0 for i in intervals if not i["open"])
    return intervals, total


def _stage_timings(included):
    if not included:
        return {}
    ordered = sorted(included, key=_event_seq)
    first = ordered[0]
    last = ordered[-1]
    transitions = [e for e in ordered if e.get("fromStage") and e.get("toStage")]
    timings = {}

    def close(stage, started_at, ended_at):
        if not stage:
            return
        attempt = len(timings.get(stage, [])) + 1
        timings.setdefault(stage, []).append(
            {
                "attempt": attempt,
                "startedAt": started_at,
                "completedAt": ended_at,
                "durationSec": _seconds(started_at, ended_at),
            }
        )

    if transitions:
        current = transitions[0].get("fromStage")
        started = first.get("timestamp")
        for event in transitions:
            close(current, started, event.get("timestamp"))
            current = event.get("toStage")
            started = event.get("timestamp")
        close(current, started, last.get("timestamp"))
    else:
        close(first.get("stage"), first.get("timestamp"), last.get("timestamp"))
    return timings


def _findings_severity(state):
    result = {}
    for finding in state.get("findings") or []:
        severity = finding.get("severity")
        if severity:
            result[severity] = result.get(severity, 0) + 1
    return result


def _known_session_ids(state):
    ids = set()
    sessions = state.get("sessions") or {}
    for role in ("planning", "implementation"):
        session = sessions.get(role) or {}
        if session.get("sessionId"):
            ids.add(session["sessionId"])
    for review in sessions.get("reviews") or []:
        if review.get("sessionId"):
            ids.add(review["sessionId"])
    return ids


def _non_negative_int(value, field):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise SdlcError("E_USAGE_INVALID", f"usage {field} must be a non-negative integer", exit_code=2)


def validate_usage(data, state=None):
    if data is None:
        return None
    if not isinstance(data, dict):
        raise SdlcError("E_USAGE_INVALID", "usage must be an object", exit_code=2)
    sessions = data.get("sessions")
    if sessions is None and "perSession" in data:
        sessions = data.get("perSession")
    if not isinstance(sessions, list):
        raise SdlcError("E_USAGE_INVALID", "usage must contain sessions[]", exit_code=2)
    known = _known_session_ids(state) if state is not None else None
    seen = set()
    currencies = set()
    for session in sessions:
        if not isinstance(session, dict):
            raise SdlcError("E_USAGE_INVALID", "usage session must be an object", exit_code=2)
        sid = session.get("sessionId")
        if not isinstance(sid, str) or not sid:
            raise SdlcError("E_USAGE_INVALID", "usage sessionId must be non-empty", exit_code=2)
        if sid in seen:
            raise SdlcError("E_USAGE_DUP_SESSION", f"duplicate usage sessionId {sid}", exit_code=2)
        seen.add(sid)
        if known is not None and sid not in known:
            raise SdlcError(
                "E_USAGE_UNKNOWN_SESSION",
                f"usage sessionId {sid} does not belong to run",
                exit_code=2,
                details={"sessionId": sid},
            )
        for field in ("input", "output", "reasoning", "cacheRead", "cacheWrite"):
            if field in session:
                _non_negative_int(session.get(field), field)
        cost = session.get("cost")
        if cost is not None:
            if isinstance(cost, bool) or not isinstance(cost, (int, float)) or cost < 0:
                raise SdlcError("E_USAGE_INVALID", "usage cost must be non-negative number or null", exit_code=2)
        if not isinstance(session.get("reported"), bool):
            raise SdlcError("E_USAGE_INVALID", "usage reported must be boolean", exit_code=2)
        currency = session.get("currency")
        if currency is not None:
            if not isinstance(currency, str) or not currency:
                raise SdlcError("E_USAGE_INVALID", "usage currency must be string or null", exit_code=2)
            currencies.add(currency)
    if len(currencies) > 1:
        raise SdlcError(
            "E_USAGE_CURRENCY",
            "usage mixes incompatible currencies",
            exit_code=2,
            details={"currencies": sorted(currencies)},
        )
    return data


def normalize_usage(data):
    if data is None:
        return {
            "available": False,
            "perSession": [],
            "total": {
                "input": 0,
                "output": 0,
                "reasoning": 0,
                "cacheRead": 0,
                "cacheWrite": 0,
                "cost": 0,
            },
            "partial": True,
            "missingProviders": [],
        }
    if not isinstance(data, dict):
        raise SdlcError("E_USAGE_INVALID", "usage must be an object", exit_code=2)
    if "perSession" in data:
        if data.get("available") is False:
            return normalize_usage(None)
        sessions = data.get("perSession") or []
    else:
        sessions = data.get("sessions")
    if not isinstance(sessions, list):
        raise SdlcError("E_USAGE_INVALID", "usage must contain sessions[]", exit_code=2)
    total = {
        "input": 0,
        "output": 0,
        "reasoning": 0,
        "cacheRead": 0,
        "cacheWrite": 0,
        "cost": 0,
    }
    missing = set()
    per_session = []
    missing_currency = False
    for session in sessions:
        if not isinstance(session, dict):
            raise SdlcError("E_USAGE_INVALID", "usage session must be an object", exit_code=2)
        reported = session.get("reported") is True
        cost = session.get("cost")
        if not reported or cost is None:
            missing.add(session.get("provider") or "unknown")
        if cost is not None and session.get("currency") is None:
            missing_currency = True
        per_session.append(copy_session(session))
        for key in ("input", "output", "reasoning", "cacheRead", "cacheWrite"):
            total[key] += int(session.get(key) or 0)
        if isinstance(cost, (int, float)):
            total["cost"] += float(cost)
    return {
        "available": True,
        "perSession": per_session,
        "total": total,
        "partial": bool(missing) or missing_currency,
        "missingProviders": sorted(missing),
    }


def recompute_usage(usage):
    if not isinstance(usage, dict) or usage.get("available") is False:
        return normalize_usage(None)
    if "perSession" in usage:
        return normalize_usage({"perSession": usage.get("perSession") or []})
    if "sessions" in usage:
        return normalize_usage(usage)
    return normalize_usage(None)


def copy_session(session):
    return {
        "sessionId": session.get("sessionId"),
        "role": session.get("role"),
        "model": session.get("model"),
        "provider": session.get("provider"),
        "input": int(session.get("input") or 0),
        "output": int(session.get("output") or 0),
        "reasoning": int(session.get("reasoning") or 0),
        "cacheRead": int(session.get("cacheRead") or 0),
        "cacheWrite": int(session.get("cacheWrite") or 0),
        "cost": session.get("cost"),
        "currency": session.get("currency"),
        "reported": session.get("reported") is True,
    }


def collect_metrics(state, events, cfg, through_seq, usage=None, events_prefix_sha256=None, computed_at=None):
    included = _included(events, state.get("runId"), through_seq)
    operations = [e for e in included if e.get("eventType") == "operation"]
    humans = [e for e in included if e.get("eventType") == "human"]
    manual_kinds = set(cfg.get("metrics", {}).get("manualKinds", MANUAL_DEFAULT))
    automated_ops = sum(1 for e in operations if e.get("automatedOpFlag"))
    manual_ops = sum(1 for e in humans if e.get("kind") in manual_kinds)
    gate_ops = sum(1 for e in humans if e.get("kind") == "decision")
    denominator = automated_ops + manual_ops
    waiting, waiting_total = _waiting_intervals(included)
    active, active_total = _active_human_intervals(included)
    return {
        "automatedOps": automated_ops,
        "manualOps": manual_ops,
        "gateOps": gate_ops,
        "automatedOpsRatio": (automated_ops / denominator) if denominator else None,
        "waitingIntervals": waiting,
        "waitingTotalSec": waiting_total,
        "activeHumanIntervals": active,
        "activeHumanTotalSec": active_total,
        "stageTimings": _stage_timings(included),
        "findingsSeverity": _findings_severity(state),
        "usage": normalize_usage(usage),
        "source": {
            "runId": state.get("runId"),
            "throughSeq": through_seq,
            "eventsPrefixSha256": events_prefix_sha256,
            "computedAt": computed_at or now_iso(),
        },
    }


def _metrics_event(metrics, state):
    return {
        "schemaVersion": "1.1",
        "eventId": None,
        "seq": None,
        "timestamp": now_iso(),
        "runId": state.get("runId"),
        "stage": state.get("stage"),
        "eventType": "service",
        "kind": "metrics",
        "event": "metrics-collected",
        "outcome": "ok",
        "evidence": {
            "throughSeq": metrics["source"]["throughSeq"],
            "eventsPrefixSha256": metrics["source"]["eventsPrefixSha256"],
            "usageSha256": sha256_bytes(canonical_json(metrics["usage"])),
            "automatedOps": metrics["automatedOps"],
            "manualOps": metrics["manualOps"],
            "gateOps": metrics["gateOps"],
            "partialUsage": metrics["usage"]["partial"],
        },
        "idempotencyKey": "metrics:{run}:{seq}:{hash}:{usage}".format(
            run=state.get("runId"),
            seq=metrics["source"]["throughSeq"],
            hash=metrics["source"]["eventsPrefixSha256"],
            usage=sha256_bytes(canonical_json(metrics["usage"])),
        ),
        "automatedOpFlag": False,
        "manualOpFlag": False,
    }


def _comparable(metrics):
    keys = (
        "automatedOps",
        "manualOps",
        "gateOps",
        "automatedOpsRatio",
        "waitingIntervals",
        "waitingTotalSec",
        "activeHumanIntervals",
        "activeHumanTotalSec",
        "stageTimings",
        "findingsSeverity",
        "usage",
    )
    result = {key: metrics.get(key) for key in keys}
    source = metrics.get("source") or {}
    result["source"] = {
        "runId": source.get("runId"),
        "throughSeq": source.get("throughSeq"),
        "eventsPrefixSha256": source.get("eventsPrefixSha256"),
    }
    return result


def _assert_usage_aggregates(usage):
    if not isinstance(usage, dict) or usage.get("available") is False:
        return
    recomputed = recompute_usage(usage)
    if canonical_json(recomputed) != canonical_json(usage):
        raise SdlcError(
            "E_METRICS_MISMATCH",
            "usage totals do not match perSession aggregation",
            exit_code=2,
        )


def collect(state_dir, usage_path=None, write=False, check=False):
    state = read_state(state_dir)
    if state.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    cfg = validate_config(load_config(state_dir))
    events = events_mod.read_events(state_dir)
    usage = read_json(usage_path) if usage_path else None
    usage = validate_usage(usage, state)
    current_last = last_workflow_seq(events, state.get("runId"))
    if check:
        source = (state.get("metrics") or {}).get("source")
        if not source or source.get("throughSeq") is None:
            raise SdlcError("E_METRICS_MISSING", "state.metrics.source is missing", exit_code=2)
        through = int(source["throughSeq"])
        if current_last > through:
            raise SdlcError(
                "E_METRICS_STALE",
                "new workflow events exist after metrics throughSeq",
                exit_code=3,
                details={"throughSeq": through, "lastWorkflowSeq": current_last},
                retryable=True,
            )
        actual_usage = usage if usage is not None else (state.get("metrics") or {}).get("usage")
        if isinstance(actual_usage, dict) and actual_usage.get("available") is False:
            actual_usage = None
        prefix = events_prefix_hash(events_mod.raw_lines(state_dir), through)
        computed = collect_metrics(state, events, cfg, through, actual_usage, events_prefix_sha256=prefix)
        _assert_usage_aggregates((state.get("metrics") or {}).get("usage"))
        expected = _comparable(computed)
        actual = _comparable(state.get("metrics") or {})
        if canonical_json(expected) != canonical_json(actual):
            raise SdlcError(
                "E_METRICS_MISMATCH",
                "state.metrics does not match recomputation",
                exit_code=2,
            )
        return {"ok": True, "check": True, "metrics": state.get("metrics")}
    through = current_last
    prefix = events_prefix_hash(events_mod.raw_lines(state_dir), through)
    metrics = collect_metrics(state, events, cfg, through, usage, events_prefix_sha256=prefix)
    if write:
        event = _metrics_event(metrics, state)
        result = commit_metrics(
            state_dir,
            metrics,
            event,
            event["idempotencyKey"],
            expected_revision=state.get("revision"),
            expected_run_id=state.get("runId"),
        )
        return {
            "ok": True,
            "written": True,
            "deduplicated": result.get("deduplicated", False),
            "metrics": result["state"].get("metrics"),
            "event": result.get("event"),
        }
    return {"ok": True, "written": False, "metrics": metrics}
