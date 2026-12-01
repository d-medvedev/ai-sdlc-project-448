class SdlcError(Exception):
    """Deterministic tool error with a stable code and process exit code."""

    def __init__(self, code, message, exit_code=2, details=None, retryable=False):
        super().__init__(message)
        self.code = code
        self.message = message
        self.exit_code = exit_code
        self.details = details or {}
        self.retryable = retryable

    def as_dict(self):
        return {
            "ok": False,
            "code": self.code,
            "message": self.message,
            "details": self.details,
            "retryable": self.retryable,
        }


class SimulatedCrash(Exception):
    """Test-only failpoint; never raised by normal CLI flow."""
