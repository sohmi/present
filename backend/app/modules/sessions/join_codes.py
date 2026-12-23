"""Join-code generation for live sessions (PLAN.md §8)."""

from __future__ import annotations

import secrets

# 32 unambiguous characters: A-Z without I/O plus digits 2-9 (no 0/1).
JOIN_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
JOIN_CODE_LENGTH = 6


def generate_join_code() -> str:
    """Return a cryptographically random 6-character join code."""
    return "".join(secrets.choice(JOIN_CODE_ALPHABET) for _ in range(JOIN_CODE_LENGTH))
