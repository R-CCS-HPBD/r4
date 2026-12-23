"""Regression tests for feedforward research-domain detection."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from r4.companion.harness.guides import DOMAIN_HINTS, FeedforwardGuides


@pytest.mark.parametrize(
    ("content", "domain"),
    [
        ("DFT and VASP", "materials_science"),
        ("dFt and vAsP", "materials_science"),
        ("NetCDF and CMIP", "climate_science"),
        ("GPU and inference", "machine_learning"),
    ],
)
def test_keywords_match_case_insensitively(content, domain):
    guides = FeedforwardGuides()

    assert guides.detect_domain([{"content": content}]) == DOMAIN_HINTS[domain]["guidance"]
    assert guides.detected_domain == domain


def test_only_the_ten_most_recent_messages_are_scored():
    old_match = [{"content": "DFT VASP"}] + [
        {"content": f"unrelated message {index}"} for index in range(10)
    ]
    assert FeedforwardGuides().detect_domain(old_match) is None

    recent_match = [{"content": f"unrelated message {index}"} for index in range(10)] + [
        {"content": "DFT VASP"}
    ]
    guides = FeedforwardGuides()
    assert guides.detect_domain(recent_match) == DOMAIN_HINTS["materials_science"]["guidance"]


def test_dictionary_and_object_messages_are_supported():
    dictionary_guides = FeedforwardGuides()
    assert (
        dictionary_guides.detect_domain([{"content": "quantum espresso"}, {"content": "crystal"}])
        == DOMAIN_HINTS["materials_science"]["guidance"]
    )

    object_guides = FeedforwardGuides()
    assert (
        object_guides.detect_domain(
            [SimpleNamespace(content="quantum espresso"), SimpleNamespace(content="crystal")]
        )
        == DOMAIN_HINTS["materials_science"]["guidance"]
    )


def test_domain_requires_two_keyword_matches():
    guides = FeedforwardGuides()

    assert guides.detect_domain([{"content": "crystal"}]) is None
    assert guides.detected_domain is None
    assert (
        guides.detect_domain([{"content": "crystal lattice"}])
        == DOMAIN_HINTS["materials_science"]["guidance"]
    )


def test_equal_scores_use_domain_hint_insertion_order():
    guides = FeedforwardGuides()

    assert (
        guides.detect_domain([{"content": "seismic earthquake climate atmospheric"}])
        == DOMAIN_HINTS["seismology"]["guidance"]
    )
    assert guides.detected_domain == "seismology"


def test_cached_domain_returns_guidance_without_reading_new_messages():
    class ContentMustNotBeRead:
        @property
        def content(self):
            raise AssertionError("cached domain detection examined new messages")

    guides = FeedforwardGuides()
    guidance = DOMAIN_HINTS["materials_science"]["guidance"]
    assert guides.detect_domain([{"content": "crystal lattice"}]) == guidance

    assert guides.detect_domain([ContentMustNotBeRead()]) == guidance
    assert guides.detected_domain == "materials_science"


def test_reset_domain_clears_the_cache_and_allows_redetection():
    guides = FeedforwardGuides()
    assert (
        guides.detect_domain([{"content": "crystal lattice"}])
        == DOMAIN_HINTS["materials_science"]["guidance"]
    )

    guides.reset_domain()

    assert guides.detected_domain is None
    assert (
        guides.detect_domain([{"content": "seismic earthquake"}])
        == DOMAIN_HINTS["seismology"]["guidance"]
    )


def test_empty_and_non_dictionary_messages_remain_ignored():
    guides = FeedforwardGuides()

    assert guides.detect_domain([]) is None
    assert guides.detect_domain([None, {}, SimpleNamespace(content="")]) is None
    assert guides.detected_domain is None
