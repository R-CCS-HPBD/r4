"""Loop provenance metadata for saved-loop publication exports (D-45)."""

from __future__ import annotations

from copy import deepcopy

from r4.research_loop.publish import build_publication
from r4.research_loop.state import ResearchLoopState


def test_build_publication_carries_loop_provenance_without_mutating_inputs() -> None:
    state = ResearchLoopState(
        loop_id="saved-loop-17",
        objective="Check the saved-loop publication metadata",
        domain="materials",
        iteration_number=6,
    )
    claims = [
        {
            "id": "claim-1",
            "statement": "The first claim remains first.",
            "evidence": [{"kind": "job_artifact", "ref": "artifact:artifact-1"}],
        },
        {
            "id": "claim-2",
            "statement": "The second claim remains second.",
            "evidence": [{"kind": "job_artifact", "ref": "artifact:artifact-2"}],
        },
    ]
    original_state = deepcopy(state)
    original_claims = deepcopy(claims)

    publication = build_publication(state, claims=claims)

    assert publication["loop_id"] == "saved-loop-17"
    assert publication["iteration"] == 6
    assert publication["untrusted"] is True
    assert publication["claims"] == original_claims
    assert state == original_state
    assert claims == original_claims
