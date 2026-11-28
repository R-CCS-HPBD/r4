# Tutorial hand-off kit — the human tasks before the event

Dated 2026-11-23 · R4 + UMRS tutorial, Parts 1–2 on the local stand-alone
stack (`./r4-local up`, `./r4-local check --tutorial`).

The handbook (`../en/`, `../ja/`) and the deck are ready. What is left
needs people: attendees who install, testers on the platforms nobody has
run yet (macOS, Windows 11 + WSL2), and a native reader of the Japanese
text. This folder holds the material the maintainer sends them. Nothing
here is sent automatically.

| File | For | What it is |
|---|---|---|
| [prework-email.en.md](prework-email.en.md) | attendees (EN) | Ready-to-send announcement: what the tutorial is, which machine works, the pre-work steps (pointing at `00-prework.md`), the self-check and what to send back |
| [prework-email.ja.md](prework-email.ja.md) | attendees (JA) | The same announcement in Japanese (polite business register, written for the reader, not translated line by line) |
| [tester-script.md](tester-script.md) | testers on macOS and Windows WSL2 | Step-by-step run of the pre-work, Lab 1.1 and Lab 2.2 with a stopwatch, the platform caveats already known to the repository, and what to capture on failure |
| [tester-report-template.md](tester-report-template.md) | testers | The form they fill in and send back |
| [ja-review-checklist.md](ja-review-checklist.md) | a native Japanese reviewer | Scope, the term table drawn from the current `ja/` text, what to check, how to report, and the passages most likely to need work |

## Placeholders to fill before sending

| Placeholder | Where | Fill with |
|---|---|---|
| `<REPO_URL>` | both e-mails, tester script | the repository attendees clone. `00-prework.md` §2 clones `https://github.com/R-CCS-HPBD/r4.git` (the public export); the link must point at the same repository |
| `<CONTACT>` | both e-mails, tester script, report template | the support channel or address |
| `<EVENT_NAME>`, `<EVENT_DATE>`, `<VENUE>` | both e-mails | the event line (also on slide 1 of the deck) |
| `<REPLY_BY>` | both e-mails | the date by which attendees report a failure (suggested: T−5) |
| `<REPORT_BY>` | tester script | the date testers send their report (suggested T−17; at the latest T−10) |
| `<REVIEW_BY>` | ja review checklist | the date the review is due |

Also fill the bracketed support line at the end of `../en/00-prework.md`
and `../ja/00-prework.md` (`[support channel / e-mail — to be announced]`,
`[サポート窓口 / メールアドレス — 後日案内]`): the e-mail points attendees at
that page.

## Order and lead times

T = the event day. The facilitator guide asks for the announcement "about
two weeks ahead" (`../en/03-facilitator-guide.md`, "Before the event");
one week is the floor.

| When | Who | Step |
|---|---|---|
| T−28 or earlier | maintainer | Preconditions below; send `ja-review-checklist.md` to the reviewer (allow a week; the Japanese pages, the e-mail and the deck notes are the scope) |
| T−24 | maintainer | Send `tester-script.md` + `tester-report-template.md` to at least one macOS (Apple silicon) and one Windows 11 + WSL2 tester |
| T−17 (target) | testers | Pre-work + Lab 1.1 (+ Lab 2.2) done and reported (`<REPORT_BY>`) |
| T−17 to T−15 | maintainer | Fold tester and reviewer findings into the handbook; publish the export the attendees will clone |
| **T−14** (floor T−7) | maintainer | Send `prework-email.en.md` / `.ja.md` |
| **T−10 at the latest** | testers | Last useful date for a tester run: a fix found later rarely reaches attendees before they install. Send any fix as a short follow-up to the announcement |
| T−5 | attendees | Reply-by date for failures (`<REPLY_BY>`) |
| T−3 | maintainer | Triage the tables received; prepare the offline mirror the guide lists |
| T | everyone | The 5-minute check (`00-prework.md` §4) |

For the 1.5 h Hyogo lecture (2026-12-03 in the facilitator guide's Timings
table) the labs are a live demo by the presenter; the pre-work e-mail is for
courses where attendees run the labs on their own laptops. T−10 for that
date is 2026-11-23.

## Preconditions (maintainer, before T−24)

Checked against the facilitator guide's "Before the event" list and the
code on 2026-11-23:

1. **The clone attendees get has the 2026-11-23 code.** `./r4-local check
   --tutorial` (`deploy/standalone/lib/tutorial_check.sh`) and the
   handbook's 7B prompts landed on 2026-11-23; an older public export
   answers `check --tutorial` with a usage error. Confirm the public export
   ran after that date before sending anything.
2. **The stand-alone image is re-pinned**: done 2026-11-23 (umrs
   `cf437b53`, digest `sha256:257766…3b52` in `deploy/standalone/compose.yaml`).
   `00-prework.md` no longer tells attendees to expect the "predates
   umrs-docmodels" / "has no umrs.extensions entry points" warnings; a tester
   who sees either is running an old image (report it).
3. **The support line** in `00-prework.md` (EN and JA) is filled.
4. **The venue network** reaches the ISC FDSN service (facilitator guide:
   the `fetch_isc_picks.py` line must end with `25 stations within 2.5°;
   farthest JHT at 268 km`).

## After the reports come back

- A FAIL row in an attendee's table: the row's DETAIL column names the fix
  in most cases (`deploy/standalone/lib/tutorial_check.sh`). For
  `stack doctor`, ask for `./r4-local doctor` as well.
- A tester failure that is a platform caveat: add it to
  `../en/00-prework.md` and `../ja/00-prework.md` (and to the
  `deploy/standalone/README.md` "Not yet run live" list when a path has now
  run live). Change the "best effort" row of `00-prework.md` §1 only after a
  fresh-machine run passed.
- Reviewer findings: apply to `../ja/*.md`; deck notes live in the
  `(EN, JA)` tuples of `../slides/slides_*.py` (rebuild with
  `.venv/bin/python docs/tutorial/slides/build_tutorial_deck.py`, then run
  `docs/tutorial/slides/check_deck.py`).
