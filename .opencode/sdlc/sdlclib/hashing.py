import hashlib

from .jsonio import canonical_json, sha256_bytes
from .errors import SdlcError


HASH_ALG = "v1"


def snapshot_payload(snapshot):
    return {
        "source": snapshot["source"],
        "id": snapshot["id"],
        "title": snapshot["title"],
        "description": snapshot["description"],
        "acceptanceCriteria": snapshot["acceptanceCriteria"],
    }


def snapshot_hash(snapshot):
    return sha256_bytes(canonical_json(snapshot_payload(snapshot)))


def spec_text_hash(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def test_boundaries_hash(boundaries):
    return sha256_bytes(
        canonical_json(
            {
                "testBoundaries": sorted(boundaries),
                "formatVersion": HASH_ALG,
            }
        )
    )


def spec_hash(spec_ref, spec_text_hash_value, boundaries):
    return sha256_bytes(
        canonical_json(
            {
                "specRef": spec_ref,
                "specTextHash": spec_text_hash_value,
                "testBoundaries": sorted(boundaries),
                "formatVersion": HASH_ALG,
            }
        )
    )


def projection_payload(state):
    return {
        "stage": state.get("stage"),
        "status": state.get("status"),
        "lastCompletedStage": state.get("lastCompletedStage"),
        "baseBranch": state.get("baseBranch"),
        "baseSha": state.get("baseSha"),
        "branch": state.get("branch"),
        "snapshotHash": (state.get("taskSnapshot") or {}).get("snapshotHash"),
        "specHash": (state.get("taskSnapshot") or {}).get("specHash"),
        "testBoundariesHash": (state.get("taskSnapshot") or {}).get("testBoundariesHash"),
        "acceptedCommitSha": state.get("acceptedCommitSha"),
        "finalizeSha": state.get("finalizeSha"),
        "mergeSha": state.get("mergeSha"),
        "prRef": state.get("prRef"),
        "pendingAction": state.get("pendingAction"),
        "checksManifest": state.get("checksManifest"),
        "checks": state.get("checks"),
    }


def projection_hash(state):
    return sha256_bytes(canonical_json(projection_payload(state)))


def events_prefix_hash(lines, through_seq):
    if through_seq < 0:
        raise SdlcError("E_THROUGH_SEQ", "throughSeq must be >= 0", exit_code=2)
    if through_seq > len(lines):
        raise SdlcError(
            "E_THROUGH_SEQ",
            f"throughSeq {through_seq} exceeds event count {len(lines)}",
            exit_code=2,
        )
    payload = b"".join(line.encode("utf-8") + b"\n" for line in lines[:through_seq])
    return sha256_bytes(payload)
