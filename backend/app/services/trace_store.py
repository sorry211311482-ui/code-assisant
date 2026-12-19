"""Daily, append-only application traces shared with the F07 audit writer."""

from __future__ import annotations

import errno
import json
import os
import re
import stat
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import BinaryIO
from uuid import uuid4

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, JsonValue

from ..security.path_guard import RepoError, check_sensitive_path

DEFAULT_TRACE_DIR = Path(__file__).resolve().parents[3] / "traces"
_DAILY = re.compile(r"\d{4}-\d{2}-\d{2}\.jsonl")
_DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
_SENSITIVE_FIELD = re.compile(
    r"api[-_ ]?key|authorization|private[-_ ]?key|password|secret|credential|token$|"
    r"^(?:\.|dot)?env(?:$|[._-])",
    re.IGNORECASE,
)
_SENSITIVE_TEXT = re.compile(
    r"(?<![a-z0-9])sk-\S+|DEEPSEEK_API_KEY|\bbearer\s+\S+|"
    r"-----BEGIN [^-]*PRIVATE KEY-----|(?:api[-_ ]?key|private[-_ ]?key|password|"
    r"confirm_token|access_token)['\"]?\s*[:=]|\.env\b|\.(?:pem|key|p8|p12|pfx|ppk)\b|"
    r"id_(?:rsa|dsa|ecdsa|ed25519)\b",
    re.IGNORECASE,
)


class TraceRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True, allow_inf_nan=False)

    run_id: str = Field(default_factory=lambda: f"run_{uuid4().hex}")
    trace_id: str = Field(default_factory=lambda: f"tr_{uuid4().hex}", min_length=1)
    case_id: str | None = None
    feature_id: str
    timestamp: AwareDatetime = Field(default_factory=lambda: datetime.now().astimezone())
    model: str | None = None
    prompt_version: str | None = None
    input: dict[str, JsonValue] = Field(default_factory=dict)
    steps: list[JsonValue] = Field(default_factory=list)
    tool_calls: list[JsonValue] = Field(default_factory=list)
    token_usage: dict[str, int] = Field(
        default_factory=lambda: {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
    )
    latency_ms: int = Field(default=0, ge=0)
    outcome: str
    error: JsonValue = None


def _redact(record: TraceRecord) -> TraceRecord:
    configured = os.environ.get("DEEPSEEK_API_KEY", "").strip()

    def sensitive(text: str) -> bool:
        return bool((configured and configured in text) or _SENSITIVE_TEXT.search(text))

    def sensitive_source(fields: JsonValue) -> bool:
        # Model tool arguments can arrive as JSON text or parsed objects.
        if isinstance(fields, str):
            return sensitive(fields)
        if not isinstance(fields, dict):
            return False
        for key, item in fields.items():
            if not isinstance(item, str):
                continue
            key = key.casefold()
            if key in {"name", "key"} and (_SENSITIVE_FIELD.search(item) or sensitive(item)):
                return True
            if key in {"path", "file_path", "filename", "target_path"}:
                try:
                    check_sensitive_path(Path(item.replace("\\", "/")))
                except RepoError:
                    return True
        return False

    def clean(value: JsonValue) -> JsonValue:
        if isinstance(value, dict):
            # A header's value or a tool's output can live alongside its name/arguments.
            if sensitive_source(value) or any(
                sensitive_source(value.get(key)) for key in ("args", "arguments", "input")
            ):
                return {}
            return {
                key: clean(item)
                for key, item in value.items()
                if not _SENSITIVE_FIELD.search(key) and not sensitive(key)
            }
        if isinstance(value, list):
            return [clean(item) for item in value]
        # Mask the entire string, including multiline PEMs and quoted assignments.
        if isinstance(value, str) and sensitive(value):
            return "[REDACTED]"
        return value

    if sensitive(record.trace_id):
        raise ValueError("Invalid trace ID")
    fields = record.model_dump(mode="json")
    return TraceRecord.model_validate({key: clean(item) for key, item in fields.items()})


@contextmanager
def _log_file(directory: int, name: str, *, append: bool) -> Iterator[BinaryIO]:
    # Never follow a link into a mounted repository or block on a named pipe.
    flags = os.O_WRONLY | os.O_APPEND | os.O_CREAT if append else os.O_RDONLY
    fd = os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=directory)
    with os.fdopen(fd, "ab" if append else "rb") as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise OSError(errno.ELOOP, "Unsafe trace file")
        yield stream


class TraceStore:
    def __init__(self, directory: Path | str | None = None):
        self.directory = Path(
            directory or os.environ.get("CODE_ASSISANT_TRACE_DIR") or DEFAULT_TRACE_DIR
        )

    def write(self, event: TraceRecord | dict) -> TraceRecord:
        """Return the sanitized record including any generated run/trace IDs."""
        record = _redact(TraceRecord.model_validate(event))
        line = (record.model_dump_json() + "\n").encode("utf-8")
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        directory = os.open(self.directory, _DIRECTORY_FLAGS)
        try:
            with _log_file(directory, f"{record.timestamp.date()}.jsonl", append=True) as stream:
                stream.write(line)
        finally:
            os.close(directory)
        return record

    def get(self, trace_id: str) -> TraceRecord | None:
        """Read the latest matching row. IDs are data, never path components."""
        if not self.directory.is_dir() or self.directory.is_symlink():
            return None
        directory = os.open(self.directory, _DIRECTORY_FLAGS)
        try:
            for name in sorted(os.listdir(directory), reverse=True):
                if not _DAILY.fullmatch(name):
                    continue
                try:
                    with _log_file(directory, name, append=False) as stream:
                        record = self._find(stream, trace_id)
                except OSError as exc:
                    if exc.errno in (errno.ENOENT, errno.ELOOP, errno.EISDIR):
                        continue
                    raise
                if record is not None:
                    return record
            return None
        finally:
            os.close(directory)

    @staticmethod
    def _find(stream: BinaryIO, trace_id: str) -> TraceRecord | None:
        match = None
        for line in stream:
            try:
                data = json.loads(line)
                if isinstance(data, dict) and data.get("trace_id") == trace_id:
                    # Historical and independently written rows also cross this boundary.
                    match = _redact(TraceRecord.model_validate(data))
            except ValueError:
                # A damaged or partially appended row must not hide older records.
                continue
        return match
