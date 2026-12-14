class AppError(Exception):
    """User-facing error (message is shown to the user as-is)."""
    status_code = 400

    def __init__(self, message: str, status_code: int | None = None):
        super().__init__(message)
        self.message = message
        if status_code:
            self.status_code = status_code


class PermissionDenied(AppError):
    status_code = 403


class AuthRequired(AppError):
    status_code = 401
