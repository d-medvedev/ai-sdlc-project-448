import unittest

from sdlclib.errors import SdlcError
from sdlclib.lock import FileLock, file_lock
from sdlclib.publisher_guard import PublicationGuard
from tests.support import temp_env


class LockTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init()

    def test_state_lock_is_exclusive(self):
        first = file_lock(str(self.env.state_dir), "state", timeout=0.1)
        first.acquire()
        try:
            second = file_lock(str(self.env.state_dir), "state", timeout=0.1)
            with self.assertRaises(SdlcError) as ctx:
                second.acquire()
            self.assertEqual(ctx.exception.code, "E_BUSY")
        finally:
            first.release()

    def test_publisher_lock_is_separate_from_state_lock(self):
        state_lock = file_lock(str(self.env.state_dir), "state", timeout=0.1)
        state_lock.acquire()
        try:
            publisher_lock = file_lock(str(self.env.state_dir), "publisher", timeout=0.1)
            publisher_lock.acquire()
            publisher_lock.release()
        finally:
            state_lock.release()

    def test_publisher_lock_is_exclusive(self):
        first = file_lock(str(self.env.state_dir), "publisher", timeout=0.1)
        first.acquire()
        try:
            second = file_lock(str(self.env.state_dir), "publisher", timeout=0.1)
            with self.assertRaises(SdlcError) as ctx:
                second.acquire()
            self.assertEqual(ctx.exception.code, "E_BUSY")
        finally:
            first.release()

    def test_publication_guard_checks_revision_and_releases_publisher_lock(self):
        with PublicationGuard(str(self.env.state_dir), expected_revision=1) as state:
            self.assertEqual(state["revision"], 1)
            # The guard holds publisher, not state; state lock must remain free.
            probe = file_lock(str(self.env.state_dir), "state", timeout=0.1)
            probe.acquire()
            probe.release()
        with self.assertRaises(SdlcError) as ctx:
            with PublicationGuard(str(self.env.state_dir), expected_revision=99):
                pass
        self.assertEqual(ctx.exception.code, "E_REVISION_CONFLICT")
        # Failed guard must not leave publisher lock held.
        probe = file_lock(str(self.env.state_dir), "publisher", timeout=0.1)
        probe.acquire()
        probe.release()

    def test_lock_released_after_context_exception(self):
        with self.assertRaises(RuntimeError):
            with file_lock(str(self.env.state_dir), "state", timeout=0.1):
                raise RuntimeError("boom")
        probe = file_lock(str(self.env.state_dir), "state", timeout=0.1)
        probe.acquire()
        probe.release()


if __name__ == "__main__":
    unittest.main()
