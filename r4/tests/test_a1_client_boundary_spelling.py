"""ADR-128 D-1: public client modules use the R4 and UMRS names."""

from r4 import client, observability


def test_client_and_observability_use_r4_umrs_names() -> None:
    """Module documentation distinguishes the client and its instrumentation."""
    client_docstring = client.__doc__
    observability_docstring = observability.__doc__

    assert client_docstring is not None
    assert observability_docstring is not None

    normalized_client = " ".join(client_docstring.split())
    normalized_observability = " ".join(observability_docstring.split())

    assert "R4 is the client interface to UMRS" in normalized_client
    assert "R4 instrumentation helpers" in normalized_observability

    for docstring in (normalized_client, normalized_observability):
        assert "RiVault AI platform" not in docstring
        assert "RiVault observability stack" not in docstring
