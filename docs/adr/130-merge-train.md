# ADR-130: The development line tests what it merges on top of the current base

**Status:** Accepted (2026-12-19, maintainer: "please decide by yourself. the priority is to make autonomous completely, speed, accuracy", on the decisions of the merge train plan); M1 and M2 built with this record, M3 to M5 in waves
**Date:** 2026-12-19
**Relates to:** ADR-126 (the unattended development line), its D-21 (a red base is repaired) and D-26 (landing); ADR-107 (code and configuration split).

## Context

On 2026-12-19 two of the line's pull requests, each green on its own branch and touching no file in common, merged five minutes apart and failed four tests on `main` together (tasks 2254 and 2253). Every open pull request went red and the line merged nothing until main was repaired. ADR-126 D-21e/f now find such a red base within minutes and file its repair, but do not prevent it. Preventing it means testing each change on the base it lands on. GitHub's merge queue does that, but GitHub offers it only to organization-owned repositories, and `mnagaso/r4` is a private repository of a user account. The line merged 210 pull requests in the 24 hours before (median 8 an hour, peak 19); CI on a pull request takes a median 5 minutes (90th percentile 8); there are 9 self-hosted runners.

## Decision

- **D-1. The queue is the line's** (MT-D1). Where `train_size` > 0 for a repository, a pull request the line would merge is not merged at once: it waits for a train.
- **D-2. A train is up to `train_size` pull requests merged onto the current base** (MT-D2), repairs and priority tasks first, then the oldest. A member that does not merge cleanly with the others waits for the next train. After a red train the line bisects it: the next train is the first half of its members, then each green half clears its members and a red half is halved again, until the member that fails on the base is red alone (D-5); new pull requests wait until then, then trains are full again. *(Amended 2026-12-20: it was "trains of one until one is green again"; a green first member ended that, and the culprit rode the next train of four three times.)*
- **D-3. A train is tested as a draft pull request** (MT-D3) from the branch `autodev-train/<n>` into the base, labelled `autodev:train`. CI already runs on pull requests, so the workflow is unchanged. The train's body records the base commit and each member's head; the line keeps no other state, so a restart loses nothing.
- **D-4. A green train lands each member pinned to the head it tested**, in its order, only when the base has not moved and no member's head changed since the train was built. Otherwise the train is closed and built again; nothing tested on another base lands. The train pull request itself is never merged.
- **D-5. A member red alone is brought up to date with the base.** Its own checks then fail with the real error and the line's fix attempt takes it, as for any red pull request. One that cannot be brought up to date is left out until its head changes.
- **D-6. Fast path** (MT-D5): a ready pull request whose head already holds the current base was tested on it; it merges without a train, one per round.
- **D-7. No train on a red base.** While a watched workflow (ADR-126 D-21e) fails on the base, no train is built; the repair goes first.
- **D-8. Everything the line merges goes through it** (MT-D4): its own pull requests now (M1, M2), labelled and `land_ready` pull requests, UMRS `devel` included, in M3.
- **D-9. Switched in the operations repository** (MT-D6): `train_size` per repository (0, the default, is off; at most 8). Without a train, the line's own merges are now pinned to the head whose checks it read as well (an open follow-up of ADR-126 D-26).
- **D-10. Kept or rolled back by numbers, without a person** (M4, M5): the train stays on unless merges per day fall below 90 % of the 2026-12-18 baseline (210), or the median time from ready to merged exceeds 30 minutes; then `train_size` goes back to 0 through an r4-ops change. *(2026-12-20: both numbers were breached from 23:00 to 02:00 UTC, by a red base (#2662, repaired by #2676) and the trains-of-one rule (#2690, then the bisection above). Decided by the line's session, with the maintainer's delegation of 2026-12-19: the train is kept, at `train_size = 8`, and the numbers are measured again from the bisection's landing; going to 0 would bring back the 2026-12-19 failure of two pull requests that pass alone and fail together.)*

## Consequences

- Two changes that pass alone and fail together are found in the train, before either lands; the base stays green except through a person's merge by hand or a flaky test, which D-21e/f still catch.
- One more CI run per train: about 4 an hour at the median, on 9 runners.
- A train of 4 takes one CI run (5 to 8 minutes) for up to 4 merges: 30 to 40 merges an hour at most, above the peak of 19. A quiet hour's merges take the fast path.
- The train's merge commit is never merged, so it is not gated; each member was gated and reviewed on its own.

## Evidence

`tests/test_autodev.py`: `test_train_merges_its_members_only_after_they_pass_together`, `test_red_train_goes_one_at_a_time_and_a_member_red_alone_is_brought_up_to_date`, `test_a_red_train_is_halved_until_the_culprit_is_alone_then_trains_are_full`, `test_train_on_a_base_that_moved_is_built_again_and_merges_nothing`, `test_pull_request_tested_on_the_current_base_merges_without_a_train`, `test_no_train_is_built_on_a_red_base`, `test_without_a_train_the_line_merges_pinned_to_the_checked_head`, `test_train_record_is_read_back_and_foreign_pull_requests_are_not_trains`, `test_train_size_is_bounded`, and `test_train_tree_merges_the_members_that_fit_and_pushes_them` (a real git repository: two members merge, one that conflicts waits).
