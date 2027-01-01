"""Local persistent store for ``r4 schedule``.

UMRS does not yet expose a scheduler REST surface, so schedules are persisted
locally in ``<config home>/schedules.json`` (``$R4_CONFIG_HOME``, else
``$XDG_CONFIG_HOME/r4``, else ``~/.config/r4``). The store keeps full schedule metadata
(ID, cron, params, run counters, next-run computation) so the CLI can offer
real add/list/pause/resume/remove semantics instead of stub prints.

Migration path: when UMRS lands /umrs/schedules routes, swap
:class:`ScheduleStore` internals for HTTP calls; the CLI surface must not
change.

2026-11-23: the file was ``~/.r4/schedules.json`` whatever the config home
said. A default-home install that still has only that legacy file keeps
reading and writing it; a relocated home (R4_CONFIG_HOME / XDG_CONFIG_HOME)
never touches it.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

try:  # an advisory lock across r4 processes (POSIX)
    import fcntl
except ImportError:  # pragma: no cover - Windows: the in-process lock only
    fcntl = None  # type: ignore[assignment]

from r4_contracts.scheduler import (
    ScheduleSpec,
    ScheduleStatus,
    _cron_day_matches,
    _cron_field_matches,
    cron_matches,
    validate_cron,
)

logger = logging.getLogger(__name__)

_STORE_ENV = "R4_SCHEDULE_STORE"
_STORE_NAME = "schedules.json"
_FILE_LOCK = threading.Lock()


@contextmanager
def _locked(path: Path) -> Iterator[None]:
    """Serialize a store mutation against other threads and r4 processes."""
    lock_path = path.with_name(f".{path.name}.lock")
    with _FILE_LOCK:
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        with lock_path.open("a+") as lock_file:
            if fcntl is not None:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                if fcntl is not None:
                    fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


def default_store_path() -> Path:
    """``schedules.json`` under r4's config home, resolved now.

    The pre-2026-11-23 ``~/.r4/schedules.json`` is still used when it is the
    only file and the config home is the default ``~/.config/r4``. The home is
    compared as a path, not by which variable is set: an explicit
    ``XDG_CONFIG_HOME=$HOME/.config`` (common on desktop logins) is still the
    default home (review 2026-11-23: it hid the legacy file).
    """
    from .config import _resolve_config_dir

    home = _resolve_config_dir()
    path = home / _STORE_NAME
    if path.exists() or home != Path.home() / ".config" / "r4":
        return path
    legacy = Path.home() / ".r4" / _STORE_NAME
    return legacy if legacy.exists() else path


def _cron_values(field_expr: str, maximum: int) -> list[int]:
    return [value for value in range(maximum + 1) if _cron_field_matches(field_expr, value)]


def _calendar_date_matches(date: datetime, day: str, month: str, weekday: str) -> bool:
    return bool(_cron_field_matches(month, date.month, 1) and _cron_day_matches(day, weekday, date))


def _next_time_on_date(
    cron_expr: str, date: datetime, start: datetime, hours: list[int], minutes: list[int]
) -> Optional[datetime]:
    for candidate_hour in hours:
        for candidate_minute in minutes:
            probe = date.replace(hour=candidate_hour, minute=candidate_minute)
            if probe >= start and cron_matches(cron_expr, probe):
                return probe
    return None


def _next_calendar_run(cron_expr: str, start: datetime) -> Optional[datetime]:
    """Find a matching date/time at or after the first unscanned minute."""
    if validate_cron(cron_expr):
        return None
    minute, hour, day, month, weekday = cron_expr.strip().split()
    hours = _cron_values(hour, 23)
    minutes = _cron_values(minute, 59)
    for day_offset in range(400 * 365 + 97):
        date = (start + timedelta(days=day_offset)).replace(
            hour=0, minute=0, second=0, microsecond=0
        )
        if not _calendar_date_matches(date, day, month, weekday):
            continue
        probe = _next_time_on_date(cron_expr, date, start, hours, minutes)
        if probe is not None:
            return probe
    return None


def _next_run(cron_expr: str, now: datetime, horizon_days: int = 366) -> Optional[datetime]:
    """Compute the next datetime matching ``cron_expr`` after ``now``.

    Search the first year at minute resolution to preserve the existing
    boundary, then search calendar dates through one 400-year Gregorian cycle.
    The longer search distinguishes sparse dates such as February 29 from
    impossible dates such as February 31 without changing cron field semantics.
    """
    probe = now.replace(second=0, microsecond=0) + timedelta(minutes=1)
    limit = now + timedelta(days=horizon_days)
    while probe <= limit:
        if cron_matches(cron_expr, probe):
            return probe
        probe += timedelta(minutes=1)
    return _next_calendar_run(cron_expr, probe)


@dataclass
class ScheduleRecord:
    """One persisted schedule row."""

    schedule_id: str
    name: str
    cron: str
    job_type: str
    params: Dict[str, Any] = field(default_factory=dict)
    status: str = "active"  # active | paused
    created_at: str = ""
    next_run: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "schedule_id": self.schedule_id,
            "name": self.name,
            "cron": self.cron,
            "job_type": self.job_type,
            "params": self.params,
            "status": self.status,
            "created_at": self.created_at,
            "next_run": self.next_run,
        }

    @staticmethod
    def _validate_metadata(data: Dict[str, Any]) -> None:
        for key in ("schedule_id", "name", "cron", "job_type"):
            if not isinstance(data[key], str):
                raise TypeError(f"{key} must be a string")

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "ScheduleRecord":
        if not isinstance(data, dict):
            raise TypeError("schedule record must be an object")
        cls._validate_metadata(data)
        params = data.get("params", {})
        if not isinstance(params, dict):
            raise TypeError("params must be an object")
        status = data.get("status", "active")
        if not isinstance(status, str) or status not in ("active", "paused"):
            raise TypeError("status must be 'active' or 'paused'")
        created_at = data.get("created_at", "")
        if not isinstance(created_at, str):
            raise TypeError("created_at must be a string")
        next_run = data.get("next_run")
        if next_run is not None and not isinstance(next_run, str):
            raise TypeError("next_run must be a string or null")
        return cls(
            schedule_id=data["schedule_id"],
            name=data["name"],
            cron=data["cron"],
            job_type=data["job_type"],
            params=params,
            status=status,
            created_at=created_at,
            next_run=next_run,
        )


def _validate_edit_name(records: list[ScheduleRecord], record: ScheduleRecord, name: str) -> None:
    if not name.strip():
        raise ValueError("Schedule name must not be blank")
    if name == record.name:
        return
    if any(
        other is not record and other.status != "retired" and other.name == name
        for other in records
    ):
        raise ValueError(f"Schedule name already exists: {name}")


def _apply_param_edit(
    record: ScheduleRecord,
    params: Optional[Dict[str, Any]],
    unset_params: Optional[Sequence[str]],
) -> None:
    if not unset_params:
        if params is not None:
            # Keep the original replacement contract for --param alone.
            record.params = params
        return
    updated_params = record.params.copy()
    if params is not None:
        updated_params.update(params)
    for key in unset_params:
        # Removals are applied last, so an explicit unset wins a conflict.
        updated_params.pop(key, None)
    record.params = updated_params


def _apply_edit_fields(
    records: list[ScheduleRecord],
    record: ScheduleRecord,
    name: Optional[str],
    job_type: Optional[str],
    cron: Optional[str],
    params: Optional[Dict[str, Any]],
    unset_params: Optional[Sequence[str]] = None,
) -> None:
    if name is not None:
        _validate_edit_name(records, record, name)
        record.name = name
    if job_type is not None:
        if not job_type.strip():
            raise ValueError("Schedule job type must not be blank")
        record.job_type = job_type
    if cron is not None:
        errors = validate_cron(cron)
        if errors:
            raise ValueError(f"Invalid cron expression: {'; '.join(errors)}")
        record.cron = cron
    _apply_param_edit(record, params, unset_params)


def _update_edit_next_run(record: ScheduleRecord, now: Optional[datetime]) -> None:
    next_run = _next_run(record.cron, now or datetime.now())
    if next_run is None:
        raise ValueError(f"Cron expression has no next run within one year: {record.cron}")
    record.next_run = None if record.status == "paused" else next_run.isoformat()


class ScheduleStore:
    """JSON-file backed schedule store with atomic writes."""

    def __init__(self, path: Optional[Path] = None) -> None:
        env_override = os.environ.get(_STORE_ENV)
        self._path = Path(env_override) if env_override else (path or default_store_path())
        # Opaque rows stay out of reads but must survive the next write.
        self._unparsed_records: list[Any] = []
        self._load_error: Optional[Exception] = None

    @property
    def path(self) -> Path:
        return self._path

    def _load(self, *, for_write: bool = False) -> list[ScheduleRecord]:
        self._unparsed_records = []
        self._load_error = None
        if not self._path.exists():
            return []
        try:
            raw = json.loads(self._path.read_text())
        except (json.JSONDecodeError, OSError) as exc:
            self._load_error = exc
            logger.warning(f"schedule store unreadable, starting empty: {exc}")
            return []
        if not isinstance(raw, dict):
            if for_write:
                self._load_error = ValueError(
                    "invalid schedule store structure: top-level value must be an object"
                )
            return []
        records_raw = raw.get("schedules")
        if not isinstance(records_raw, list):
            if for_write:
                self._load_error = ValueError(
                    "invalid schedule store structure: schedules must be a list"
                )
            return []
        records = []
        for record_raw in records_raw:
            try:
                records.append(ScheduleRecord.from_dict(record_raw))
            except (KeyError, TypeError) as exc:
                self._unparsed_records.append(record_raw)
                logger.warning("Skipping malformed schedule record: %s", exc)
        return records

    def _save(self, records: list[ScheduleRecord]) -> None:
        if self._load_error is not None:
            raise OSError(
                "schedule store unreadable; refusing to overwrite it"
            ) from self._load_error
        self._path.parent.mkdir(parents=True, exist_ok=True)
        serialized = [r.to_dict() for r in records]
        payload = {"version": 1, "schedules": serialized + self._unparsed_records}
        descriptor, temporary_name = tempfile.mkstemp(
            dir=str(self._path.parent), prefix=f".{self._path.name}-", suffix=".tmp"
        )
        temporary_path = Path(temporary_name)
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                handle.write(json.dumps(payload, indent=2, default=str) + "\n")
            os.replace(temporary_path, self._path)
        finally:
            temporary_path.unlink(missing_ok=True)

    def _read(self, *, for_write: bool = False) -> list[ScheduleRecord]:
        records = self._load(for_write=for_write)
        if self._load_error is not None:
            raise OSError(f"schedule store unreadable: {self._load_error}") from self._load_error
        return records

    def add(
        self,
        name: str,
        cron: str,
        job_type: str,
        params: Dict[str, Any],
        *,
        now: Optional[datetime] = None,
    ) -> ScheduleRecord:
        if not name.strip():
            raise ValueError("Schedule name must not be blank")
        if not job_type.strip():
            raise ValueError("Schedule job type must not be blank")
        now = now or datetime.now()
        with _locked(self._path):
            records = self._read(for_write=True)
            if any(record.name == name for record in records):
                raise ValueError(f"Schedule name already exists: {name}")
            next_run = _next_run(cron, now)
            if next_run is None:
                raise ValueError(f"Cron expression has no next run within one year: {cron}")
            existing_ids = {record.schedule_id for record in records}
            schedule_id = uuid.uuid4().hex[:8]
            while schedule_id in existing_ids:
                schedule_id = uuid.uuid4().hex[:8]
            record = ScheduleRecord(
                schedule_id=schedule_id,
                name=name,
                cron=cron,
                job_type=job_type,
                params=params,
                status="active",
                created_at=now.isoformat(timespec="seconds"),
                next_run=next_run.isoformat(timespec="seconds"),
            )
            records.append(record)
            self._save(records)
            return record

    def list(self) -> list[ScheduleRecord]:
        return self._read()

    def missed(self, at: datetime) -> List[ScheduleRecord]:
        """Return active schedules whose persisted cursor is before ``at``."""
        overdue: list[tuple[datetime, ScheduleRecord]] = []
        for record in self.list():
            if record.status != "active" or record.next_run is None:
                continue
            try:
                next_run = datetime.fromisoformat(record.next_run)
                is_overdue = next_run < at
            except (TypeError, ValueError):
                continue
            if is_overdue:
                overdue.append((next_run, record))
        overdue.sort(key=lambda item: (item[0], item[1].schedule_id))
        return [record for _, record in overdue]

    @staticmethod
    def _find_index(records: Sequence[ScheduleRecord], value: str) -> Optional[int]:
        """Prefer an exact ID across all records, then use the first name match."""
        for index, record in enumerate(records):
            if record.schedule_id == value:
                return index
        for index, record in enumerate(records):
            if record.name == value:
                return index
        return None

    @staticmethod
    def _find_mutation_index(records: Sequence[ScheduleRecord], value: str) -> Optional[int]:
        """Prefer an exact ID; reject a legacy name that identifies multiple records."""
        for index, record in enumerate(records):
            if record.schedule_id == value:
                return index
        matches = [index for index, record in enumerate(records) if record.name == value]
        if len(matches) > 1:
            raise ValueError(f"Schedule name is ambiguous: {value}; use an exact schedule_id")
        return matches[0] if matches else None

    def get(self, schedule_id: str) -> Optional[ScheduleRecord]:
        records = self._read()
        index = self._find_index(records, schedule_id)
        return records[index] if index is not None else None

    def _mutate(
        self, schedule_id: str, status: str, now: Optional[datetime] = None
    ) -> Optional[ScheduleRecord]:
        with _locked(self._path):
            records = self._read(for_write=True)
            index = self._find_mutation_index(records, schedule_id)
            if index is None:
                return None
            record = records[index]
            next_run = None
            if status == "active" and now is not None and record.status != "active":
                next_run = _next_run(record.cron, now)
                if next_run is None:
                    raise ValueError(
                        f"Cron expression has no next run within one year: {record.cron}"
                    )
            record.status = status
            if status == "paused":
                record.next_run = None
            elif next_run is not None:
                record.next_run = next_run.isoformat()
            self._save(records)
            return record

    def pause(self, schedule_id: str) -> Optional[ScheduleRecord]:
        return self._mutate(schedule_id, "paused")

    def resume(self, schedule_id: str) -> Optional[ScheduleRecord]:
        return self._mutate(schedule_id, "active", now=datetime.now())

    def edit(
        self,
        schedule_id: str,
        *,
        name: Optional[str] = None,
        job_type: Optional[str] = None,
        cron: Optional[str] = None,
        params: Optional[Dict[str, Any]] = None,
        unset_params: Optional[Sequence[str]] = None,
        now: Optional[datetime] = None,
    ) -> Optional[ScheduleRecord]:
        with _locked(self._path):
            records = self._read(for_write=True)
            index = self._find_mutation_index(records, schedule_id)
            if index is None:
                return None
            record = records[index]
            no_changes = (
                name is None
                and job_type is None
                and cron is None
                and params is None
                and not unset_params
            )
            if no_changes:
                raise ValueError("No changes specified; provide at least one field to edit")
            _apply_edit_fields(records, record, name, job_type, cron, params, unset_params)
            if cron is not None:
                _update_edit_next_run(record, now)
            self._save(records)
            return record

    def remove(self, schedule_id: str) -> Optional[ScheduleRecord]:
        with _locked(self._path):
            records = self._read(for_write=True)
            index = self._find_mutation_index(records, schedule_id)
            if index is None:
                return None
            removed = records.pop(index)
            self._save(records)
            return removed


__all__ = [
    "ScheduleRecord",
    "ScheduleStatus",
    "ScheduleSpec",
    "ScheduleStore",
]
