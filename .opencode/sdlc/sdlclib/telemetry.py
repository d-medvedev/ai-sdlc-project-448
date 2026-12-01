import json
import math
import os
import re

from .errors import SdlcError
from .jsonio import append_bytes, canonical_json, now_iso, read_jsonl, sha256_bytes
from .schema import load_config, scan_sensitive
from .state import read_state


DEFAULT_ALLOW = [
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
]
KINDS = {"span", "usage", "error"}
ROLES = {"orchestrator", "planning", "implementation", "review"}
_ID_RE = re.compile(r"^[A-Za-z0-9._:/@+-]{1,200}$")
_MODEL_RE = re.compile(r"^[A-Za-z0-9._:/@+-]{1,200}$")
_KEY_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
SPOOL_DEFAULT = ".sdlc/telemetry/spool.jsonl"
META_FIELDS = {"schemaVersion", "recordedAt", "kind", "dedupeKey"}


class TelemetrySink:
    """Minimal sink interface; NullSink and SpoolSink are the only V1.1 sinks."""

    def emit(self, kind, payload):
        raise NotImplementedError

    def flush(self):
        raise NotImplementedError


class NullSink(TelemetrySink):
    def emit(self, kind, payload):
        return {"emitted": False, "deduplicated": False, "sink": "null"}

    def flush(self):
        return None


class SpoolSink(TelemetrySink):
    def __init__(self, path):
        self.path = os.path.abspath(path)

    def _existing(self):
        records = []
        if not os.path.exists(self.path):
            return records
        for line in read_jsonl(self.path):
            if not line.strip():
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(record, dict):
                records.append(record)
        return records

    def emit(self, kind, payload):
        key = _dedupe_key(kind, payload)
        record = {
            "schemaVersion": 1,
            "recordedAt": now_iso(),
            "kind": kind,
            "dedupeKey": key,
        }
        record.update(payload)
        for existing in self._existing():
            if existing.get("dedupeKey") != key:
                continue
            if _comparable(existing) == _comparable(record):
                return {
                    "emitted": False,
                    "deduplicated": True,
                    "sink": "spool",
                    "dedupeKey": key,
                }
            return {
                "emitted": False,
                "deduplicated": False,
                "conflict": True,
                "sink": "spool",
                "dedupeKey": key,
            }
        append_bytes(self.path, canonical_json(record) + b"\n")
        return {
            "emitted": True,
            "deduplicated": False,
            "sink": "spool",
            "dedupeKey": key,
        }

    def flush(self):
        return None


def _comparable(record):
    return {key: value for key, value in record.items() if key != "recordedAt"}


def _dedupe_key(kind, payload):
    if payload.get("eventId"):
        return f"{kind}:{payload['eventId']}"
    return f"{kind}:sha256:{sha256_bytes(canonical_json(payload))}"


def _allowed(cfg):
    configured = (cfg.get("telemetry") or {}).get("allow")
    if not isinstance(configured, list) or not configured:
        return list(DEFAULT_ALLOW)
    return [field for field in configured if field in DEFAULT_ALLOW]


def _safe_string(value, field, cfg):
    if not isinstance(value, str) or not value or len(value) > 200:
        return None
    if value.startswith(("/", "~", "\\")) or "\\" in value:
        return None
    if scan_sensitive(value):
        return None
    if field == "stage":
        return value if value in cfg.get("stages", []) else None
    if field == "role":
        return value if value in ROLES else None
    if field in {"model", "provider"}:
        return value if _MODEL_RE.fullmatch(value) else None
    return value if _ID_RE.fullmatch(value) else None


def _safe_number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not math.isfinite(value) or value < 0:
        return None
    return value


def _safe_metric(value):
    number = _safe_number(value)
    if number is not None:
        return number
    if not isinstance(value, dict):
        return None
    cleaned = {}
    for key, item in value.items():
        if not isinstance(key, str) or not _KEY_RE.fullmatch(key):
            return None
        number = _safe_number(item)
        if number is None:
            return None
        cleaned[key] = number
    return cleaned


def filter_payload(cfg, payload):
    """Keep only allowlisted, correlated technical fields. Unknown keys are
    dropped rather than copied, so prompts/diffs/source code cannot leak."""
    if not isinstance(payload, dict):
        return {}, ["payload"]
    allowed = _allowed(cfg)
    clean = {}
    dropped = []
    for field in allowed:
        if field not in payload:
            continue
        value = payload[field]
        if field in {"tokens", "cost"}:
            safe = _safe_metric(value)
        elif field == "latencyMs":
            safe = _safe_number(value)
        else:
            safe = _safe_string(value, field, cfg)
        if safe is None:
            dropped.append(field)
        else:
            clean[field] = safe
    for field in payload:
        if field not in allowed:
            dropped.append(str(field))
    return clean, sorted(set(dropped))


def resolve_spool_path(state_dir, cfg):
    configured = (cfg.get("telemetry") or {}).get("spoolPath") or SPOOL_DEFAULT
    if os.path.isabs(configured):
        return os.path.abspath(configured)
    if configured.startswith(".sdlc/") or configured.startswith(".sdlc\\"):
        return os.path.join(os.path.dirname(os.path.abspath(state_dir)), configured)
    return os.path.join(os.path.abspath(state_dir), configured)


def emit(state_dir, kind, payload):
    """Emit one optional telemetry record. Always fail-open: telemetry errors
    are returned as metadata and never block the SDLC workflow."""
    state_dir = os.path.abspath(state_dir)
    result = {"ok": True, "kind": kind, "enabled": False, "emitted": False}
    try:
        if kind not in KINDS:
            result["telemetryError"] = "E_TELEMETRY_KIND"
            return result
        cfg = load_config(state_dir)
        tel = cfg.get("telemetry") or {}
        enabled = tel.get("enabled") is True
        sink_name = tel.get("sink") or "null"
        result["enabled"] = enabled
        result["sink"] = sink_name
        if not enabled or sink_name == "null":
            return result
        if sink_name != "spool":
            result["telemetryError"] = "E_TELEMETRY_SINK"
            return result

        if not isinstance(payload, dict):
            payload = {}
        if "runId" not in payload or "stage" not in payload:
            try:
                state = read_state(state_dir)
            except SdlcError:
                state = {}
            payload = dict(payload)
            payload.setdefault("runId", state.get("runId"))
            payload.setdefault("stage", state.get("stage"))

        clean, dropped = filter_payload(cfg, payload)
        if not clean:
            result["telemetryError"] = "E_TELEMETRY_EMPTY"
            result["dropped"] = dropped
            return result
        path = resolve_spool_path(state_dir, cfg)
        sink = SpoolSink(path)
        emitted = sink.emit(kind, clean)
        result.update(emitted)
        result["dropped"] = dropped
        result["spoolPath"] = os.path.relpath(path, state_dir)
        return result
    except Exception as exc:  # fail-open by contract
        result["telemetryError"] = getattr(exc, "code", type(exc).__name__)
        return result


def validate_spool(state_dir, cfg):
    """TEL-01: the local spool contains only allowlisted fields and no secrets."""
    problems = []
    path = resolve_spool_path(state_dir, cfg)
    if not os.path.exists(path):
        return True, {"records": 0}
    allowed = set(_allowed(cfg))
    records = 0
    try:
        lines = read_jsonl(path)
    except OSError:
        return False, {"problems": ["telemetry spool is unreadable"]}
    for index, line in enumerate(lines, start=1):
        if not line.strip():
            continue
        records += 1
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            problems.append(f"line {index}: invalid JSON")
            continue
        if not isinstance(record, dict):
            problems.append(f"line {index}: not an object")
            continue
        if record.get("kind") not in KINDS:
            problems.append(f"line {index}: invalid kind")
        extra = sorted(set(record) - META_FIELDS - allowed)
        if extra:
            problems.append(f"line {index}: non-allowlisted fields: {', '.join(extra)}")
        for field in allowed.intersection(record):
            value = record.get(field)
            if isinstance(value, str):
                if scan_sensitive(value):
                    problems.append(f"line {index}: sensitive value in {field}")
                if value.startswith(("/", "~", "\\")) or "\\" in value:
                    problems.append(f"line {index}: absolute path in {field}")
            if isinstance(value, dict):
                for key, item in value.items():
                    if isinstance(item, str) and scan_sensitive(item):
                        problems.append(f"line {index}: sensitive value in {field}.{key}")
        if scan_sensitive(canonical_json(record).decode("utf-8")):
            problems.append(f"line {index}: sensitive content")
    return not problems, {"records": records, "problems": problems}
