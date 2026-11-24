"""Thread-safe runtime activity state for agent tools."""

from collections import Counter
from collections.abc import Iterator
from contextlib import contextmanager
from threading import Lock


_activity_counts: Counter[str] = Counter()
_activity_lock = Lock()


@contextmanager
def track_tool_activity(tool_name: str) -> Iterator[None]:
    """Mark a tool as active for the duration of one invocation."""
    with _activity_lock:
        _activity_counts[tool_name] += 1

    try:
        yield
    finally:
        with _activity_lock:
            _activity_counts[tool_name] -= 1
            if _activity_counts[tool_name] <= 0:
                del _activity_counts[tool_name]


def is_tool_active(tool_name: str) -> bool:
    """Return whether at least one invocation of the tool is running."""
    with _activity_lock:
        return _activity_counts[tool_name] > 0
