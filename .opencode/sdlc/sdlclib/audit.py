import copy
import json
import os
import re
import stat

from . import events as events_mod
from .errors import SdlcError
from .hashing import events_prefix_hash
from .jsonio import canonical_json, now_iso, read_json, sha256_bytes, sha256_file, write_json_atomic
from .lock import file_lock
from .schema import load_config, validate_config, validate_state
from .state import latest_accepted, state_path


BUNDLE_SCHEMA_VERSION = 1


def _safe_component(value):
    component = re.sub(r"[^A-Za-z0-9._-]", "_", str(value or "unknown")) or "unknown"
    if not component.strip("."):
        return "unknown"
    return component


def default_bundle_path(state_dir, run_id):
    return os.path.join(
        os.path.abspath(state_dir), "audit", _safe_component(run_id), "bundle.json"
    )


def _within(path, directory):
    """True when ``path`` (resolved) is inside ``directory`` (resolved)."""
    path = os.path.realpath(path)
    directory = os.path.realpath(directory)
    try:
        return os.path.commonpath([path, directory]) == directory
    except ValueError:
        return False


def _protected_paths(state, state_dir):
    """Files that an audit bundle must never overwrite.

    This includes the live state/events/config/lock, everything else under
    ``.sdlc`` (the caller further restricts writes to ``.sdlc/audit``), and the
    original project artifacts referenced by state (spec and review reports).
    """
    state_dir = os.path.abspath(state_dir)
    paths = {
        state_path(state_dir),
        events_mod.events_path(state_dir),
        os.path.join(state_dir, "config.json"),
        os.path.join(state_dir, "state.lock"),
        os.path.join(state_dir, "state.json.tmp"),
    }
    worktree = state.get("worktree")
    snapshot = state.get("taskSnapshot") or {}
    source_ref = (snapshot.get("source") or {}).get("ref")
    if source_ref:
        # source.ref is relative to the controlling checkout, i.e. stateDir/..
        paths.add(os.path.join(os.path.dirname(state_dir), source_ref))
    if worktree:
        refs = []
        if snapshot.get("specRef"):
            refs.append(snapshot["specRef"])
        for review in (state.get("sessions") or {}).get("reviews") or []:
            if review.get("reportRef"):
                refs.append(review["reportRef"])
        for artifact in state.get("artifacts") or []:
            if artifact.get("ref"):
                refs.append(artifact["ref"])
        paths.update(os.path.join(worktree, ref) for ref in refs)
    return {os.path.realpath(path) for path in paths}


def _guard_output_path(state_dir, state, target):
    """F1: ``--out`` may not overwrite state, events, config or source artifacts.

    The check is symlink-aware: the target is resolved with ``realpath`` and
    every protected path is resolved too, so a symlink (or a symlinked parent
    directory) into ``.sdlc`` is rejected.  Existing hardlinks to protected
    files are detected by device/inode comparison.  Writes inside ``.sdlc``
    are only allowed under ``.sdlc/audit``.
    """
    target = os.path.abspath(target)
    target_real = os.path.realpath(target)
    state_dir_real = os.path.realpath(os.path.abspath(state_dir))
    audit_dir_real = os.path.join(state_dir_real, "audit")
    if _within(target_real, state_dir_real) and not _within(target_real, audit_dir_real):
        raise SdlcError(
            "E_BUNDLE_OUT_PROTECTED",
            "audit bundle --out may not write inside .sdlc outside .sdlc/audit",
            exit_code=2,
            details={"reason": "protected-state-directory"},
        )
    protected = _protected_paths(state, state_dir)
    if target_real in protected:
        raise SdlcError(
            "E_BUNDLE_OUT_PROTECTED",
            "audit bundle --out points at state, events, config or a source artifact",
            exit_code=2,
            details={"reason": "protected-file"},
        )
    if os.path.islink(target):
        raise SdlcError(
            "E_BUNDLE_OUT_PROTECTED",
            "audit bundle --out may not be a symlink",
            exit_code=2,
            details={"reason": "symlink"},
        )
    if os.path.exists(target):
        try:
            target_stat = os.stat(target)
        except OSError:
            target_stat = None
        if target_stat is not None:
            if not stat.S_ISREG(target_stat.st_mode):
                raise SdlcError(
                    "E_BUNDLE_OUT_PROTECTED",
                    "audit bundle --out must be a regular file path",
                    exit_code=2,
                    details={"reason": "not-a-regular-file"},
                )
            for protected_path in protected:
                try:
                    protected_stat = os.stat(protected_path)
                except OSError:
                    continue
                if (protected_stat.st_dev, protected_stat.st_ino) == (
                    target_stat.st_dev,
                    target_stat.st_ino,
                ):
                    raise SdlcError(
                        "E_BUNDLE_OUT_PROTECTED",
                        "audit bundle --out is a hardlink to a protected file",
                        exit_code=2,
                        details={"reason": "hardlink"},
                    )
            # F2: a bundle is evidence for its own run.  A different run must
            # not be able to overwrite it through --out.
            try:
                with open(target, "r", encoding="utf-8") as fh:
                    existing = json.load(fh)
            except (OSError, UnicodeDecodeError, json.JSONDecodeError):
                existing = None
            if (
                isinstance(existing, dict)
                and existing.get("schemaVersion") == BUNDLE_SCHEMA_VERSION
                and existing.get("runId") != state.get("runId")
            ):
                raise SdlcError(
                    "E_BUNDLE_OUT_PROTECTED",
                    "audit bundle --out would overwrite another run's bundle",
                    exit_code=2,
                    details={"reason": "other-run-bundle"},
                )


def _read_files(state_dir):
    state_file = state_path(state_dir)
    events_file = events_mod.events_path(state_dir)
    if not os.path.exists(state_file):
        raise SdlcError("E_STATE_MISSING", "state not found for audit bundle", exit_code=5)
    with open(state_file, "rb") as fh:
        state_bytes = fh.read()
    if os.path.exists(events_file):
        with open(events_file, "rb") as fh:
            events_bytes = fh.read()
    else:
        events_bytes = b""
    return state_bytes, events_bytes


def _read_raw(state_dir):
    with file_lock(state_dir, "state"):
        return _read_files(state_dir)


def _load_state(state_bytes):
    try:
        state = json.loads(state_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SdlcError("E_STATE_INVALID", f"invalid state JSON: {exc}", exit_code=2)
    if not isinstance(state, dict):
        raise SdlcError("E_STATE_INVALID", "state must be an object", exit_code=2)
    if state.get("schemaVersion") != 2:
        raise SdlcError("E_LEGACY_READ_ONLY", "v1 state is read-only", exit_code=2)
    return state


def _event_lines(events_bytes):
    try:
        return events_bytes.decode("utf-8").splitlines()
    except UnicodeDecodeError as exc:
        raise SdlcError("E_EVENTS_CORRUPT", f"events are not UTF-8: {exc}", exit_code=2)


def _reviews_with_reports(state):
    worktree = state.get("worktree")
    reviews = copy.deepcopy((state.get("sessions") or {}).get("reviews") or [])
    for review in reviews:
        ref = review.get("reportRef")
        if not ref:
            continue
        if not worktree:
            raise SdlcError("E_BUNDLE_REPORT_MISSING", "worktree is missing", exit_code=2)
        path = os.path.join(worktree, ref)
        if not os.path.exists(path):
            raise SdlcError(
                "E_BUNDLE_REPORT_MISSING",
                f"review report is missing: {ref}",
                exit_code=2,
                details={"reportRef": ref},
            )
        with open(path, "rb") as fh:
            raw = fh.read()
        digest = sha256_bytes(raw)
        if review.get("reportHash") and digest != review.get("reportHash"):
            raise SdlcError(
                "E_BUNDLE_REPORT_HASH",
                f"review report hash mismatch: {ref}",
                exit_code=2,
                details={"reportRef": ref},
            )
        try:
            content = raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise SdlcError(
                "E_BUNDLE_REPORT_ENCODING",
                f"review report is not UTF-8: {ref}: {exc}",
                exit_code=2,
            )
        review["report"] = {
            "ref": ref,
            "sha256": digest,
            "bytes": len(raw),
            "content": content,
        }
    return reviews


def _payload(state, state_bytes, events_bytes, raw_lines):
    events = events_mod.parse_events(raw_lines)
    events_mod.validate_event_list(events)
    through_seq = events_mod.last_seq(events)
    snapshot = state.get("taskSnapshot") or {}
    return {
        "schemaVersion": BUNDLE_SCHEMA_VERSION,
        "runId": state.get("runId"),
        "generatedAt": now_iso(),
        "throughSeq": through_seq,
        "state": {
            "revision": state.get("revision"),
            "sha256": sha256_bytes(state_bytes),
            "stage": state.get("stage"),
            "status": state.get("status"),
            "lastCompletedStage": state.get("lastCompletedStage"),
            "updatedAt": state.get("updatedAt"),
            # F2: an immutable copy so later runs cannot make an earlier
            # bundle unverifiable. The copy is covered by payloadSha256.
            "snapshot": state_bytes.decode("utf-8"),
        },
        "events": {
            "count": len(raw_lines),
            "sha256": sha256_bytes(events_bytes),
            "prefixSha256Through": events_prefix_hash(raw_lines, through_seq),
            # F2: immutable copy of the whole append-only event log.
            "snapshot": events_bytes.decode("utf-8"),
        },
        "hashes": {
            "snapshotHash": snapshot.get("snapshotHash"),
            "specHash": snapshot.get("specHash"),
            "testBoundariesHash": snapshot.get("testBoundariesHash"),
            "acceptedCommitSha": latest_accepted(state),
            "finalizeSha": state.get("finalizeSha"),
            "mergeSha": state.get("mergeSha"),
        },
        "reviews": _reviews_with_reports(state),
        "findings": copy.deepcopy(state.get("findings") or []),
        "checks": copy.deepcopy(state.get("checks") or []),
        "approvals": copy.deepcopy(state.get("approvals") or []),
        "publication": copy.deepcopy(state.get("publication") or {}),
        "artifacts": copy.deepcopy(state.get("artifacts") or []),
        "metrics": copy.deepcopy(state.get("metrics") or {}),
    }


def bundle(state_dir, out=None, _after_snapshot=None):
    """Write a final, portable evidence snapshot.

    The bundle is not referenced by state or events. Its own hash excludes
    ``payloadSha256`` so there is no self-reference. ``state.sha256`` and
    ``events.sha256`` are hashes of the files at generation time.
    """
    state_dir = os.path.abspath(state_dir)
    state_bytes, events_bytes = _read_raw(state_dir)
    if _after_snapshot is not None:
        _after_snapshot()

    state = _load_state(state_bytes)
    if state.get("journal") is not None:
        raise SdlcError(
            "E_PENDING_JOURNAL",
            "state journal is not empty; run state validate --repair-safe",
            exit_code=2,
        )
    cfg = validate_config(load_config(state_dir))
    validate_state(state, cfg)
    raw_lines = _event_lines(events_bytes)
    payload = _payload(state, state_bytes, events_bytes, raw_lines)
    payload_sha256 = sha256_bytes(canonical_json(payload))
    bundle_obj = copy.deepcopy(payload)
    bundle_obj["payloadSha256"] = payload_sha256

    target = os.path.abspath(out) if out else default_bundle_path(state_dir, state.get("runId"))
    _guard_output_path(state_dir, state, target)
    candidate = f"{target}.{os.getpid()}.candidate"
    try:
        write_json_atomic(candidate, bundle_obj)
        with file_lock(state_dir, "state"):
            current_state_bytes, current_events_bytes = _read_files(state_dir)
            if current_state_bytes != state_bytes or current_events_bytes != events_bytes:
                raise SdlcError(
                    "E_BUNDLE_RACE",
                    "state or events changed while the audit bundle was generated",
                    exit_code=3,
                    retryable=True,
                )
            os.makedirs(os.path.dirname(target), exist_ok=True)
            os.replace(candidate, target)
            try:
                dir_fd = os.open(os.path.dirname(target), os.O_RDONLY)
                try:
                    os.fsync(dir_fd)
                finally:
                    os.close(dir_fd)
            except OSError:
                pass
    finally:
        if os.path.exists(candidate):
            os.unlink(candidate)

    return {
        "ok": True,
        "runId": state.get("runId"),
        "throughSeq": payload["throughSeq"],
        "stateSha256": payload["state"]["sha256"],
        "eventsSha256": payload["events"]["sha256"],
        "payloadSha256": payload_sha256,
        "reviews": len(payload["reviews"]),
        "path": target,
        "stateEventsMutated": False,
    }


def _strip_report(review):
    return {key: value for key, value in review.items() if key != "report"}


def _event_snapshot(text):
    raw_lines = text.splitlines()
    events = events_mod.parse_events(raw_lines)
    events_mod.validate_event_list(events)
    return raw_lines, events


def _bundle_snapshot(bundle_obj):
    """Return (state_text, events_text) for bundles that embed F2 copies."""
    bundle_state = bundle_obj.get("state") or {}
    bundle_events = bundle_obj.get("events") or {}
    state_text = bundle_state.get("snapshot")
    events_text = bundle_events.get("snapshot")
    if not isinstance(state_text, str) or not isinstance(events_text, str):
        return None
    return state_text, events_text


def verify_bundle(state_dir, path):
    """Verify a bundle against its immutable snapshot and, when the run is
    still current, against the live state/events.

    Bundles created from Phase 7 on embed the exact state/events bytes (F2).
    Such a bundle stays verifiable after a later run replaces ``state.json``:
    ``historical`` is true and ``stale`` is false.  A bundle generated for the
    current run is additionally compared to the live files; any subsequent
    write marks it stale.  Older bundles without snapshots remain verifiable
    against the live files only.
    """
    state_dir = os.path.abspath(state_dir)
    problems = []
    stale = False
    historical = False
    bundle_path_abs = os.path.abspath(path)
    try:
        bundle_obj = read_json(bundle_path_abs)
    except SdlcError as exc:
        return {
            "ok": False,
            "stale": False,
            "historical": False,
            "problems": [f"bundle unavailable: {exc.code}"],
            "bundlePath": bundle_path_abs,
        }
    if not isinstance(bundle_obj, dict) or bundle_obj.get("schemaVersion") != BUNDLE_SCHEMA_VERSION:
        return {
            "ok": False,
            "stale": False,
            "historical": False,
            "problems": ["bundle schemaVersion is invalid"],
            "bundlePath": bundle_path_abs,
        }

    payload = {key: value for key, value in bundle_obj.items() if key != "payloadSha256"}
    payload_sha256 = sha256_bytes(canonical_json(payload))
    if payload_sha256 != bundle_obj.get("payloadSha256"):
        problems.append("payloadSha256 mismatch")

    current_state_bytes = None
    current_events_bytes = None
    current_state = None
    try:
        current_state_bytes, current_events_bytes = _read_raw(state_dir)
        current_state = _load_state(current_state_bytes)
    except SdlcError:
        current_state_bytes = None
        current_events_bytes = None
        current_state = None

    bundle_state = bundle_obj.get("state") or {}
    bundle_events = bundle_obj.get("events") or {}
    embedded = _bundle_snapshot(bundle_obj)
    same_run_current = bool(
        current_state is not None
        and current_state.get("runId") == bundle_obj.get("runId")
    )

    if embedded is not None:
        state_text, events_text = embedded
        ref_state_bytes = state_text.encode("utf-8")
        ref_events_bytes = events_text.encode("utf-8")
        if sha256_bytes(ref_state_bytes) != bundle_state.get("sha256"):
            problems.append("embedded state snapshot does not match state.sha256")
        if sha256_bytes(ref_events_bytes) != bundle_events.get("sha256"):
            problems.append("embedded event snapshot does not match events.sha256")
        try:
            ref_state = json.loads(state_text)
            if not isinstance(ref_state, dict):
                raise ValueError("state snapshot is not an object")
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
            problems.append(f"embedded state snapshot is invalid: {exc}")
            ref_state = {}
            ref_raw_lines = []
            ref_events = []
        else:
            try:
                ref_raw_lines, ref_events = _event_snapshot(events_text)
            except SdlcError as exc:
                problems.append(f"embedded event snapshot is invalid: {exc.code}")
                ref_raw_lines = []
                ref_events = []
        verified_against = "bundle-snapshot"
        if not same_run_current:
            historical = True
        else:
            if current_state_bytes != ref_state_bytes:
                stale = True
                problems.append("current state differs from the final snapshot")
            if current_events_bytes != ref_events_bytes:
                stale = True
                problems.append("current event log differs from the final snapshot")
    else:
        if current_state_bytes is None:
            return {
                "ok": False,
                "stale": False,
                "historical": False,
                "problems": problems + ["state unavailable: bundle has no embedded snapshot"],
                "bundlePath": bundle_path_abs,
            }
        ref_state_bytes = current_state_bytes
        ref_events_bytes = current_events_bytes
        ref_state = current_state
        try:
            ref_raw_lines, ref_events = _event_snapshot(ref_events_bytes.decode("utf-8"))
        except (SdlcError, UnicodeDecodeError) as exc:
            return {
                "ok": False,
                "stale": True,
                "historical": False,
                "problems": problems
                + [f"events unavailable: {getattr(exc, 'code', type(exc).__name__)}"],
                "bundlePath": bundle_path_abs,
            }
        verified_against = "current-state"

    snapshot = ref_state.get("taskSnapshot") or {}
    if bundle_obj.get("runId") != ref_state.get("runId"):
        problems.append("runId does not match the snapshot")
    ref_through = events_mod.last_seq(ref_events)
    if bundle_obj.get("throughSeq") != ref_through:
        problems.append("throughSeq does not match the snapshot event log")
    if bundle_state.get("sha256") != sha256_bytes(ref_state_bytes):
        problems.append("state.sha256 does not match the snapshot")
    if bundle_state.get("revision") != ref_state.get("revision"):
        problems.append("state.revision does not match the snapshot")
    if bundle_events.get("sha256") != sha256_bytes(ref_events_bytes):
        problems.append("events.sha256 does not match the snapshot")
    if bundle_events.get("count") != len(ref_raw_lines):
        problems.append("events.count does not match the snapshot")
    try:
        ref_prefix = events_prefix_hash(ref_raw_lines, bundle_obj.get("throughSeq") or 0)
    except (SdlcError, TypeError, ValueError) as exc:
        problems.append(
            f"events.prefixSha256Through invalid: {getattr(exc, 'code', type(exc).__name__)}"
        )
        ref_prefix = None
    if bundle_events.get("prefixSha256Through") != ref_prefix:
        problems.append("events.prefixSha256Through mismatch")

    if same_run_current:
        current_raw_lines, current_events = _event_snapshot(
            current_events_bytes.decode("utf-8")
        )
        current_through = events_mod.last_seq(current_events)
        if bundle_obj.get("throughSeq") != current_through:
            stale = True
            problems.append("throughSeq does not match the current event log")
        if bundle_state.get("sha256") != sha256_bytes(current_state_bytes):
            stale = True
            problems.append("state.sha256 does not match the current state file")
        if bundle_state.get("revision") != current_state.get("revision"):
            stale = True
            problems.append("state.revision does not match the current state")
        if bundle_events.get("sha256") != sha256_bytes(current_events_bytes):
            stale = True
            problems.append("events.sha256 does not match the current event log")
        if bundle_events.get("count") != len(current_raw_lines):
            stale = True
            problems.append("events.count does not match the current event log")

    expected_hashes = {
        "snapshotHash": snapshot.get("snapshotHash"),
        "specHash": snapshot.get("specHash"),
        "testBoundariesHash": snapshot.get("testBoundariesHash"),
        "acceptedCommitSha": latest_accepted(ref_state),
        "finalizeSha": ref_state.get("finalizeSha"),
        "mergeSha": ref_state.get("mergeSha"),
    }
    if canonical_json(bundle_obj.get("hashes") or {}) != canonical_json(expected_hashes):
        problems.append("hashes do not match the snapshot")

    for key, expected in (
        ("findings", ref_state.get("findings") or []),
        ("checks", ref_state.get("checks") or []),
        ("approvals", ref_state.get("approvals") or []),
        ("publication", ref_state.get("publication") or {}),
        ("artifacts", ref_state.get("artifacts") or []),
        ("metrics", ref_state.get("metrics") or {}),
    ):
        if canonical_json(bundle_obj.get(key)) != canonical_json(expected):
            problems.append(f"{key} do not match the snapshot")

    expected_reviews = (ref_state.get("sessions") or {}).get("reviews") or []
    actual_reviews = [_strip_report(r) for r in (bundle_obj.get("reviews") or [])]
    if canonical_json(actual_reviews) != canonical_json(expected_reviews):
        problems.append("reviews do not match the snapshot")

    worktree = ref_state.get("worktree") if same_run_current else None
    for review in bundle_obj.get("reviews") or []:
        report = review.get("report")
        if not isinstance(report, dict):
            problems.append(f"review report is not embedded: {review.get('reportRef')}")
            continue
        content = report.get("content")
        digest = report.get("sha256")
        if not isinstance(content, str):
            problems.append(f"review report content is invalid: {review.get('reportRef')}")
            continue
        if sha256_bytes(content.encode("utf-8")) != digest:
            problems.append(f"review report content hash mismatch: {review.get('reportRef')}")
        if digest != review.get("reportHash"):
            problems.append(f"review reportHash mismatch: {review.get('reportRef')}")
        ref = review.get("reportRef")
        if worktree and ref:
            path_on_disk = os.path.join(worktree, ref)
            if os.path.exists(path_on_disk):
                try:
                    on_disk = sha256_file(path_on_disk)
                except OSError:
                    problems.append(f"review report is unreadable: {ref}")
                else:
                    if on_disk != digest:
                        problems.append(f"review report changed on disk: {ref}")

    return {
        "ok": not problems,
        "stale": stale,
        "historical": historical,
        "verifiedAgainst": verified_against,
        "problems": problems,
        "throughSeq": bundle_obj.get("throughSeq"),
        "payloadSha256": bundle_obj.get("payloadSha256"),
        "bundlePath": bundle_path_abs,
    }
