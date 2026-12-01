import json
import os

from .errors import SdlcError
from .hashing import events_prefix_hash
from .jsonio import append_bytes, canonical_json, read_jsonl
from .schema import validate_event


def events_path(state_dir):
    return os.path.join(os.path.abspath(state_dir), "events.jsonl")


def event_id(run_id, seq):
    return f"{run_id}-{seq:06d}"


def normalize_event(raw, line_no):
    if not isinstance(raw, dict):
        raise SdlcError("E_EVENTS_CORRUPT", f"event line {line_no} is not an object", exit_code=2)
    event = dict(raw)
    legacy = "schemaVersion" not in event or event.get("schemaVersion") == "1.0"
    if legacy:
        event.setdefault("schemaVersion", "1.0")
        event.setdefault("seq", line_no)
        event.setdefault("eventId", f"legacy:{line_no:06d}")
        event.setdefault("kind", "legacy-human" if event.get("eventType") == "human" else None)
    event["_line"] = line_no
    event["_legacy"] = legacy
    return event


def read_events(state_dir):
    return parse_events(read_jsonl(events_path(state_dir)))


def parse_events(lines):
    events = []
    for index, line in enumerate(lines, start=1):
        if not line.strip():
            raise SdlcError("E_EVENTS_CORRUPT", f"blank event line {index}", exit_code=2)
        try:
            raw = json.loads(line)
        except json.JSONDecodeError as exc:
            raise SdlcError(
                "E_EVENTS_CORRUPT", f"invalid event JSON at line {index}: {exc}", exit_code=2
            )
        events.append(normalize_event(raw, index))
    return events


def raw_lines(state_dir):
    return read_jsonl(events_path(state_dir))


def validate_events(state_dir, run_id=None):
    return validate_event_list(read_events(state_dir))


def validate_event_list(events):
    seen_ids = set()
    seen_keys = set()
    for event in events:
        if event["_legacy"]:
            continue
        validate_event(event)
        if event["seq"] != event["_line"]:
            raise SdlcError(
                "E_EVENTS_SEQ",
                f"event seq {event['seq']} does not match line {event['_line']}",
                exit_code=2,
            )
        if event["eventId"] in seen_ids:
            raise SdlcError("E_EVENTS_DUP_ID", f"duplicate eventId {event['eventId']}", exit_code=2)
        seen_ids.add(event["eventId"])
        key = event.get("idempotencyKey")
        if key:
            scoped_key = (event.get("runId"), key)
            if scoped_key in seen_keys:
                raise SdlcError(
                    "E_EVENTS_DUP_KEY",
                    f"duplicate idempotencyKey {key} in run {event.get('runId')}",
                    exit_code=2,
                )
            seen_keys.add(scoped_key)
    return events


def find_by_idempotency(events, key, run_id=None):
    if not key:
        return None
    for event in events:
        if event.get("idempotencyKey") != key:
            continue
        if run_id is not None and event.get("runId") != run_id:
            continue
        return event
    return None


def last_seq(events):
    if not events:
        return 0
    return max(int(event.get("seq", event["_line"])) for event in events)


def append_event(state_dir, event):
    data = canonical_json(event) + b"\n"
    append_bytes(events_path(state_dir), data)


def append_event_once(state_dir, event):
    """Idempotent service-event append. Metrics/evidence use this to avoid an
    endless stream of duplicate service events on repeated calculation."""
    key = event.get("idempotencyKey")
    if key:
        existing = find_by_idempotency(read_events(state_dir), key, run_id=event.get("runId"))
        if existing:
            same = (
                existing.get("event") == event.get("event")
                and existing.get("outcome") == event.get("outcome")
                and existing.get("evidence") == event.get("evidence")
            )
            if not same:
                raise SdlcError(
                    "E_IDEMPOTENCY_CONFLICT",
                    "idempotency key already used for a different service event",
                    exit_code=2,
                )
            return event_for_result(existing), False
    append_event(state_dir, event)
    return event, True



def prefix_hash(state_dir, through_seq):
    return events_prefix_hash(raw_lines(state_dir), through_seq)


def event_for_result(event, state_dir=None):
    """Strip private fields before writing."""
    return {k: v for k, v in event.items() if not k.startswith("_")}
