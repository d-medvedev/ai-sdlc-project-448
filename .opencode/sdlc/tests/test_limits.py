import unittest

from sdlclib.errors import SdlcError
from sdlclib.state import apply_op, read_state
from tests.support import temp_env


class ReviewLimitTests(unittest.TestCase):
    def setUp(self):
        self.env = temp_env()
        self.env.init()
        self.report = self.env.write_report()

    def _review_op(self, auth, attempt=1):
        return {
            "op": "record_session",
            "role": "review",
            "reviewKind": "code",
            "attempt": attempt,
            "sessionId": f"ses_review_{attempt}",
            "shaAtReview": "d" * 40,
            "reportRef": self.report,
            "verdict": "changes-required",
            "authorizationId": auth["id"],
        }

    def test_review_requires_authorization_and_honors_limit(self):
        with self.assertRaises(SdlcError) as ctx:
            apply_op(str(self.env.state_dir), self._review_op({"id": "none"}), 1, "review:none")
        self.assertEqual(ctx.exception.code, "E_REVIEW_NOT_AUTHORIZED")
        for attempt in (1, 2, 3):
            auth = self.env.authorize_review("code")
            revision = read_state(str(self.env.state_dir))["revision"]
            apply_op(str(self.env.state_dir), self._review_op(auth, attempt), revision, f"review:{attempt}")
        state = read_state(str(self.env.state_dir))
        self.assertEqual(state["codeReReviews"], 2)
        with self.assertRaises(SdlcError) as ctx:
            self.env.authorize_review("code")
        self.assertEqual(ctx.exception.code, "E_REVIEW_LIMIT")
        self.assertTrue(ctx.exception.details["requiresHuman"])

    def test_stale_authorization_is_reissued_without_resetting_limits(self):
        first = self.env.authorize_review("code")
        apply_op(
            str(self.env.state_dir),
            {"op": "set_stage", "stage": "plan", "status": "running"},
            read_state(str(self.env.state_dir))["revision"],
            "stage:reissue",
        )
        second = self.env.authorize_review("code")
        self.assertNotEqual(first["issuedRevision"], second["issuedRevision"])
        revision = read_state(str(self.env.state_dir))["revision"]
        apply_op(str(self.env.state_dir), self._review_op(second, 1), revision, "review:reissue")
        state = read_state(str(self.env.state_dir))
        self.assertEqual(state["codeReReviews"], 0)
        self.assertEqual(len(state["sessions"]["reviews"]), 1)

    def test_authorization_is_stale_after_state_change(self):
        auth = self.env.authorize_review("code")
        apply_op(
            str(self.env.state_dir),
            {"op": "set_stage", "stage": "plan", "status": "running"},
            read_state(str(self.env.state_dir))["revision"],
            "stage:stale-auth",
        )
        with self.assertRaises(SdlcError) as ctx:
            apply_op(str(self.env.state_dir), self._review_op(auth), read_state(str(self.env.state_dir))["revision"], "review:stale")
        self.assertEqual(ctx.exception.code, "E_AUTH_STALE")


if __name__ == "__main__":
    unittest.main()
