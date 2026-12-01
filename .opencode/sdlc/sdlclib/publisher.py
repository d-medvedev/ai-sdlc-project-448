import json
import os
import subprocess

from . import events as events_mod
from .errors import SdlcError
from .hashing import projection_hash
from .jsonio import canonical_json, now_iso, sha256_bytes
from .lock import file_lock
from .schema import load_config, validate_config, ensure_no_sensitive
from .state import commit_publication, read_state


def _gh(args):
    binary = os.environ.get("SDLC_GH", "gh")
    proc = subprocess.run([binary, *args], text=True, capture_output=True)
    if proc.returncode != 0:
        raise SdlcError(
            "E_GH",
            proc.stderr.strip() or f"gh {' '.join(args)} failed",
            exit_code=4,
            retryable=True,
        )
    return proc.stdout.strip()


def _issue_search(repo, run_id):
    out = _gh(["issue", "list", "--repo", repo, "--state", "all", "--search", f"{run_id} in:title", "--json", "number,title,url"])
    try:
        return json.loads(out)
    except json.JSONDecodeError:
        raise SdlcError("E_GH_JSON", "invalid gh issue list output", exit_code=4)


def _issue_view(repo, number):
    out = _gh(["issue", "view", str(number), "--repo", repo, "--json", "number,url,body,comments"])
    try:
        return json.loads(out)
    except json.JSONDecodeError:
        raise SdlcError("E_GH_JSON", "invalid gh issue view output", exit_code=4)


def _ensure_issue(state, repo):
    run_id = state["runId"]
    existing = _issue_search(repo, run_id)
    if len(existing) > 1:
        raise SdlcError("E_ISSUE_AMBIGUOUS", "multiple Issues for runId", exit_code=4)
    if existing:
        issue = existing[0]
        ref = state.get("issueRef") or {}
        if ref.get("number") and ref["number"] != issue["number"]:
            raise SdlcError("E_ISSUE_REF_MISMATCH", "issueRef differs from GitHub issue", exit_code=4)
        return issue
    title = f"[{run_id}] SDLC: {state.get('change', state.get('taskSnapshot', {}).get('title', 'change'))}"
    _gh(["issue", "create", "--repo", repo, "--title", title, "--body", "SDLC projection initializing"])
    found = _issue_search(repo, run_id)
    if len(found) != 1:
        raise SdlcError("E_ISSUE_CREATE", "cannot resolve created Issue", exit_code=4)
    return found[0]


def _body_digest(text):
    return sha256_bytes(canonical_json({"body": text}))


def _comment_digest(text):
    return sha256_bytes(canonical_json({"comment": text}))


def _body(state):
    snapshot = state.get("taskSnapshot") or {}
    lines = [
        f"runId: {state.get('runId')}",
        f"stage: {state.get('stage')}",
        f"status: {state.get('status')}",
        f"change: {state.get('change') or snapshot.get('title')}",
        f"branch: {state.get('branch')}",
        f"baseBranch: {state.get('baseBranch')}",
        f"baseSha: {state.get('baseSha')}",
        f"snapshotHash: {snapshot.get('snapshotHash')}",
        f"specHash: {snapshot.get('specHash')}",
        f"testBoundariesHash: {snapshot.get('testBoundariesHash')}",
        f"acceptedCommitSha: {state.get('acceptedCommitSha')}",
        f"finalizeSha: {state.get('finalizeSha')}",
        f"mergeSha: {state.get('mergeSha')}",
        f"prUrl: {(state.get('prRef') or {}).get('url')}",
        f"updatedAt: {state.get('updatedAt')}",
        "local worktree: path not published",
    ]
    pending = state.get("pendingAction")
    if pending:
        question = pending.get("question") or {}
        lines.append(f"openQuestion: {question.get('text')}")
        if question.get("context"):
            lines.append(f"openQuestionContext: {question.get('context')}")
        for option in question.get("options") or []:
            lines.append(f"  - {option.get('id')}: {option.get('label')} ({option.get('consequences')})")
        for ref in question.get("refs") or []:
            lines.append(f"  ref: {ref}")
    text = "\n".join(str(line) for line in lines) + "\n"
    ensure_no_sensitive(text, "issue body")
    digest = _body_digest(text)
    return f"<!-- sdlc:body:{state['runId']}:{digest} -->\n{text}", digest


def _comment(event):
    """Render a checkpoint comment using the publication allowlist.

    F4 keeps the human question/answer content (text, options, consequences,
    references, decision and selected option) in the historical comment, not
    only in the mutable Issue body.
    """
    evidence = event.get("evidence") or {}
    lines = [
        f"stage: {event.get('stage')}",
        f"event: {event.get('event')}",
        f"outcome: {event.get('outcome')}",
    ]
    if evidence.get("questionId") is not None:
        lines.append(f"questionId: {evidence.get('questionId')}")
    if evidence.get("gateKind") is not None:
        lines.append(f"gateKind: {evidence.get('gateKind')}")
    if evidence.get("questionText") is not None:
        lines.append(f"questionText: {evidence.get('questionText')}")
    if evidence.get("context") is not None:
        lines.append(f"context: {evidence.get('context')}")
    for option in evidence.get("options") or []:
        lines.append(
            "option: {id} | {label} | {consequences}".format(
                id=option.get("id"),
                label=option.get("label"),
                consequences=option.get("consequences"),
            )
        )
    for ref in evidence.get("refs") or []:
        lines.append(f"ref: {ref}")
    if evidence.get("decision") is not None:
        lines.append(f"decision: {evidence.get('decision')}")
    if evidence.get("option") is not None:
        lines.append(f"selectedOption: {evidence.get('option')}")
    if evidence.get("optionLabel") is not None:
        lines.append(f"selectedOptionLabel: {evidence.get('optionLabel')}")
    if evidence.get("optionConsequences") is not None:
        lines.append(f"selectedOptionConsequences: {evidence.get('optionConsequences')}")
    rendered = {
        "questionId",
        "gateKind",
        "questionText",
        "context",
        "options",
        "refs",
        "decision",
        "option",
        "optionLabel",
        "optionConsequences",
    }
    remainder = {k: v for k, v in evidence.items() if k not in rendered}
    if remainder:
        lines.append(f"evidence: {json.dumps(remainder, ensure_ascii=False, sort_keys=True)}")
    text = "\n".join(lines) + "\n"
    ensure_no_sensitive(text, "issue comment")
    digest = _comment_digest(text)
    marker = f"<!-- sdlc:checkpoint:{event['eventId']} -->"
    return f"{marker}\n<!-- sdlc:hash:{digest} -->\n{text}", digest


def _correction(event, digest):
    text, _ = _comment(event)
    # Strip the regular marker/hash header and use the correction header.
    parts = text.split("\n")
    body_text = "\n".join(parts[2:])
    marker = f"<!-- sdlc:checkpoint:{event['eventId']}:correction:{digest} -->"
    return f"{marker}\n<!-- sdlc:hash:{digest} -->\n{body_text}"


def _split_body(value):
    first, sep, text = (value or "").partition("\n")
    if not sep or not first.startswith("<!-- sdlc:body:"):
        return None
    return text


def _comment_text(value, event_id):
    text = value or ""
    first, sep, rest = text.partition("\n")
    base = f"<!-- sdlc:checkpoint:{event_id} -->"
    correction = f"<!-- sdlc:checkpoint:{event_id}:correction:"
    if first != base and not first.startswith(correction):
        return None
    if not sep:
        return None
    _hash, sep2, body_text = rest.partition("\n")
    if not sep2:
        return None
    return body_text


def _checkpoint_projection(body_hash, checkpoints):
    ordered = sorted(
        (
            {"eventId": event_id, "publishedHash": record.get("publishedHash")}
            for event_id, record in checkpoints.items()
        ),
        key=lambda item: item["eventId"],
    )
    return sha256_bytes(canonical_json({"bodyHash": body_hash, "checkpoints": ordered}))


def _publish_failure(state_dir, revision, run_id, error):
    try:
        state = read_state(state_dir)
        publication = dict(state.get("publication") or {})
        publication["state"] = "failed"
        publication["retry"] = {
            "lastError": error.code if isinstance(error, SdlcError) else str(error),
            "lastAttemptAt": now_iso(),
        }
        event = {
            "schemaVersion": "1.1",
            "eventId": None,
            "seq": None,
            "timestamp": now_iso(),
            "runId": state.get("runId"),
            "stage": state.get("stage"),
            "eventType": "service",
            "kind": "publish",
            "event": "publish-failed",
            "outcome": "failed",
            "evidence": {"error": publication["retry"]["lastError"]},
            "idempotencyKey": f"publish-failed:{state.get('runId')}:{revision}:{now_iso()}",
            "automatedOpFlag": False,
            "manualOpFlag": False,
        }
        commit_publication(
            state_dir,
            {"publication": publication},
            event,
            event["idempotencyKey"],
            expected_revision=state.get("revision"),
            expected_run_id=state.get("runId"),
        )
    except Exception:
        pass


def sync(state_dir):
    state_dir = os.path.abspath(state_dir)
    with file_lock(state_dir, "publisher"):
        state = read_state(state_dir)
        if not state.get("visibilityAgreedAt"):
            raise SdlcError("E_VISIBILITY_REQUIRED", "visibility agreement is required before publishing", exit_code=3)
        cfg = validate_config(load_config(state_dir))
        repo = (cfg.get("issues") or {}).get("repository")
        if not repo:
            raise SdlcError("E_ISSUES_REPOSITORY", "issues.repository is required", exit_code=5)
        revision = state.get("revision")
        try:
            issue = _ensure_issue(state, repo)
            number = issue["number"]
            view = _issue_view(repo, number)
            comments = view.get("comments") or []
            body_text, body_hash = _body(state)
            current_body_text = _split_body(view.get("body") or "")
            if current_body_text is None or _body_digest(current_body_text) != body_hash:
                _gh(["issue", "edit", str(number), "--repo", repo, "--body", body_text])
                read_back_text = _split_body(_issue_view(repo, number).get("body") or "")
                if read_back_text is None or _body_digest(read_back_text) != body_hash:
                    raise SdlcError("E_READBACK", "body read-back content mismatch", exit_code=4)
            checkpoints = dict((state.get("publication") or {}).get("checkpoints") or {})
            queue = list((state.get("publication") or {}).get("queue") or [])
            all_events = {e.get("eventId"): e for e in events_mod.read_events(state_dir)}
            for item in queue:
                event = all_events.get(item.get("eventId"))
                if not event:
                    raise SdlcError("E_EVENT_MISSING", "publication queue event missing", exit_code=2)
                text, digest = _comment(event)
                event_id = event["eventId"]
                matching = [
                    c for c in comments if _comment_text(c.get("body") or "", event_id) is not None
                ]
                actual_hashes = [
                    _comment_digest(_comment_text(c.get("body") or "", event_id))
                    for c in matching
                ]
                record = checkpoints.get(event_id) or {}
                if digest in actual_hashes:
                    # A previous attempt posted the exact content but lost the
                    # state write; recover without duplicating the comment.
                    checkpoints[event_id] = {
                        "eventId": event_id,
                        "desiredHash": item.get("desiredHash"),
                        "publishedHash": digest,
                        "state": "current",
                        "supersedes": record.get("publishedHash") if record.get("publishedHash") != digest else record.get("supersedes"),
                    }
                    continue
                if matching:
                    _gh(["issue", "comment", str(number), "--repo", repo, "--body", _correction(event, digest)])
                    supersedes = record.get("publishedHash")
                else:
                    _gh(["issue", "comment", str(number), "--repo", repo, "--body", text])
                    supersedes = None
                checkpoints[event_id] = {
                    "eventId": event_id,
                    "desiredHash": item.get("desiredHash"),
                    "publishedHash": digest,
                    "state": "current",
                    "supersedes": supersedes,
                }
            comments_after = _issue_view(repo, number).get("comments") or []
            for event_id, record in checkpoints.items():
                expected = record.get("publishedHash")
                found = False
                for comment in comments_after:
                    body_value = comment.get("body") or ""
                    content = _comment_text(body_value, event_id)
                    if content is not None and _comment_digest(content) == expected:
                        found = True
                        break
                if not found:
                    raise SdlcError(
                        "E_READBACK",
                        f"comment read-back content missing for {event_id}",
                        exit_code=4,
                    )
            publication = {
                "issue": {"number": number, "url": issue.get("url"), "repository": repo},
                "state": "current",
                "bodyHash": body_hash,
                "lastPublishedAt": now_iso(),
                "queue": [],
                "retry": None,
                "checkpoints": checkpoints,
            }
            projection = _checkpoint_projection(body_hash, checkpoints)
            # The publication idempotency key must cover the same projection
            # that ``state apply`` uses to mark publication stale.  Otherwise a
            # change that is not rendered in the Issue body (for example a new
            # checks[] entry) would be deduplicated and publication would stay
            # stale forever, blocking the next stage change (Phase 7 A5/A14).
            state_projection = projection_hash(state)
            # A failed no-op sync (e.g. transient gh error on an already
            # published projection) must be recoverable: include the retry
            # marker so the retry is not deduplicated to the earlier
            # publish-completed event while publication is still failed.
            retry_token = (
                "retrying" if (state.get("publication") or {}).get("retry") else "none"
            )
            event = {
                "schemaVersion": "1.1",
                "eventId": None,
                "seq": None,
                "timestamp": now_iso(),
                "runId": state.get("runId"),
                "stage": state.get("stage"),
                "eventType": "service",
                "kind": "publish",
                "event": "publish-completed",
                "outcome": "ok",
                "evidence": {
                    "issueUrl": issue.get("url"),
                    "bodyHash": body_hash,
                    "checkpoints": len(checkpoints),
                    "checkpointSetSha256": projection,
                },
                # F7: the projection includes the body AND the exact set of
                # published checkpoint hashes, so a new comment is never lost
                # when the body is unchanged.  It also includes the full state
                # projection so non-body changes cannot leave it stale.
                "idempotencyKey": f"publish:{state.get('runId')}:{state_projection}:{projection}:{retry_token}",
                "automatedOpFlag": False,
                "manualOpFlag": False,
            }
            result = commit_publication(
                state_dir,
                {"publication": publication, "issueRef": {"number": number, "url": issue.get("url"), "repository": repo}},
                event,
                event["idempotencyKey"],
                expected_revision=revision,
                expected_run_id=state.get("runId"),
            )
            return {"ok": True, "issue": publication["issue"], "queue": len(queue), "deduplicated": result.get("deduplicated", False)}
        except SdlcError as exc:
            _publish_failure(state_dir, revision, state.get("runId"), exc)
            raise
