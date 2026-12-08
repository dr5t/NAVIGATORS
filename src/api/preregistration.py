from __future__ import annotations

from collections import defaultdict, deque
from email.message import EmailMessage
import os
import re
import smtplib
import threading
import time
from typing import Deque, Dict, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from src.db.database import init_db
from src.db.preregistration import PreRegistrationRepository, VALID_PLATFORMS, normalize_email


EMAIL_PATTERN = re.compile(r"^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$")
CONSENT_DISCLOSURE = "Launch updates and release notifications for X MAPS only. No spam."
RATE_LIMIT_MAX_REQUESTS = 8
RATE_LIMIT_WINDOW_SECONDS = 60.0

router = APIRouter(prefix="/api/v1/preregistrations", tags=["preregistrations"])

init_db()
prereg_repo = PreRegistrationRepository()

_rate_lock = threading.Lock()
_rate_buckets: Dict[str, Deque[float]] = defaultdict(deque)


class PreRegistrationRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=254)
    platform: str = Field(..., min_length=3, max_length=12)
    consent: bool = Field(True)
    website: Optional[str] = Field(default="")


class PreferenceUpdateRequest(BaseModel):
    token: str = Field(..., min_length=16, max_length=128)
    platform: str = Field(..., min_length=3, max_length=12)


def _enforce_rate_limit(client_ip: str) -> None:
    now = time.monotonic()
    with _rate_lock:
        bucket = _rate_buckets[client_ip]
        while bucket and now - bucket[0] > RATE_LIMIT_WINDOW_SECONDS:
            bucket.popleft()
        if len(bucket) >= RATE_LIMIT_MAX_REQUESTS:
            raise HTTPException(
                status_code=429,
                detail="Too many registration attempts. Please wait a minute before trying again.",
            )
        bucket.append(now)


def _validate_email(raw_email: str) -> str:
    if any(ch in raw_email for ch in ("\r", "\n", "\x00")):
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    normalized = normalize_email(raw_email)
    if len(normalized) > 254 or not EMAIL_PATTERN.match(normalized):
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    local_part, _, domain_part = normalized.partition("@")
    if len(local_part) > 64 or ".." in normalized or domain_part.startswith("-") or domain_part.endswith("-"):
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    return normalized


def _smtp_configured() -> bool:
    return bool(os.environ.get("SMTP_HOST") and os.environ.get("SMTP_FROM"))


def _send_confirmation_email(recipient: str) -> bool:
    host = os.environ.get("SMTP_HOST", "").strip()
    sender = os.environ.get("SMTP_FROM", "").strip()
    if not host or not sender:
        return False

    port = int(os.environ.get("SMTP_PORT", "587"))
    username = os.environ.get("SMTP_USER", "").strip()
    password = os.environ.get("SMTP_PASSWORD", "").strip()
    use_ssl = os.environ.get("SMTP_USE_SSL", "false").lower() == "true"

    msg = EmailMessage()
    msg["Subject"] = "You're on the X MAPS list!"
    msg["From"] = sender
    msg["To"] = recipient
    msg.set_content(
        "Thanks for pre-registering for X MAPS.\n\n"
        "We're building an intelligent navigation experience designed to help you explore beyond the signal.\n\n"
        "We'll let you know when X MAPS is ready for your next adventure.\n\n"
        "Go anywhere. Anytime.\n"
        "Team Navigators\n"
    )

    try:
        if use_ssl:
            with smtplib.SMTP_SSL(host, port, timeout=10) as server:
                if username and password:
                    server.login(username, password)
                server.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=10) as server:
                server.starttls()
                if username and password:
                    server.login(username, password)
                server.send_message(msg)
        return True
    except Exception:
        return False


@router.post("", status_code=201)
def create_preregistration(req: PreRegistrationRequest, request: Request):
    client_ip = request.client.host if request.client else "unknown"
    _enforce_rate_limit(client_ip)

    if req.website and req.website.strip():
        raise HTTPException(status_code=400, detail="Invalid submission.")

    if not req.consent:
        raise HTTPException(status_code=400, detail="Consent is required to receive launch updates.")

    platform = req.platform.strip().lower()
    if platform not in VALID_PLATFORMS:
        raise HTTPException(status_code=400, detail="Invalid platform. Expected android, ios, or both.")

    email = _validate_email(req.email)
    record, created, _ = prereg_repo.register(
        email=email,
        platform=platform,
        consent_accepted=True,
        consent_text=CONSENT_DISCLOSURE,
        ip_address=client_ip,
    )

    provider_configured = _smtp_configured()
    email_sent = _send_confirmation_email(record.email) if (created and provider_configured) else False

    if provider_configured and email_sent:
        delivery_note = "A confirmation email has been sent."
    elif provider_configured:
        delivery_note = "Registration saved. Confirmation email delivery could not be completed right now."
    else:
        delivery_note = "Registration saved persistently. Automatic confirmation emails require server email-provider configuration."

    return {
        "status": "registered",
        "message": "Thanks for joining the X MAPS journey. We'll let you know when it's time to explore.",
        "platform": platform,
        "email_provider_configured": provider_configured,
        "email_notification_sent": email_sent,
        "email_delivery_note": delivery_note,
    }


@router.post("/preferences", status_code=200)
def update_preregistration_preferences(req: PreferenceUpdateRequest, request: Request):
    client_ip = request.client.host if request.client else "unknown"
    _enforce_rate_limit(client_ip)

    platform = req.platform.strip().lower()
    if platform not in VALID_PLATFORMS:
        raise HTTPException(status_code=400, detail="Invalid platform. Expected android, ios, or both.")

    updated = prereg_repo.update_platform_with_token(req.token, platform)
    if not updated:
        raise HTTPException(status_code=404, detail="Invalid or expired preference token.")

    return {
        "status": "updated",
        "platform": updated.platform,
        "message": "Your X MAPS platform preference has been updated.",
    }
