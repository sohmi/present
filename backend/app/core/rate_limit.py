"""In-memory fixed-window rate limiting and client IP resolution."""

from __future__ import annotations

import ipaddress
import math
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from starlette.requests import Request

IPAddress = ipaddress.IPv4Address | ipaddress.IPv6Address
IPNetwork = ipaddress.IPv4Network | ipaddress.IPv6Network


@dataclass(frozen=True)
class RateLimitLease:
    """A reserved hit in one fixed window; release it if the hit should not count."""

    key: str
    expires_at: int


@dataclass(frozen=True)
class RateLimitDecision:
    """Result of acquiring a fixed-window slot."""

    lease: RateLimitLease | None
    retry_after: int = 0
    window_ends_at: int = 0


@dataclass
class _WindowCounter:
    expires_at: int
    count: int


class FixedWindowRateLimiter:
    """In-process fixed-window counters keyed by caller-chosen strings.

    Counters reset on restart (the app creates a fresh limiter) and when their
    fixed window expires.
    """

    def __init__(self, *, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._counters: dict[str, _WindowCounter] = {}
        self._warned_windows: set[tuple[str, int]] = set()

    def acquire(self, key: str, *, limit: int, window_seconds: int) -> RateLimitDecision:
        """Reserve one hit in the current fixed window or return Retry-After."""
        now = self._clock()
        entry = self._counters.get(key)
        if entry is not None and entry.expires_at <= now:
            del self._counters[key]
            entry = None
        if entry is None:
            window_start = math.floor(now / window_seconds) * window_seconds
            entry = _WindowCounter(expires_at=int(window_start + window_seconds), count=0)
            self._counters[key] = entry
        if entry.count >= limit:
            return RateLimitDecision(
                lease=None,
                retry_after=max(1, math.ceil(entry.expires_at - now)),
                window_ends_at=entry.expires_at,
            )
        entry.count += 1
        self._maybe_prune(now)
        return RateLimitDecision(
            lease=RateLimitLease(key=key, expires_at=entry.expires_at),
            window_ends_at=entry.expires_at,
        )

    def should_warn(self, key: str, *, window_ends_at: int) -> bool:
        """Return True at most once per key per fixed window."""
        marker = (key, window_ends_at)
        if marker in self._warned_windows:
            return False
        self._warned_windows.add(marker)
        now = self._clock()
        if len(self._warned_windows) > 4096:
            self._warned_windows = {item for item in self._warned_windows if item[1] > now}
        return True

    def release(self, lease: RateLimitLease) -> None:
        """Undo a reserved hit when the request did not count in that window."""
        entry = self._counters.get(lease.key)
        if entry is None or entry.expires_at != lease.expires_at or entry.count <= 0:
            return
        entry.count -= 1
        if entry.count == 0:
            del self._counters[lease.key]

    def _maybe_prune(self, now: float) -> None:
        if len(self._counters) <= 4096:
            return
        expired = [key for key, entry in self._counters.items() if entry.expires_at <= now]
        for key in expired:
            del self._counters[key]


def _parse_address(value: str) -> IPAddress | None:
    candidate = value.strip()
    if candidate.startswith("[") and candidate.endswith("]"):
        candidate = candidate[1:-1]
    try:
        return ipaddress.ip_address(candidate)
    except ValueError:
        return None


def _parse_networks(trusted_proxies: Sequence[str]) -> tuple[IPNetwork, ...]:
    networks: list[IPNetwork] = []
    for entry in trusted_proxies:
        stripped = entry.strip()
        if stripped:
            networks.append(ipaddress.ip_network(stripped, strict=False))
    return tuple(networks)


def _in_networks(address: IPAddress, networks: Sequence[IPNetwork]) -> bool:
    return any(network.version == address.version and address in network for network in networks)


def resolve_client_ip(request: Request, *, trusted_proxies: Sequence[str]) -> str:
    """Return the client IP, honoring X-Forwarded-For only from trusted proxies.

    Direct connections use ``request.client.host``. When the direct peer is in
    ``trusted_proxies`` (IPs or CIDRs), the header is walked right-to-left and
    the first untrusted hop is used, ignoring any client-supplied prefix.
    Malformed chains fall back to the trusted peer address.
    """
    direct_raw = request.client.host if request.client is not None else "unknown"
    direct = _parse_address(direct_raw)
    if direct is None:
        return direct_raw or "unknown"
    networks = _parse_networks(trusted_proxies)
    if not networks or not _in_networks(direct, networks):
        return str(direct)
    forwarded = request.headers.get("x-forwarded-for")
    if not forwarded:
        return str(direct)
    hops = [part.strip() for part in forwarded.split(",") if part.strip()]
    if not hops:
        return str(direct)
    for raw_hop in reversed(hops):
        hop = _parse_address(raw_hop)
        if hop is None:
            return str(direct)
        if not _in_networks(hop, networks):
            return str(hop)
    return str(direct)
