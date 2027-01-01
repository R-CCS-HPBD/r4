"""A security key and its ``ssh-keygen -Y sign``, in software (ADR-137, ST-12).

As a program it takes the place of ``ssh-keygen``: it signs the named file with
the key file, as a touched key that was given its PIN, and notes how it was
called. The formats are OpenSSH's (PROTOCOL.key, PROTOCOL.sshsig, PROTOCOL.u2f),
written byte by byte, sharing no code with r4 or umrs.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import sys
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

SK_ED25519 = "sk-ssh-ed25519@openssh.com"
SK_ECDSA = "sk-ecdsa-sha2-nistp256@openssh.com"
PIN_PROMPT = "Enter PIN for ED25519-SK key: "


def string(data: bytes) -> bytes:
    return len(data).to_bytes(4, "big") + data


def public_blob(seed: bytes, kind: str = SK_ED25519) -> bytes:
    public = Ed25519PrivateKey.from_private_bytes(seed).public_key().public_bytes_raw()
    if kind == SK_ECDSA:
        return b"".join(map(string, (kind.encode(), b"nistp256", b"\x04" + public * 2, b"ssh:")))
    return b"".join(map(string, (kind.encode(), public, b"ssh:")))


def fingerprint(blob: bytes) -> str:
    return "SHA256:" + base64.b64encode(hashlib.sha256(blob).digest()).decode().rstrip("=")


def _armored(label: str, data: bytes) -> str:
    text = base64.b64encode(data).decode()
    lines = [text[at : at + 70] for at in range(0, len(text), 70)]
    return "\n".join((f"-----BEGIN {label}-----", *lines, f"-----END {label}-----", ""))


def write_key(path: Path, kind: str = SK_ED25519) -> str:
    """A new key file; its fingerprint. The seed is where the key handle would be."""
    seed = os.urandom(32)
    blob = public_blob(seed, kind)
    head = b"openssh-key-v1\0" + b"".join(map(string, (b"none", b"none", b"")))
    path.parent.mkdir(parents=True, exist_ok=True)
    data = head + (1).to_bytes(4, "big") + string(blob) + string(seed)
    path.write_text(_armored("OPENSSH PRIVATE KEY", data))
    path.chmod(0o600)
    return fingerprint(blob)


def _seed(path: Path) -> bytes:
    lines = path.read_text().splitlines()[1:-1]
    return base64.b64decode("".join(lines))[-32:]


def _counted(path: Path) -> int:
    counter = path.with_suffix(".count")
    count = int(counter.read_text()) + 1 if counter.exists() else 1
    counter.write_text(str(count))
    return count


def signature(path: Path, namespace: str, text: bytes) -> str:
    seed, flags_and_count = _seed(path), b"\x05" + _counted(path).to_bytes(4, "big")
    parts = (namespace.encode(), b"", b"sha512", hashlib.sha512(text).digest())
    message = b"SSHSIG" + b"".join(map(string, parts))
    signed = hashlib.sha256(b"ssh:").digest() + flags_and_count + hashlib.sha256(message).digest()
    raw = Ed25519PrivateKey.from_private_bytes(seed).sign(signed)
    inner = string(SK_ED25519.encode()) + string(raw) + flags_and_count
    tail = (public_blob(seed), namespace.encode(), b"", b"sha512", inner)
    return _armored(
        "SSH SIGNATURE", b"SSHSIG" + (1).to_bytes(4, "big") + b"".join(map(string, tail))
    )


def install(directory: Path, version: str = "OpenSSH_9.8p1") -> Path:
    """``ssh-keygen`` and ``ssh`` in ``directory``; the file with the calls."""
    directory.mkdir()
    calls = directory / "calls"
    calls.write_text("")
    keygen = f'exec "{sys.executable}" "{Path(__file__).resolve()}" "{calls}" "$@"'
    for name, does in (("ssh-keygen", keygen), ("ssh", f"echo {version} >&2")):
        (directory / name).write_text(f"#!/bin/sh\n{does}\n")
        (directory / name).chmod(0o755)
    return calls


def main(calls: str, *argv: str) -> int:
    asks = ("SSH_AUTH_SOCK", "SSH_ASKPASS", "SSH_ASKPASS_REQUIRE")
    agent = {name: os.environ[name] for name in asks if name in os.environ}
    option = dict(zip(argv[:-1:2], argv[1::2], strict=False))
    text = Path(argv[-1]).read_bytes()
    with open(calls, "a") as log:
        log.write(json.dumps({"argv": argv, "agent": agent, "text": text.decode()}) + "\n")
    print(PIN_PROMPT, file=sys.stderr)
    if os.environ.get("FAKE_KEY_IS_AWAY"):
        return 255
    Path(f"{argv[-1]}.sig").write_text(signature(Path(option["-f"]), option["-n"], text))
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
