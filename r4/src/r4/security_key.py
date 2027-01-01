"""A FIDO2 security key as the proof of a login (ADR-137 D-11).

``ssh-keygen -Y sign`` signs one short text that names the login service and its
challenge. It asks for the PIN and the touch itself, on the terminal; r4 never
sees the PIN. The namespace and the texts are those of ``umrs.issuer.security_key``
and hold for a login only: a signature made for a job is none, and the key that
signs jobs is not used here.
"""

from __future__ import annotations

import base64
import os
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

from r4_contracts import hpc_gate

from . import hpc_signing
from .errors import R4Error

NAMESPACE = "umrs-login-v1"
KEY_TYPES = ("sk-ssh-ed25519@openssh.com", "sk-ecdsa-sha2-nistp256@openssh.com")
DEFAULT_PATH = "~/.ssh/id_umrs_login"
#: The first OpenSSH that asks for the PIN of a ``verify-required`` key.
OPENSSH_FLOOR = (8, 4)
HOW_TO_MAKE = f"ssh-keygen -t ed25519-sk -O verify-required -f {DEFAULT_PATH}"


class SecurityKeyError(R4Error):
    """This key, or this computer, cannot prove a login. Holds no secret."""


def login_text(issuer: str, challenge: str) -> bytes:
    return f"UMRS login\nissuer: {issuer}\nchallenge: {challenge}\n".encode()


def enrolment_text(issuer: str, account: str, challenge: str) -> bytes:
    return (
        f"UMRS security key enrolment\nissuer: {issuer}\n"
        f"account: {account}\nchallenge: {challenge}\n"
    ).encode()


@dataclass(frozen=True)
class SecurityKey:
    path: Path
    fingerprint: str

    def sign(self, text: bytes) -> str:
        """The signature of ``text`` as the login service takes it: one line."""
        reason = hpc_signing.person_refusal("sign", command="security key:")
        if reason:
            raise SecurityKeyError(reason)
        print("ssh-keygen now asks for the PIN and a touch of your security key.", flush=True)
        try:
            armored = hpc_signing.ssh_signature(text, NAMESPACE, self.path).splitlines()
        except hpc_signing.HpcSigningError as exc:
            raise SecurityKeyError(
                f"The security key signed nothing: {exc} Is it plugged in, and does this "
                "ssh-keygen support security keys? On macOS install OpenSSH with Homebrew"
            ) from None
        return "".join(armored[1:-1])  # without the BEGIN and the END line


def usual_path() -> Path:
    return Path(os.path.expanduser(DEFAULT_PATH))


def find(path: str) -> SecurityKey:
    """The security key at ``path``, "" = the usual place, on a computer that can
    sign with it. Nothing is signed or sent. A given path is not repeated in an
    error: somebody could type a token there."""
    file = Path(os.path.expanduser(path)) if path else usual_path()
    named = "at the path you gave" if path else f"at {DEFAULT_PATH}"
    try:
        kind, blob = _public_half(file)
    except OSError:
        raise SecurityKeyError(
            f"No readable key file {named}. To make a security key for the login: {HOW_TO_MAKE}"
        ) from None
    except ValueError:
        kind, blob = "", b""
    if kind not in KEY_TYPES:
        raise SecurityKeyError(_wrong_kind(named, public=not kind and file.suffix == ".pub"))
    fingerprint = hpc_gate.fingerprint(blob)
    if blob in _job_keys() or hpc_signing.signer_holder(fingerprint, ""):
        raise SecurityKeyError(
            f"The key {named} signs your jobs. Use a key of its own for the login: {HOW_TO_MAKE}"
        )
    _check_openssh()
    return SecurityKey(file, fingerprint)


def _wrong_kind(named: str, *, public: bool) -> str:
    if public:
        return "That is the public half: give the key file without .pub"
    return (
        f"The key {named} is not a FIDO2 security key, the only kind that counts for a "
        f"login. To make one: {HOW_TO_MAKE}"
    )


def _public_half(file: Path) -> tuple[str, bytes]:
    """Type and public key as the private key file itself names them; that part of
    the file is never encrypted. Raises ValueError for any other file."""
    lines = file.read_text(errors="replace").splitlines()
    raw = base64.b64decode("".join(x.strip() for x in lines if not x.startswith("-----")))
    if not raw.startswith(hpc_signing._OPENSSH_KEY_MAGIC):
        raise ValueError("not an OpenSSH private key file")
    end = len(hpc_signing._OPENSSH_KEY_MAGIC)
    for _name in ("cipher", "kdf", "kdf options"):
        _, end = hpc_signing._ssh_string(raw, end)
    blob, _ = hpc_signing._ssh_string(raw, end + 4)  # after the number of keys
    return hpc_signing._ssh_string(blob, 0)[0].decode(), blob


def _job_keys() -> Iterator[bytes]:
    """The public keys of the person's job signing keys, of every site."""
    for file in hpc_signing.signing_dir().rglob("*"):
        if file.name.startswith("id_umrs_") and file.suffix != ".pub":
            try:
                yield _public_half(file)[1]
            except (OSError, ValueError):
                continue


def _check_openssh() -> None:
    need = "OpenSSH %d.%d or newer" % OPENSSH_FLOOR
    try:
        hpc_signing.ssh_keygen()
    except hpc_signing.HpcSigningError:
        raise SecurityKeyError(f"ssh-keygen was not found: install {need}") from None
    version = hpc_signing.openssh_version()
    if version is None or version < OPENSSH_FLOOR:
        found = "%d.%d" % version if version else "of an unknown version"
        raise SecurityKeyError(f"A login with a security key needs {need}; this one is {found}")
