"""autodev's medic (ADR-133): checks, diagnoses and repairs the line from outside.

Every command goes to a scripted fake; nothing runs systemctl, journalctl, git
or gh, and nothing leaves the temporary directory.
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest

from tools.autodev import cli, config, health, medic, planner, retro, tasks
from tools.autodev.github import GitHub
from tools.autodev.gitops import Git
from tools.autodev.shell import Result, Runner

#: Noon (UTC) of the day the tests run: the line's own logs are read against
#: the real clock, and a day's caps must not cross midnight within a test.
NOW = time.time() // 86400 * 86400 + 43200
BREAKER_WHY = "breaker: 5 attempts on 4 task(s) in a row ended without a pull request (last: x)"


def make_config(tmp_path: Path, **medic_table) -> config.Config:
    return config.from_dict(
        {
            "checkout": str(tmp_path / "checkout"),
            "state_dir": str(tmp_path / "state"),
            "queue": "owner/parent",
            "source": "site",
            "trusted_authors": ["maintainer"],
            "repos": {"parent": {"slug": "owner/parent"}},
            "cleanup": {"swap_watch_percent": 0},
            "medic": medic_table,
        }
    )


class Host(Runner):
    """A scripted host: systemd, the journal, git and GitHub."""

    def __init__(self) -> None:
        self.calls: list[list[str]] = []
        self.texts: list[str] = []
        self.service = {"ActiveState": "active", "NRestarts": "0", "ActiveEnterTimestamp": ""}
        self.journal: list[tuple[float, str]] = [(NOW - 60, "tick")]
        self.issues: dict[str, list[dict]] = {}
        self.status = ""
        self.behind = "0"

    def run(self, argv, **kwargs):
        argv = list(argv)
        self.calls.append(argv)
        self.texts.append(str(kwargs.get("stdin") or ""))
        answer = {
            "systemctl": self._systemctl,
            "journalctl": self._journalctl,
            "git": self._git,
            "gh": self._gh,
        }.get(argv[0])
        return answer(argv) if answer else Result(127, "", "not here")

    def _systemctl(self, argv):
        if argv[2] == "show":
            return Result(0, "\n".join(f"{k}={v}" for k, v in self.service.items()))
        return Result(0, "")

    def _journalctl(self, _argv):
        return Result(
            0, "\n".join(f"{at:.6f} host python3[1]: {text}" for at, text in self.journal)
        )

    def _git(self, argv):
        if "status" in argv:
            return Result(0, self.status)
        if "rev-list" in argv:
            return Result(0, self.behind + "\n")
        if "symbolic-ref" in argv:
            return Result(0, "main\n")
        return Result(0, "")

    def _gh(self, argv):
        if argv[1:3] == ["issue", "list"]:
            label = argv[argv.index("--label") + 1]
            return Result(0, json.dumps(self.issues.get(label, [])))
        if argv[1:3] == ["issue", "create"]:
            return Result(0, f"https://github.com/owner/parent/issues/{700 + len(self.made())}\n")
        return Result(0, "")

    def said(self, *prefix: str) -> list[list[str]]:
        return [call for call in self.calls if call[: len(prefix)] == list(prefix)]

    def made(self) -> list[list[str]]:
        return self.said("gh", "issue", "create")

    def restarts(self) -> list[list[str]]:
        return self.said("systemctl", "--user", "restart")

    def writes(self) -> list[list[str]]:
        """Every call that changes something outside the state directory."""
        changing = (("gh", "issue", "create"), ("gh", "issue", "comment"), ("gh", "issue", "close"))
        changing += (("gh", "issue", "edit"), ("gh", "label", "create"))
        found = [c for c in self.calls if tuple(c[:3]) in changing]
        return found + self.restarts() + [c for c in self.calls if "merge" in c or "fetch" in c]


class Clock:
    def __init__(self) -> None:
        self.now = NOW

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def ward(tmp_path):
    """A medic pass over a fake host, with a scripted diagnosing turn."""
    cfg = make_config(tmp_path)
    cfg.state_dir.mkdir(parents=True)
    host, clock, asked = Host(), Clock(), []
    answers: list[tuple[dict, list, str]] = []

    def diagnose(_h, facts, found):
        asked.append(dict(found))
        return answers.pop(0) if answers else ({}, [], "fetch failed")

    hands = medic.Hands(cfg, host, GitHub(host), Git(host), None, clock, lambda _c: (50, 10, 0))
    hands.diagnose = diagnose
    return hands, host, clock, asked, answers


def _pause(cfg, reason, until=None):
    cfg.pause_file.write_text(json.dumps({"reason": reason, "until": until}))


def _said(why: str, *kinds: str) -> tuple[dict, list, str]:
    actions = [{"kind": kind, "why": "w"} for kind in kinds]
    return {"cause": why, "evidence": ["journal: x"], "actions": actions}, [], ""


# ── the rules ────────────────────────────────────────────────────────────────

_RUN = {"kind": "failed", "code": "gate_failed", "at": NOW - 600}


@pytest.mark.parametrize(
    ("facts", "key"),
    [
        ({"state": "failed"}, "down"),
        ({"restarts": 3}, "down"),
        ({"journal_at": NOW - 21 * 60, "ready": 2, "running": 0}, "silent"),
        ({"journal_at": NOW - 61 * 60, "ready": 0, "running": 2}, "silent"),
        ({"pause": {"reason": BREAKER_WHY}}, "breaker"),
        ({"ready": 3, "active_since": NOW - 7200, "last_start": NOW - 3700}, "idle"),
        ({"drain_since": NOW - 3 * 3600}, "draining"),
        (
            {"outcomes": (*[{**_RUN, "kind": "infra"}] * 3, *[{**_RUN, "code": "timeout"}] * 2)},
            "failing",
        ),  # fmt: skip
        ({"outcomes": (_RUN, _RUN, _RUN)}, "no_output"),
        ({"changes": "M r4/x.py"}, "checkout"),
        ({"refused": "/c not moved to origin/main: it is not on main", "behind": 4}, "checkout"),
        ({"disk_free": 5}, "host"),
        ({"inodes": 95}, "host"),
        ({"swap": 97}, "host"),
    ],
)
def test_each_rule_names_its_symptom(facts, key):
    quiet = {"state": "active", "journal_at": NOW - 60, "active_since": NOW - 9000}
    found = medic.symptoms(medic.Facts(now=NOW, slots=4, **{**quiet, **facts}))
    assert key in found and found[key]


def test_a_quiet_working_line_has_no_symptom():
    rows = ({**_RUN, "kind": "pr"}, _RUN, _RUN, _RUN)
    facts = medic.Facts(
        now=NOW, state="active", journal_at=NOW - 60, active_since=NOW - 9000,
        last_start=NOW - 300, ready=4, running=2, slots=4, outcomes=rows,
    )  # fmt: skip
    assert medic.symptoms(facts) == {}


def test_a_draining_line_is_not_reported_silent():
    facts = {
        "state": "active",
        "journal_at": NOW - 61 * 60,
        "active_since": NOW - 2 * 3600,
        "ready": 12,
        "running": 1,
        "slots": 4,
    }
    draining = medic.Facts(now=NOW, drain_since=NOW - 3 * 3600, **facts)
    assert "silent" not in medic.symptoms(draining)
    assert "silent" in medic.symptoms(medic.Facts(now=NOW, **facts))


def test_idle_is_not_reported_during_a_young_drain_but_an_old_drain_is():
    young = medic.Facts(now=NOW, state="active", ready=3, drain_since=NOW - 3600)
    assert "idle" not in medic.symptoms(young) and "draining" not in medic.symptoms(young)
    old = medic.Facts(now=NOW, state="active", ready=3, drain_since=NOW - 3 * 3600)
    assert {"idle", "draining"} <= set(medic.symptoms(old))


def test_failing_names_the_turns_that_looped(tmp_path):
    record = tmp_path / "ad-12-1"
    record.mkdir()
    reads = [f"r4 -p: tool file_read -> ok: part {n % 3}" for n in range(120)]
    (record / "activity.log").write_text("\n".join(reads), encoding="utf-8")
    (record / "report.json").write_text(json.dumps({"status": "timeout", "modified_files": []}))
    looped = medic._attempt(record)
    assert (looped.calls, looped.distinct, looped.looping) == (120, 3, True)
    rows = tuple({**_RUN, "code": "timeout"} for _ in range(5))
    text = medic.symptoms(medic.Facts(now=NOW, outcomes=rows, attempts=(looped,)))["failing"]
    assert "timeout 5" in text and "ad-12-1" in text


# ── facts from the host ──────────────────────────────────────────────────────


def test_facts_are_read_from_systemd_the_journal_git_and_the_queue(ward):
    hands, host, _clock, _asked, _answers = ward
    host.journal = [
        (NOW - 5000, "own code changed on the base branch: starting nothing new until idle"),
        (NOW - 4000, "task 7: attempt 2 started (ad-7-2)"),
        (NOW - 3000, "/home/x/autodev/r4 not moved to origin/main: it has local changes: M a"),
        (NOW - 1500, "task 9: not moved to autodev:ready: gh failed"),
        (NOW - 1200, "tick"),
    ]
    host.issues = {tasks.READY: [{"number": 1}, {"number": 2}], tasks.RUNNING: [{"number": 3}]}
    host.status, host.behind = " M r4/x.py\n", "3"
    started = {"at": NOW - 4500, "kind": "start"}
    (hands.cfg.state_dir / health.LOG_NAME).write_text(json.dumps(started) + "\n")
    facts = medic.look(hands, {})
    assert (facts.state, facts.ready, facts.running, facts.behind) == ("active", 2, 1, 3)
    assert facts.journal_at == pytest.approx(NOW - 1200)
    assert facts.last_start == pytest.approx(NOW - 4000)
    assert facts.refused.startswith("/home/x/autodev/r4 not moved")
    assert facts.drain_since == 0.0, "the line started after the drain line: it is over"
    assert facts.active_since == NOW - 4500 and facts.restarts == 0
    assert facts.changes == "M r4/x.py"


def test_restarts_in_the_hour_come_from_systemds_counter_across_passes():
    state: dict = {}
    assert medic.restarts(state, 4, 0, NOW - 1800) == 0
    assert medic.restarts(state, 7, 0, NOW) == 3
    assert medic.restarts(state, 7, 0, NOW + 3600) == 0, "older samples leave the hour"


def test_systemds_timestamp_is_read_as_local_time():
    expected = time.mktime(time.strptime("2026-12-22 01:02:03", "%Y-%m-%d %H:%M:%S"))
    assert medic.stamp("Tue 2026-12-22 01:02:03 JST") == expected
    assert medic.stamp("") == medic.stamp("n/a") == 0.0


# ── a pass ───────────────────────────────────────────────────────────────────


def test_a_healthy_line_costs_no_turn_takes_no_action_and_closes_the_issue(ward):
    hands, host, _clock, asked, _answers = ward
    host.issues = {medic.LABEL: [{"number": 42}]}
    assert medic.check(hands) is None
    assert asked == [] and host.restarts() == [] and host.made() == []
    assert host.said("gh", "issue", "close", "42")


def test_a_persons_pause_means_the_medic_does_nothing(ward):
    hands, host, _clock, asked, _answers = ward
    host.service["ActiveState"] = "failed"
    _pause(hands.cfg, "paused by hand")
    assert medic.check(hands) is None
    assert asked == [] and host.writes() == [] and hands.cfg.pause_file.exists()


def test_a_breaker_pause_is_ended_when_the_diagnosis_says_resume(ward):
    hands, host, _clock, asked, answers = ward
    _pause(hands.cfg, BREAKER_WHY, until=NOW + 1800)
    answers.append(_said("The endpoint refused requests over its parallel limit.", "resume"))
    found = medic.check(hands)
    assert list(asked[0]) == ["breaker"] and not hands.cfg.pause_file.exists()
    assert found.done == [("resume", found.done[0][1])] and "removed" in found.done[0][1]
    text = host.made()[0]
    assert medic.LABEL in text
    body = next(t for t in _stdin(host) if "**Cause:** The endpoint refused" in t)
    assert "`resume`: the breaker's PAUSE file removed" in body


def _stdin(host: Host) -> list[str]:
    return host.texts


def test_resume_never_removes_a_persons_pause(ward):
    hands, _host, _clock, _asked, answers = ward
    _pause(hands.cfg, BREAKER_WHY, until=NOW + 1800)

    def turned(_h, _facts, _found):
        _pause(hands.cfg, "the maintainer looks at it")  # written during the turn
        return _said("c", "resume")

    hands.diagnose = turned
    found = medic.check(hands)
    assert "not the breaker's" in found.done[0][1]
    assert json.loads(hands.cfg.pause_file.read_text())["reason"] == "the maintainer looks at it"
    p = medic.Pass({"x": "y"})
    facts = medic.Facts(now=NOW, pause={"reason": "by hand"})
    assert medic.act(hands, "resume", facts, p, {}) == "no breaker pause stands"


def test_a_down_service_without_a_model_is_restarted_once_not_twice_within_two_hours(ward):
    hands, host, clock, asked, _answers = ward
    host.service["ActiveState"] = "failed"
    first = medic.check(hands)
    assert len(host.restarts()) == 1 and "fetch failed" in first.why and asked
    clock.now += 30 * 60
    second = medic.check(hands)
    assert len(host.restarts()) == 1
    assert second.done == [("restart", "restarted less than 120 min ago")]


def test_each_action_stops_at_its_daily_cap(tmp_path, ward):
    hands, _host, clock, _asked, answers = ward
    hands.cfg = make_config(tmp_path, resume_per_day=2, escalate_after=0, diagnose_every_min=0)
    for _ in range(3):
        _pause(hands.cfg, BREAKER_WHY, until=clock.now + 1800)
        answers.append(_said("Rate limited.", "resume"))
        found = medic.check(hands)
        clock.now += 15 * 60
    assert found.done == [("resume", "daily cap reached")] and hands.cfg.pause_file.exists()


def test_a_symptom_that_stays_after_two_actions_goes_to_the_maintainer(ward):
    hands, host, clock, asked, answers = ward
    hands.cfg = make_config(hands.cfg.state_dir.parent, diagnose_every_min=0)
    host.issues = {medic.LABEL: [{"number": 77}]}
    for _ in range(3):
        _pause(hands.cfg, BREAKER_WHY, until=clock.now + 1800)
        answers.append(_said("Rate limited.", "resume"))
        found = medic.check(hands)
        clock.now += 15 * 60
    assert found.escalated == ["breaker"] and found.done == [] and len(asked) == 2
    assert hands.cfg.pause_file.exists(), "no third action"
    assert ["gh", "issue", "edit", "77", "--repo", "owner/parent", "--add-label", tasks.HOLD] in (
        host.calls
    )
    medic.check(hands)
    assert len(asked) == 2, "held for 12 h: no turn, no action"


def test_unknown_action_kinds_are_ignored(ward):
    hands, host, _clock, _asked, answers = ward
    _pause(hands.cfg, BREAKER_WHY, until=NOW + 1800)
    diagnosis = {
        "cause": "c",
        "actions": [{"kind": "rm -rf ~"}, {"kind": "deploy"}, {"kind": "resume"}, "restart"],
    }
    answers.append((diagnosis, [], ""))
    found = medic.check(hands)
    assert [kind for kind, _ in found.done] == ["resume"] and host.restarts() == []


def test_a_restart_is_refused_while_attempts_run_on_a_live_service(ward):
    hands, host, _clock, _asked, answers = ward
    host.issues = {tasks.RUNNING: [{"number": 3}]}
    host.status = " M x"
    answers.append(_said("c", "restart"))
    found = medic.check(hands)
    assert host.restarts() == [] and "drains by itself" in found.done[0][1]


def test_refresh_moves_a_clean_checkout_and_its_submodules_only(ward):
    hands, host, _clock, _asked, answers = ward
    host.journal += [(NOW - 30, "/c not moved to origin/main: it is not on main")]
    host.behind = "2"
    facts = medic.look(hands, {})
    p = medic.Pass(medic.symptoms(facts))
    host.behind = "0"
    said = medic.act(hands, "refresh", facts, p, {})
    assert "submodules" in said and host.said("git", "submodule", "update")
    host.calls.clear()
    dirty = medic.Facts(now=NOW, changes="M a.py")
    assert "local changes" in medic.act(hands, "refresh", dirty, p, {})
    assert host.said("git", "submodule", "update") == []


def test_repair_tasks_are_filed_first_and_only_when_the_diagnosis_asks(ward):
    hands, host, _clock, _asked, answers = ward
    host.service["ActiveState"] = "failed"
    item = {"title": "Fix", "repo": "parent", "validate": "true", "body": "b", "replaces": ""}
    answers.append((_said("A bug.", "task", "restart")[0], [item], ""))
    medic.check(hands)
    labels = host.made()[0]
    assert tasks.PRIORITY in labels and tasks.READY in labels


def test_a_dry_run_changes_nothing(ward):
    hands, host, _clock, asked, _answers = ward
    host.service["ActiveState"] = "failed"
    _pause(hands.cfg, BREAKER_WHY, until=NOW + 1800)
    found = medic.check(hands, dry_run=True)
    assert asked == [] and host.writes() == [] and hands.cfg.pause_file.exists()
    assert ("restart", "would be done (dry run)") in found.done
    assert not (hands.cfg.state_dir / medic.STATE_NAME).exists()


def test_the_same_symptoms_are_not_diagnosed_again_within_the_hour(ward):
    hands, host, clock, asked, answers = ward
    host.service["ActiveState"] = "failed"
    answers.append(_said("Crashed.", "report"))
    medic.check(hands)
    clock.now += 15 * 60
    again = medic.check(hands)
    assert len(asked) == 1 and "diagnosed less than 60 min ago" in again.why


# ── the turn, the settings and the command ───────────────────────────────────


def test_the_turn_reads_the_plan_and_tries_tasks_only_for_a_task_action(ward, monkeypatch):
    hands, _host, _clock, _asked, _answers = ward
    seen, plans = [], []
    task = {"title": "Fix it", "repo": "parent", "validate": "pytest -q", "goal": "g", "scope": []}

    def turn(_cfg, _git, _seats, prefix, text, then):
        seen.append((prefix, text))
        plan = {"diagnosis": plans.pop(0), "tasks": [task]}
        return then(plan, hands.cfg.repos["parent"], Path()), ""

    monkeypatch.setattr(planner, "_turn", turn)
    monkeypatch.setattr(planner, "tried", lambda _r, _repo, _tree, items: (items, {}))
    facts = medic.Facts(now=NOW, state="failed")
    for asked, filed in (("task", 1), ("report", 0)):
        plans.append({"cause": "c", "actions": [{"kind": asked}]})
        diagnosis, items, why = medic.model_turn(hands, facts, {"down": "The service is failed."})
        assert (diagnosis["cause"], len(items), why) == ("c", filed, "")
    assert seen[0][0] == "ad-medic-" and "`down`: The service is failed." in seen[0][1]
    assert "Actions the medic may take" in seen[0][1] and "Evidence the medic" in seen[0][1]


def test_medic_settings_have_defaults_and_refuse_what_is_wrong(tmp_path):
    m = make_config(tmp_path).medic
    assert m.enabled and m.actions == ("resume", "restart", "refresh", "task")
    assert (m.restart_every_min, m.escalate_after, m.hold_hours) == (120, 2, 12)
    for table, message in (
        ({"surprise": 1}, "unknown key"),
        ({"actions": ["deploy"]}, "actions are some of"),
        ({"restart_per_day": -1}, "non-negative"),
        ({"enabled": "yes"}, "true or false"),
    ):
        with pytest.raises(config.ConfigError, match=message):
            make_config(tmp_path, **table)
    assert config.load(Path(config.__file__).with_name("config.example.toml")).medic.enabled


def test_a_switched_off_medic_does_nothing_and_the_command_parses(tmp_path, capsys):
    cfg = make_config(tmp_path, enabled=False)
    assert medic.main(cfg, Host()) == 0 and "switched off" in capsys.readouterr().out
    args = cli._parser().parse_args(["medic", "--dry-run", "--diagnose"])
    assert (args.action, args.dry_run, args.diagnose) == ("medic", True, True)


def test_outcomes_are_read_from_the_lines_own_log(tmp_path):
    cfg = make_config(tmp_path)
    retro.record(cfg, {"kind": "infra", "code": "worker_not_run"})
    assert medic._bad(retro.rows(cfg, 1)[0])
