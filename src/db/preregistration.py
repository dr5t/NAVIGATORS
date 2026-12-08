from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
from pathlib import Path
import secrets
from typing import Any, Dict, Optional, Tuple

from src.db.database import DEFAULT_DB_PATH, get_db


VALID_PLATFORMS = ("android", "ios", "both")


def normalize_email(email: str) -> str:
    return email.strip().lower()


def hash_value(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


@dataclass
class PreRegistration:
    id: str
    email: str
    platform: str
    consent_accepted: bool
    consent_text: str
    status: str
    created_at: str
    updated_at: str

    def to_public_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "platform": self.platform,
            "status": self.status,
            "created_at": self.created_at,
        }


class PreRegistrationRepository:
    def __init__(self, db_path: str | Path | None = None):
        self.db_path = Path(db_path) if db_path else DEFAULT_DB_PATH

    def register(
        self,
        email: str,
        platform: str,
        consent_accepted: bool,
        consent_text: str,
        ip_address: Optional[str] = None,
    ) -> Tuple[PreRegistration, bool, Optional[str]]:
        normalized = normalize_email(email)
        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
        ip_digest = hash_value(ip_address) if ip_address else None

        with get_db(self.db_path) as conn:
            existing = conn.execute(
                "SELECT id, email, platform, consent_accepted, consent_text, status, created_at, updated_at "
                "FROM app_preregistrations WHERE email = ?",
                (normalized,),
            ).fetchone()
            if existing:
                return (
                    PreRegistration(
                        id=existing["id"],
                        email=existing["email"],
                        platform=existing["platform"],
                        consent_accepted=bool(existing["consent_accepted"]),
                        consent_text=existing["consent_text"],
                        status=existing["status"],
                        created_at=existing["created_at"],
                        updated_at=existing["updated_at"],
                    ),
                    False,
                    None,
                )

            reg_id = f"pre_{secrets.token_hex(12)}"
            raw_token = secrets.token_urlsafe(24)
            token_digest = hash_value(raw_token)
            conn.execute(
                "INSERT INTO app_preregistrations "
                "(id, email, platform, consent_accepted, consent_text, status, preference_token_hash, ip_hash, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, 'registered', ?, ?, ?, ?)",
                (
                    reg_id,
                    normalized,
                    platform,
                    1 if consent_accepted else 0,
                    consent_text,
                    token_digest,
                    ip_digest,
                    now,
                    now,
                ),
            )
            return (
                PreRegistration(
                    id=reg_id,
                    email=normalized,
                    platform=platform,
                    consent_accepted=consent_accepted,
                    consent_text=consent_text,
                    status="registered",
                    created_at=now,
                    updated_at=now,
                ),
                True,
                raw_token,
            )

    def update_platform_with_token(self, token: str, platform: str) -> Optional[PreRegistration]:
        token_digest = hash_value(token.strip())
        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
        with get_db(self.db_path) as conn:
            row = conn.execute(
                "SELECT id, email, consent_accepted, consent_text, status, created_at "
                "FROM app_preregistrations WHERE preference_token_hash = ?",
                (token_digest,),
            ).fetchone()
            if not row:
                return None
            conn.execute(
                "UPDATE app_preregistrations SET platform = ?, updated_at = ? WHERE id = ?",
                (platform, now, row["id"]),
            )
            return PreRegistration(
                id=row["id"],
                email=row["email"],
                platform=platform,
                consent_accepted=bool(row["consent_accepted"]),
                consent_text=row["consent_text"],
                status=row["status"],
                created_at=row["created_at"],
                updated_at=now,
            )
