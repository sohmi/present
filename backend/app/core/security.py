"""Password hashing (Argon2id) and opaque token helpers."""

from __future__ import annotations

import hashlib
import secrets

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

# Argon2id with argon2-cffi defaults: RFC 9106 low-memory profile parameters
# (m=65536 KiB, t=3, p=4), 32-byte hash, fresh 16-byte random salt per hash.
_password_hasher = PasswordHasher()


def hash_password(password: str) -> str:
    """Hash a password with Argon2id; the returned string identifies the variant."""
    return _password_hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    """Return True only when ``password`` matches ``password_hash``."""
    try:
        return _password_hasher.verify(password_hash, password)
    except (VerificationError, InvalidHashError):
        return False


def password_needs_rehash(password_hash: str) -> bool:
    """Return True when the stored hash uses weaker parameters than the current hasher."""
    try:
        return _password_hasher.check_needs_rehash(password_hash)
    except InvalidHashError:
        return False


def generate_opaque_token() -> str:
    """Return a 256-bit random opaque token (43 URL-safe characters)."""
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    """Return the SHA-256 hex digest stored for an opaque token."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()
