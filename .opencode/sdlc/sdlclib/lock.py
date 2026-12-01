import errno
import fcntl
import os
import time

from .errors import SdlcError

LOCK_FILES = {
    "state": "state.lock",
    "publisher": "publisher.lock",
}


class FileLock:
    """Non-blocking POSIX flock with a small timeout.

    The lock file is intentionally left on disk; flock ownership is released by
    the OS when the process exits. The file itself is diagnostic only.
    """

    def __init__(self, state_dir, name="state", timeout=2.0):
        if name not in LOCK_FILES:
            raise SdlcError("E_LOCK_NAME", f"unknown lock: {name}", exit_code=5)
        self.state_dir = os.path.abspath(state_dir)
        self.name = name
        self.timeout = timeout
        self.path = os.path.join(self.state_dir, LOCK_FILES[name])
        self._fd = None

    def acquire(self):
        os.makedirs(self.state_dir, exist_ok=True)
        fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        deadline = time.monotonic() + max(0.0, self.timeout)
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                self._fd = fd
                return self
            except OSError as exc:
                if exc.errno not in (errno.EACCES, errno.EAGAIN):
                    os.close(fd)
                    raise
                if time.monotonic() >= deadline:
                    os.close(fd)
                    raise SdlcError(
                        "E_BUSY",
                        f"{self.name} lock is busy",
                        exit_code=3,
                        details={"lock": self.name},
                        retryable=True,
                    )
                time.sleep(0.05)

    def release(self):
        if self._fd is not None:
            try:
                fcntl.flock(self._fd, fcntl.LOCK_UN)
            finally:
                os.close(self._fd)
                self._fd = None

    def __enter__(self):
        return self.acquire()

    def __exit__(self, exc_type, exc, tb):
        self.release()
        return False


def file_lock(state_dir, name="state", timeout=2.0):
    return FileLock(state_dir, name=name, timeout=timeout)
