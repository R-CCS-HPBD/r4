"""Stored-result provenance on the pure loop round evidence builder (D-45.1)."""

from __future__ import annotations

from copy import deepcopy

import pytest

from r4.research_loop.round_evidence import EVIDENCE_REVIEW_SCORE, claim_evidence

DOC = {
    "run_id": "run-7",
    "result_path": "/local/run-7/result.json",
    "durable": {"home": "umrs", "required": True, "job_id": "job-umrs-7"},
}
REVIEW = {
    "winner_index": 1,
    "ranking": [{"index": 1, "score": 8.5}, {"index": 1, "score": 7}],
}
RESULT_URI = "s3://bucket/run-7-result"


def test_evidence_carries_result_uri_and_recorded_umrs_job():
    doc = deepcopy(DOC)
    review = deepcopy(REVIEW)

    items = claim_evidence(doc, review, content_uri=RESULT_URI)

    assert items == [
        {
            "kind": EVIDENCE_REVIEW_SCORE,
            "ref": "team_run:run-7#review/design-1",
            "run_id": "run-7",
            "design": 1,
            "score": score,
            "result_path": "/local/run-7/result.json",
            "content_uri": RESULT_URI,
            "job_ids": ["job-umrs-7"],
        }
        for score in (8.5, 7.0)
    ]
    assert doc == DOC and review == REVIEW

    items[0]["job_ids"].append("other-job")
    assert items[1]["job_ids"] == ["job-umrs-7"]


def test_evidence_omits_job_ids_when_the_run_recorded_none():
    doc = {**DOC, "durable": {"home": "umrs", "required": True, "job_id": None}}

    (item,) = claim_evidence(
        doc, {**REVIEW, "ranking": [REVIEW["ranking"][0]]}, content_uri=RESULT_URI
    )

    assert item["content_uri"] == RESULT_URI
    assert "job_ids" not in item


@pytest.mark.parametrize("durable", [None, "job-umrs-7", {"job_id": ""}, {}])
def test_evidence_omits_empty_uri_and_never_derives_a_job_id(durable):
    doc = {
        "run_id": "job-umrs-7",
        "result_path": DOC["result_path"],
        "job_id": "job-from-another-field",
        "durable": durable,
    }

    (item,) = claim_evidence(doc, {**REVIEW, "ranking": [REVIEW["ranking"][0]]}, content_uri="")

    assert item["run_id"] == "job-umrs-7"
    assert item["result_path"] == DOC["result_path"]
    assert "content_uri" not in item
    assert "job_ids" not in item
