import os

from .errors import SdlcError
from .jsonio import canonical_json, now_iso
from .schema import load_config, validate_config
from .state import commit_review_authorization, read_state


def _review_count(state, kind):
    return sum(
        1
        for review in (state.get("sessions") or {}).get("reviews") or []
        if review.get("reviewKind") == kind
    )


def _auth_event(state, auth):
    return {
        "schemaVersion": "1.1",
        "eventId": None,
        "seq": None,
        "timestamp": now_iso(),
        "runId": state.get("runId"),
        "stage": state.get("stage"),
        "eventType": "service",
        "kind": "limit",
        "event": "review-authorized",
        "outcome": "ok",
        "evidence": {
            "authorizationId": auth["id"],
            "reviewKind": auth["kind"],
            "attempt": auth["attempt"],
            "repeat": auth["repeat"],
            "counterAtIssue": auth["counterAtIssue"],
        },
        "idempotencyKey": f"review-auth:{auth['kind']}:{auth['attempt']}:{auth['issuedRevision']}",
        "automatedOpFlag": False,
        "manualOpFlag": False,
    }


def authorize(state_dir, kind):
    if kind not in {"spec", "code"}:
        raise SdlcError("E_REVIEW_KIND", "kind must be spec or code", exit_code=2)
    state_dir = os.path.abspath(state_dir)
    state = read_state(state_dir)
    if state.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    cfg = validate_config(load_config(state_dir))
    total = _review_count(state, kind)
    next_attempt = total + 1
    repeats_used = max(0, total - 1)
    active = state.get("reviewAuthorization")
    if active and not active.get("consumed") and active.get("issuedRevision") == state.get("revision"):
        if active.get("kind") == kind and active.get("attempt") == next_attempt:
            return {"ok": True, "authorization": active, "deduplicated": True}
        raise SdlcError("E_AUTH_PENDING", "another review authorization is active", exit_code=3)
    max_repeats = int(cfg.get(f"max{'Spec' if kind == 'spec' else 'Code'}ReReviews", 2))
    if next_attempt > 1 and repeats_used >= max_repeats:
        raise SdlcError(
            "E_REVIEW_LIMIT",
            f"{kind} review limit reached",
            exit_code=3,
            details={
                "kind": kind,
                "repeatsUsed": repeats_used,
                "max": max_repeats,
                "nextAttempt": next_attempt,
                "requiresHuman": True,
            },
        )
    auth = {
        "id": f"auth:{state.get('runId')}:{kind}:{next_attempt}",
        "kind": kind,
        "attempt": next_attempt,
        "repeat": next_attempt > 1,
        "counterAtIssue": repeats_used,
        "issuedAt": now_iso(),
        "issuedRevision": state.get("revision") + 1,
        "consumed": False,
    }
    event = _auth_event(state, auth)
    result = commit_review_authorization(
        state_dir,
        auth,
        event,
        event["idempotencyKey"],
        expected_revision=state.get("revision"),
        expected_run_id=state.get("runId"),
    )
    return {
        "ok": True,
        "authorization": auth,
        "deduplicated": result.get("deduplicated", False),
    }
