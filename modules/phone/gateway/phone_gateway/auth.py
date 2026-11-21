"""Device pairing and challenge-response authentication (PROTOCOL.md section 2).

No shared secret is stored: the app holds a hardware-backed P-256 private key, the gateway holds only the public key.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import sqlite3
import time
import uuid
from dataclasses import dataclass
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

PAIRING_TTL_S = 300
NONCE_BYTES = 32


class AuthError(Exception):
    """Authentication or pairing failed. The message is safe to log, not to show a peer in detail."""


@dataclass(frozen=True)
class Device:
    device_id: str
    name: str
    public_key_pem: str
    created_at: int
    revoked_at: int | None = None

    @property
    def revoked(self) -> bool:
        return self.revoked_at is not None


def _hash_code(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


def _load_p256_public_key(pem: str) -> ec.EllipticCurvePublicKey:
    try:
        key = serialization.load_pem_public_key(pem.encode())
    except Exception as e:  # noqa: BLE001 - any parse failure is a bad key
        raise AuthError("public key is not valid PEM") from e
    if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(key.curve, ec.SECP256R1):
        raise AuthError("public key must be ECDSA P-256")
    return key


class DeviceStore:
    def __init__(self, path: str | Path):
        self._db = sqlite3.connect(str(path), check_same_thread=False)
        self._db.executescript(
            """
            CREATE TABLE IF NOT EXISTS devices(
              device_id TEXT PRIMARY KEY, name TEXT NOT NULL, public_key_pem TEXT NOT NULL,
              created_at INTEGER NOT NULL, revoked_at INTEGER);
            CREATE TABLE IF NOT EXISTS pairings(
              code_hash TEXT PRIMARY KEY, name TEXT NOT NULL, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
            """
        )
        self._db.commit()

    # ---- pairing -------------------------------------------------------
    def create_pairing(self, name: str, now: int | None = None) -> str:
        """Return a one-time 8-digit code, valid PAIRING_TTL_S seconds. Only its hash is stored."""
        now = int(time.time()) if now is None else now
        code = f"{secrets.randbelow(10**8):08d}"
        self._db.execute(
            "INSERT INTO pairings(code_hash,name,expires_at) VALUES(?,?,?)", (_hash_code(code), name, now + PAIRING_TTL_S)
        )
        self._db.commit()
        return code

    def complete_pairing(self, code: str, device_name: str, public_key_pem: str, now: int | None = None) -> Device:
        now = int(time.time()) if now is None else now
        _load_p256_public_key(public_key_pem)  # validate before spending the code
        # Atomic single use: only one UPDATE can flip used 0 -> 1.
        cur = self._db.execute(
            "UPDATE pairings SET used=1 WHERE code_hash=? AND used=0 AND expires_at>=?", (_hash_code(code), now)
        )
        self._db.commit()
        if cur.rowcount != 1:
            raise AuthError("pairing code invalid, expired or already used")
        dev = Device(str(uuid.uuid4()), device_name[:64], public_key_pem, now)
        self._db.execute(
            "INSERT INTO devices(device_id,name,public_key_pem,created_at) VALUES(?,?,?,?)",
            (dev.device_id, dev.name, dev.public_key_pem, dev.created_at),
        )
        self._db.commit()
        return dev

    # ---- lookup / revoke ----------------------------------------------
    def get(self, device_id: str) -> Device | None:
        row = self._db.execute(
            "SELECT device_id,name,public_key_pem,created_at,revoked_at FROM devices WHERE device_id=?", (device_id,)
        ).fetchone()
        return Device(*row) if row else None

    def revoke(self, device_id_or_name: str, now: int | None = None) -> int:
        now = int(time.time()) if now is None else now
        cur = self._db.execute(
            "UPDATE devices SET revoked_at=? WHERE (device_id=? OR name=?) AND revoked_at IS NULL",
            (now, device_id_or_name, device_id_or_name),
        )
        self._db.commit()
        return cur.rowcount

    def list(self) -> list[Device]:
        rows = self._db.execute(
            "SELECT device_id,name,public_key_pem,created_at,revoked_at FROM devices ORDER BY created_at"
        ).fetchall()
        return [Device(*r) for r in rows]


def new_nonce() -> str:
    """A fresh single-use challenge, base64. Generate one per connection and discard it after verification."""
    return base64.b64encode(secrets.token_bytes(NONCE_BYTES)).decode()


def verify_hello(store: DeviceStore, nonce_b64: str, device_id: str, sig_b64: str) -> Device:
    """Verify sig = ECDSA-SHA256(private_key, nonce_bytes || device_id_utf8) (DER signature, base64).

    Raises AuthError for unknown or revoked devices and bad signatures. Callers must close the socket with 4401.
    """
    dev = store.get(device_id)
    if dev is None or dev.revoked:
        # Same error for unknown and revoked so a probe cannot enumerate device ids.
        raise AuthError("unknown or revoked device")
    try:
        nonce = base64.b64decode(nonce_b64, validate=True)
        sig = base64.b64decode(sig_b64, validate=True)
    except Exception as e:  # noqa: BLE001
        raise AuthError("malformed base64") from e
    if len(nonce) != NONCE_BYTES:
        raise AuthError("bad nonce length")
    key = _load_p256_public_key(dev.public_key_pem)
    try:
        key.verify(sig, nonce + device_id.encode(), ec.ECDSA(hashes.SHA256()))
    except InvalidSignature as e:
        raise AuthError("bad signature") from e
    return dev


def constant_time_equal(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())
