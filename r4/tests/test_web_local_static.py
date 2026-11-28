"""The web app's files for ``r4 web`` (lane UX-W3, task w3-07).

A built single-page app is served under ``/app/`` with client routes
falling back to ``index.html``; without one, a placeholder page. Nothing
outside the directory is ever served.
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from r4.web_local import static
from r4.web_local.seam import HttpResponse


@pytest.fixture
def site(tmp_path: Path) -> Path:
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<!doctype html><title>app</title>", encoding="utf-8")
    (root / "assets" / "main.js").write_text("console.log(1)", encoding="utf-8")
    (root / "assets" / "app.css").write_text("body{}", encoding="utf-8")
    (root / "assets" / "x y.txt").write_text("spaced", encoding="utf-8")
    (tmp_path / "secret.txt").write_text("secret", encoding="utf-8")
    return root


def _ok(response: HttpResponse) -> None:
    assert response.status == 200
    assert response.header("cache-control") == "no-cache"


def _not_found(response: HttpResponse) -> None:
    assert response.status == 404
    assert response.body == b"not found"
    assert response.header("content-type") == "text/plain; charset=utf-8"


# -- content_type -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("index.html", "text/html; charset=utf-8"),
        ("a.JS", "text/javascript; charset=utf-8"),
        ("a.mjs", "text/javascript; charset=utf-8"),
        ("a.css", "text/css; charset=utf-8"),
        ("a.json", "application/json"),
        ("a.js.map", "application/json"),
        ("a.svg", "image/svg+xml"),
        ("a.png", "image/png"),
        ("a.jpg", "image/jpeg"),
        ("a.jpeg", "image/jpeg"),
        ("favicon.ico", "image/x-icon"),
        ("f.woff2", "font/woff2"),
        ("r.txt", "text/plain; charset=utf-8"),
        ("blob.bin", "application/octet-stream"),
        ("noext", "application/octet-stream"),
    ],
)
def test_content_type(name: str, expected: str) -> None:
    assert static.content_type(name) == expected


# -- placeholder --------------------------------------------------------------------


def test_placeholder_page_is_plain_html() -> None:
    page = static.placeholder_page().decode("utf-8")
    assert page.lower().startswith("<!doctype html>")
    assert f"<title>{static.PLACEHOLDER_TITLE}</title>" in page
    assert "--static" in page
    lowered = page.lower()
    for banned in ("<script", "style=", "http://", "https://"):
        assert banned not in lowered


@pytest.mark.parametrize("path", ["/app/", "/app/s/abc", "/app/assets/main.js"])
def test_placeholder_without_root(path: str) -> None:
    response = static.serve(None, path)
    _ok(response)
    assert response.header("content-type") == "text/html; charset=utf-8"
    assert response.body == static.placeholder_page()


def test_placeholder_when_root_is_missing(tmp_path: Path) -> None:
    response = static.serve(tmp_path / "nope", "/app/")
    _ok(response)
    assert response.body == static.placeholder_page()


# -- redirects and refusals ----------------------------------------------------------


@pytest.mark.parametrize("path", ["/", "/app"])
def test_root_redirects_to_app(site: Path, path: str) -> None:
    response = static.serve(site, path)
    assert response.status == 302
    assert response.header("location") == "/app/"


@pytest.mark.parametrize("method", ["POST", "PUT", "DELETE"])
def test_other_methods_are_refused(site: Path, method: str) -> None:
    response = static.serve(site, "/app/", method)
    assert response.status == 405
    assert response.header("allow") == "GET, HEAD"


@pytest.mark.parametrize("path", ["/other", "/apps/x", "/favicon.ico", "/gw/x"])
def test_paths_outside_app_are_not_found(site: Path, path: str) -> None:
    _not_found(static.serve(site, path))


@pytest.mark.parametrize(
    "path",
    [
        "/app/../secret.txt",
        "/app/assets/../../secret.txt",
        "/app/%2e%2e/secret.txt",
        "/app/..%2fsecret.txt",
        "/app/%2fetc/passwd",
        "/app//etc/passwd",
        "/app/assets%5c..%5c..%5csecret.txt",
        "/app/index.html%00.js",
    ],
)
def test_traversal_is_refused(site: Path, path: str) -> None:
    _not_found(static.serve(site, path))


def test_symlink_escape_is_refused(site: Path, tmp_path: Path) -> None:
    os.symlink(tmp_path / "secret.txt", site / "leak.txt")
    _not_found(static.serve(site, "/app/leak.txt"))


# -- files ---------------------------------------------------------------------------


def test_index_for_app_root(site: Path) -> None:
    response = static.serve(site, "/app/")
    _ok(response)
    assert response.body == b"<!doctype html><title>app</title>"
    assert response.header("content-type") == "text/html; charset=utf-8"


def test_asset_with_type(site: Path) -> None:
    response = static.serve(site, "/app/assets/main.js")
    _ok(response)
    assert response.body == b"console.log(1)"
    assert response.header("content-type") == "text/javascript; charset=utf-8"


def test_percent_encoded_name(site: Path) -> None:
    response = static.serve(site, "/app/assets/x%20y.txt")
    _ok(response)
    assert response.body == b"spaced"


@pytest.mark.parametrize("path", ["/app/s/abc", "/app/s/abc/t/k1", "/app/settings"])
def test_client_routes_fall_back_to_index(site: Path, path: str) -> None:
    response = static.serve(site, path)
    _ok(response)
    assert response.body == b"<!doctype html><title>app</title>"


@pytest.mark.parametrize("path", ["/app/assets/missing.js", "/app/nope.png"])
def test_missing_files_with_extension_are_not_found(site: Path, path: str) -> None:
    _not_found(static.serve(site, path))


def test_directory_without_fallback_index(tmp_path: Path) -> None:
    root = tmp_path / "bare"
    (root / "assets").mkdir(parents=True)
    _not_found(static.serve(root, "/app/s/abc"))
    _not_found(static.serve(root, "/app/"))


def test_head_has_headers_and_no_body(site: Path) -> None:
    response = static.serve(site, "/app/assets/app.css", "HEAD")
    _ok(response)
    assert response.body == b""
    assert response.header("content-type") == "text/css; charset=utf-8"


def test_symlink_loop_is_not_found(site: Path) -> None:
    # A loop in the served tree must give 404, not an exception (integrator fix).
    os.symlink(site / "loop", site / "loop")
    _not_found(static.serve(site, "/app/loop.js"))
    _not_found(static.serve(site, "/app/loop/x.js"))


def test_overlong_name_is_not_found(site: Path) -> None:
    # ENAMETOOLONG from the OS must give 404 (or the index for a client route).
    _not_found(static.serve(site, "/app/" + "a" * 300 + ".js"))
    _ok(static.serve(site, "/app/" + "a" * 300))
