import os

from .errors import SdlcError
from .jsonio import read_json
from .lock import file_lock


def require_revision(state, expected_revision):
    current = state.get("revision")
    if expected_revision is not None and current != expected_revision:
        raise SdlcError(
            "E_REVISION_CONFLICT",
            f"state revision changed: expected {expected_revision}, got {current}",
            exit_code=3,
            details={"expected": expected_revision, "current": current},
            retryable=True,
        )
    return current


class PublicationGuard:
    """Phase-1 primitive for Phase 4 publisher serialization.

    Holds the separate publisher lock and checks the state revision. It does not
    hold the state lock and performs no GitHub call. The Phase-4 publisher must
    use this guard so two publishers cannot create duplicate Issue comments.
    """

    def __init__(self, state_dir, expected_revision=None, timeout=2.0):
        self.state_dir = os.path.abspath(state_dir)
        self.expected_revision = expected_revision
        self.timeout = timeout
        self._lock = None

    def __enter__(self):
        self._lock = file_lock(self.state_dir, name="publisher", timeout=self.timeout)
        self._lock.acquire()
        state_path = os.path.join(self.state_dir, "state.json")
        try:
            state = read_json(state_path)
        except SdlcError:
            self._lock.release()
            self._lock = None
            raise
        try:
            require_revision(state, self.expected_revision)
        except SdlcError:
            self._lock.release()
            self._lock = None
            raise
        return state

    def __exit__(self, exc_type, exc, tb):
        if self._lock is not None:
            self._lock.release()
            self._lock = None
        return False
