"""Block type definitions and server-side config validation (PLAN.md §8).

Supported block types and limits:

* ``welcome`` — title (1–80), optional body (≤300)
* ``content`` — optional title (≤80), optional body (≤1000), optional
  ``image_url`` (http(s) URL, ≤500)
* ``poll`` — question (1–200), 2–8 unique non-empty options (each 1–100);
  single-choice only
* ``emoji_battle`` — optional title (≤80), exactly two distinct non-empty
  emoji strings (each 1–16 chars, no control characters)

Validation both checks types/lengths and returns a normalized config (strings
trimmed, absent optional fields filled in) that is what gets stored and later
copied into published snapshots.
"""

from __future__ import annotations

from typing import Any
from urllib.parse import urlparse

BLOCK_TYPES: tuple[str, ...] = ("welcome", "content", "poll", "emoji_battle")

WELCOME_TITLE_MAX = 80
WELCOME_BODY_MAX = 300
CONTENT_TITLE_MAX = 80
CONTENT_BODY_MAX = 1000
CONTENT_IMAGE_URL_MAX = 500
POLL_QUESTION_MAX = 200
POLL_OPTION_MAX = 100
POLL_MIN_OPTIONS = 2
POLL_MAX_OPTIONS = 8
EMOJI_BATTLE_TITLE_MAX = 80
EMOJI_BATTLE_EMOJI_MAX = 16
EMOJI_BATTLE_SIDES = 2


class BlockConfigError(Exception):
    """Raised when a block config fails validation."""

    def __init__(self, errors: list[dict[str, Any]]) -> None:
        super().__init__("Block configuration is invalid.")
        self.errors = errors


def _error(loc: list[Any], msg: str, error_type: str = "value_error") -> dict[str, Any]:
    return {"loc": loc, "msg": msg, "type": error_type}


def _check_allowed_keys(
    config: dict[str, Any],
    allowed: tuple[str, ...],
    prefix: list[Any],
    errors: list[dict[str, Any]],
) -> None:
    for key in config:
        if key not in allowed:
            errors.append(_error(prefix + [key], "Unexpected field.", "extra_forbidden"))


def _required_text(
    config: dict[str, Any],
    key: str,
    *,
    label: str,
    max_length: int,
    prefix: list[Any],
    errors: list[dict[str, Any]],
) -> str:
    loc = prefix + [key]
    if key not in config or config[key] is None:
        errors.append(_error(loc, f"{label} is required.", "missing"))
        return ""
    raw = config[key]
    if not isinstance(raw, str):
        errors.append(_error(loc, f"{label} must be a string.", "string_type"))
        return ""
    text = raw.strip()
    if not text:
        errors.append(_error(loc, f"{label} must not be blank.", "string_too_short"))
        return ""
    if len(text) > max_length:
        errors.append(
            _error(loc, f"{label} must be at most {max_length} characters.", "string_too_long")
        )
    return text


def _optional_text(
    config: dict[str, Any],
    key: str,
    *,
    label: str,
    max_length: int,
    prefix: list[Any],
    errors: list[dict[str, Any]],
) -> str:
    if key not in config or config[key] is None:
        return ""
    raw = config[key]
    if not isinstance(raw, str):
        errors.append(_error(prefix + [key], f"{label} must be a string.", "string_type"))
        return ""
    text = raw.strip()
    if len(text) > max_length:
        errors.append(
            _error(
                prefix + [key],
                f"{label} must be at most {max_length} characters.",
                "string_too_long",
            )
        )
    return text


def _optional_image_url(
    config: dict[str, Any],
    *,
    prefix: list[Any],
    errors: list[dict[str, Any]],
) -> str | None:
    if "image_url" not in config or config["image_url"] is None:
        return None
    raw = config["image_url"]
    loc = prefix + ["image_url"]
    if not isinstance(raw, str):
        errors.append(_error(loc, "Image URL must be a string.", "string_type"))
        return None
    url = raw.strip()
    if not url:
        return None
    if len(url) > CONTENT_IMAGE_URL_MAX:
        errors.append(
            _error(
                loc,
                f"Image URL must be at most {CONTENT_IMAGE_URL_MAX} characters.",
                "string_too_long",
            )
        )
    parsed = urlparse(url)
    has_whitespace_or_control = any(ch.isspace() or ord(ch) < 32 for ch in url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc or has_whitespace_or_control:
        errors.append(_error(loc, "Image URL must be a valid http(s) URL.", "url_parsing"))
    return url


def _poll_options(
    config: dict[str, Any],
    *,
    prefix: list[Any],
    errors: list[dict[str, Any]],
) -> list[str]:
    loc = prefix + ["options"]
    if "options" not in config or config["options"] is None:
        errors.append(_error(loc, "Options are required.", "missing"))
        return []
    raw_options = config["options"]
    if not isinstance(raw_options, list):
        errors.append(_error(loc, "Options must be a list.", "list_type"))
        return []
    if not (POLL_MIN_OPTIONS <= len(raw_options) <= POLL_MAX_OPTIONS):
        errors.append(
            _error(
                loc,
                f"Provide between {POLL_MIN_OPTIONS} and {POLL_MAX_OPTIONS} options.",
                "value_error",
            )
        )
    normalized: list[str] = []
    first_index_by_text: dict[str, int] = {}
    for index, raw_option in enumerate(raw_options):
        item_loc = loc + [index]
        if not isinstance(raw_option, str):
            errors.append(_error(item_loc, "Option must be a string.", "string_type"))
            continue
        text = raw_option.strip()
        if not text:
            errors.append(_error(item_loc, "Option must not be blank.", "string_too_short"))
            continue
        if len(text) > POLL_OPTION_MAX:
            errors.append(
                _error(
                    item_loc,
                    f"Option must be at most {POLL_OPTION_MAX} characters.",
                    "string_too_long",
                )
            )
        if text in first_index_by_text:
            first_number = first_index_by_text[text] + 1
            errors.append(
                _error(item_loc, f"Option duplicates option {first_number}.", "value_error")
            )
        else:
            first_index_by_text[text] = index
        normalized.append(text)
    return normalized


def _emoji_battle_emojis(
    config: dict[str, Any],
    *,
    prefix: list[Any],
    errors: list[dict[str, Any]],
) -> list[str]:
    loc = prefix + ["emojis"]
    if "emojis" not in config or config["emojis"] is None:
        errors.append(_error(loc, "Exactly two emojis are required.", "missing"))
        return []
    raw_emojis = config["emojis"]
    if not isinstance(raw_emojis, list):
        errors.append(_error(loc, "Emojis must be a list.", "list_type"))
        return []
    if len(raw_emojis) != EMOJI_BATTLE_SIDES:
        errors.append(
            _error(
                loc,
                f"Provide exactly {EMOJI_BATTLE_SIDES} emojis.",
                "value_error",
            )
        )
    normalized: list[str] = []
    first_index_by_text: dict[str, int] = {}
    for index, raw_emoji in enumerate(raw_emojis):
        item_loc = loc + [index]
        if not isinstance(raw_emoji, str):
            errors.append(_error(item_loc, "Emoji must be a string.", "string_type"))
            continue
        text = raw_emoji.strip()
        if not text:
            errors.append(_error(item_loc, "Emoji must not be blank.", "string_too_short"))
            continue
        if len(text) > EMOJI_BATTLE_EMOJI_MAX:
            errors.append(
                _error(
                    item_loc,
                    f"Emoji must be at most {EMOJI_BATTLE_EMOJI_MAX} characters.",
                    "string_too_long",
                )
            )
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
            errors.append(
                _error(item_loc, "Emoji must not contain control characters.", "value_error")
            )
        if text in first_index_by_text:
            first_number = first_index_by_text[text] + 1
            errors.append(
                _error(item_loc, f"Emoji duplicates emoji {first_number}.", "value_error")
            )
        else:
            first_index_by_text[text] = index
        normalized.append(text)
    return normalized


def validate_block_config(
    block_type: str,
    config: Any,
    *,
    loc_prefix: list[Any] | None = None,
) -> dict[str, Any]:
    """Validate and normalize a config for ``block_type`` or raise :class:`BlockConfigError`."""
    prefix: list[Any] = list(loc_prefix) if loc_prefix is not None else ["body", "config"]
    type_loc = prefix[:-1] + ["type"] if len(prefix) > 1 else ["body", "type"]
    if block_type not in BLOCK_TYPES:
        raise BlockConfigError([_error(type_loc, "Unknown block type.", "literal_error")])
    if not isinstance(config, dict):
        raise BlockConfigError([_error(prefix, "Config must be an object.", "dict_type")])

    errors: list[dict[str, Any]] = []
    normalized: dict[str, Any]
    if block_type == "welcome":
        _check_allowed_keys(config, ("title", "body"), prefix, errors)
        title = _required_text(
            config,
            "title",
            label="Title",
            max_length=WELCOME_TITLE_MAX,
            prefix=prefix,
            errors=errors,
        )
        body = _optional_text(
            config,
            "body",
            label="Body",
            max_length=WELCOME_BODY_MAX,
            prefix=prefix,
            errors=errors,
        )
        normalized = {"title": title, "body": body}
    elif block_type == "content":
        _check_allowed_keys(config, ("title", "body", "image_url"), prefix, errors)
        title = _optional_text(
            config,
            "title",
            label="Title",
            max_length=CONTENT_TITLE_MAX,
            prefix=prefix,
            errors=errors,
        )
        body = _optional_text(
            config,
            "body",
            label="Body",
            max_length=CONTENT_BODY_MAX,
            prefix=prefix,
            errors=errors,
        )
        image_url = _optional_image_url(config, prefix=prefix, errors=errors)
        normalized = {"title": title, "body": body, "image_url": image_url}
    elif block_type == "poll":
        _check_allowed_keys(config, ("question", "options"), prefix, errors)
        question = _required_text(
            config,
            "question",
            label="Question",
            max_length=POLL_QUESTION_MAX,
            prefix=prefix,
            errors=errors,
        )
        options = _poll_options(config, prefix=prefix, errors=errors)
        normalized = {"question": question, "options": options}
    else:
        _check_allowed_keys(config, ("title", "emojis"), prefix, errors)
        title = _optional_text(
            config,
            "title",
            label="Title",
            max_length=EMOJI_BATTLE_TITLE_MAX,
            prefix=prefix,
            errors=errors,
        )
        emojis = _emoji_battle_emojis(config, prefix=prefix, errors=errors)
        normalized = {"title": title, "emojis": emojis}

    if errors:
        raise BlockConfigError(errors)
    return normalized
