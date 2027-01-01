"""A worker's turn does not end while a helper runs (ADR-127 T-5): the real
loop, pool and clock, with a scripted model and scripted helpers."""

from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Any, Callable
from unittest.mock import MagicMock

import pytest

from r4.companion.agent import ResearchCompanion
from r4.companion.cancellation import TurnCancellation, TurnCancelledError
from r4.companion.context import ContextManager
from r4.companion.permissions import PermissionManager, PermissionMode
from r4.companion.skills import SkillRegistry
from r4.companion.tools import _shell_exec
from r4.worker_control import TurnControl

TOOL = {
    "name": "list_dir",
    "description": "List dir",
    "parameters": {"type": "object", "properties": {"path": {"type": "string"}}},
    "execute": lambda path=".": "a.py",
}
FINAL_OUTPUT = {
    "name": "final_output",
    "description": "Final answer",
    "parameters": {"type": "object", "properties": {"content": {"type": "string"}}},
    "execute": lambda content="": content,
}


def _reply(content: str | None, *calls: dict[str, Any]) -> MagicMock:
    message: dict[str, Any] = {"role": "assistant", "content": content}
    if calls:
        message["tool_calls"] = list(calls)
    reason = "tool_calls" if calls else "stop"
    return MagicMock(
        content=content or "",
        model="test-model",
        usage=MagicMock(prompt_tokens=3, completion_tokens=1, total_tokens=4),
        raw_response={"choices": [{"message": message, "finish_reason": reason}]},
    )


def _call(name: str, arguments: str) -> dict[str, Any]:
    return {"id": "c1", "type": "function", "function": {"name": name, "arguments": arguments}}


class Turn:
    """One turn with a helper that runs until ``release``."""

    def __init__(self, limit: float | None, *replies: Any) -> None:
        self.release = threading.Event()
        self.replies = list(replies)
        client = MagicMock()
        client._config.model = "test-model"
        client._request.side_effect = self._answer
        self.requests: list[dict[str, Any]] = []
        self.after: Callable[[], None] = self.release.set
        self.agent = ResearchCompanion(
            client,
            context_manager=ContextManager(client=client),
            skill_registry=SkillRegistry(),
            permission_manager=PermissionManager(mode=PermissionMode.TRUST),
        )
        self.control = TurnControl(limit) if limit else None
        self.agent.turn_control = self.control
        self.agent._async_pool.spawn("check it", self._help)

    def _help(self, _record: Any) -> str:
        self.release.wait(20)
        return "a.py:3 is wrong"

    def _answer(self, payload: dict[str, Any], *_args: Any, **_kwargs: Any) -> Any:
        self.requests.append(payload)
        if len(self.requests) == 1:
            # The helper is still running when the first answer is in.
            threading.Timer(0.2, self.after).start()
        return self.replies.pop(0)

    def send(self) -> str:
        if self.control:
            self.control.start()
        return self.agent.send("do it", tools=[TOOL, FINAL_OUTPUT])

    def last_heard(self) -> str:
        return str(self.requests[-1]["messages"][-1]["content"])


@pytest.fixture
def turn():
    made: list[Turn] = []

    def make(limit: float | None, *replies: Any) -> Turn:
        made.append(Turn(limit, *replies))
        return made[-1]

    yield make
    for one in made:
        one.release.set()


def test_the_answer_waits_for_the_helper_and_is_given_again(turn) -> None:
    one = turn(900, _reply("I am done."), _reply("Fixed a.py:3."))

    assert one.send() == "Fixed a.py:3."

    assert "a.py:3 is wrong" in one.last_heard()
    assert "not taken as your final answer" in one.last_heard()
    assert one.requests[-1]["messages"][-2]["content"] == "I am done."
    assert one.agent.stopped_by_guard is False


def test_final_output_waits_for_the_helper_too(turn) -> None:
    call = _call("final_output", '{"content": "I am done."}')
    one = turn(900, _reply(None, call), _reply("Fixed a.py:3."))

    assert one.send() == "Fixed a.py:3."
    assert "a.py:3 is wrong" in one.last_heard()


def test_a_turn_that_is_not_a_worker_does_not_wait(turn) -> None:
    one = turn(None, _reply("I am done."))

    assert one.send() == "I am done."
    assert one.release.is_set() is False


def test_a_short_turn_ends_with_its_answer_when_its_time_is_up(turn) -> None:
    """Not cut off: the answer is kept, and the turn counts as out of time."""
    one = turn(1.0, _reply("I am done."))
    one.after = lambda: None

    assert one.send() == "I am done."
    assert (one.agent.stopped_by_guard, one.control.closed) == (True, True)


def test_a_message_reaches_a_turn_that_waits(turn) -> None:
    one = turn(900, _reply("I am done."), _reply("Heard."), _reply("Read both."))
    tell = {"at": "", "kind": "tell", "text": "use x.py"}

    def message() -> None:
        one.control.feed([tell])
        threading.Timer(0.8, one.release.set).start()

    one.after = message

    assert one.send() == "Read both."
    assert "use x.py" in str(one.requests[1]["messages"][-1]["content"])
    assert "a.py:3 is wrong" in one.last_heard()


def test_a_cancelled_turn_does_not_go_on_waiting(turn) -> None:
    one = turn(900, _reply("I am done."))
    cancel = TurnCancellation()
    one.agent.set_turn_cancel(cancel)
    one.after = cancel.request

    with pytest.raises(TurnCancelledError):
        one.send()


def test_a_turn_ended_by_the_round_limit_still_hears_its_helper(turn) -> None:
    call = _call("list_dir", '{"path": "."}')
    one = turn(900, _reply(None, call), _reply("Where it stands."))
    one.agent.max_total_tool_rounds = 1

    assert one.send() == "Where it stands."
    assert "a.py:3 is wrong" in str(one.requests[-1]["messages"])


def _at_the_round_limit(turn: Any) -> Turn:
    call = _call("list_dir", '{"path": "."}')
    one = turn(900, _reply(None, call), _reply("Where it stands."))
    one.agent.max_total_tool_rounds = 1
    return one


def test_a_forced_answer_waits_for_every_helper(turn) -> None:
    one = _at_the_round_limit(turn)
    later = threading.Event()
    one.agent._async_pool.spawn("second", lambda _r: "b.py:7 too" if later.wait(20) else "")

    def one_by_one() -> None:
        one.release.set()
        threading.Timer(0.4, later.set).start()

    one.after = one_by_one

    assert one.send() == "Where it stands."
    heard = str(one.requests[-1]["messages"])
    assert "a.py:3 is wrong" in heard and "b.py:7 too" in heard


def test_a_message_does_not_end_the_wait_before_a_forced_answer(turn) -> None:
    one = _at_the_round_limit(turn)

    def message() -> None:
        one.control.feed([{"at": "", "kind": "tell", "text": "use x.py"}])
        threading.Timer(0.4, one.release.set).start()

    one.after = message

    assert one.send() == "Where it stands."
    heard = str(one.requests[-1]["messages"])
    assert "use x.py" in heard and "a.py:3 is wrong" in heard


def test_the_handoff_after_a_stop_ends_the_turn_at_once(turn, monkeypatch) -> None:
    monkeypatch.setattr("r4.worker_control.STOP_CLOSE_SEC", 3.0)
    one = turn(900, _reply("Working."), _reply("Handed over."), _reply("Asked again."))
    one.after = lambda: one.control.feed([{"at": "", "kind": "stop", "text": ""}])

    assert one.send() == "Handed over."
    assert one.release.is_set() is False


def test_a_turn_out_of_time_gets_no_completion_review(turn, monkeypatch) -> None:
    monkeypatch.setenv("R4_AUTONOMOUS", "1")
    one = turn(1.0, _reply("I am done."), _reply("Reviewed."))
    one.after = lambda: None

    assert one.send() == "I am done."


@pytest.mark.parametrize("detach", ["0", "1"])
def test_a_cancel_kills_the_command_a_tool_call_runs(
    turn, monkeypatch, tmp_path: Path, detach: str
) -> None:
    """The captured path and the one that detaches on a timeout."""
    monkeypatch.setenv("R4_SHELL_DETACH_ON_TIMEOUT", detach)
    agent = turn(None).agent
    cancel = TurnCancellation()
    agent.set_turn_cancel(cancel)
    begun, late = tmp_path / "begun", tmp_path / "late"
    command = f"touch {begun}; sleep 3; touch {late}"

    def stop_once_begun() -> None:
        while not begun.exists():
            time.sleep(0.01)
        cancel.request()

    threading.Thread(target=stop_once_begun, daemon=True).start()
    started = time.monotonic()
    with pytest.raises(TurnCancelledError):
        agent._invoke_tool_executor_cancellable(
            "shell_exec", {"name": "shell_exec", "execute": _shell_exec}, {"command": command}
        )
        agent._check_turn_cancel()

    assert time.monotonic() - started < 2.5
    assert not late.exists()
    assert cancel._closers == []
