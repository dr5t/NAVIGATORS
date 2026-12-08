from pathlib import Path
import sqlite3
from types import SimpleNamespace

from fastapi import HTTPException
import pytest

from src.api import preregistration as prereg_api
from src.db.database import init_db
from src.db.preregistration import PreRegistrationRepository


def _fake_request(host: str = "127.0.0.1"):
    return SimpleNamespace(client=SimpleNamespace(host=host))


@pytest.fixture()
def isolated_prereg(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_file = tmp_path / "test_prereg.db"
    init_db(db_file)
    repo = PreRegistrationRepository(db_file)
    monkeypatch.setattr(prereg_api, "prereg_repo", repo)
    with prereg_api._rate_lock:
        prereg_api._rate_buckets.clear()
    return db_file, repo


def test_preregistration_persists_and_prevents_duplicates(isolated_prereg):
    db_file, _ = isolated_prereg
    req = _fake_request()

    body1 = prereg_api.create_preregistration(
        prereg_api.PreRegistrationRequest(email="  Explorer@Example.COM ", platform="android", consent=True),
        req,
    )
    assert body1["status"] == "registered"
    assert body1["platform"] == "android"
    assert body1["email_provider_configured"] is False
    assert body1["email_notification_sent"] is False

    body2 = prereg_api.create_preregistration(
        prereg_api.PreRegistrationRequest(email="explorer@example.com", platform="ios", consent=True),
        req,
    )
    assert body2["status"] == "registered"
    assert body2["message"] == body1["message"]

    conn = sqlite3.connect(str(db_file))
    rows = conn.execute("SELECT email, platform, consent_accepted, status FROM app_preregistrations").fetchall()
    conn.close()
    assert len(rows) == 1
    assert rows[0] == ("explorer@example.com", "android", 1, "registered")


def test_preregistration_validation_and_sql_injection_safety(isolated_prereg):
    db_file, _ = isolated_prereg
    req = _fake_request()

    for payload in (
        {"email": "invalid-email", "platform": "android", "consent": True},
        {"email": "x@example.com'; DROP TABLE app_preregistrations; --", "platform": "both", "consent": True},
        {"email": "user@example.com", "platform": "windows", "consent": True},
        {"email": "user@example.com", "platform": "ios", "consent": False},
        {"email": "user@example.com", "platform": "ios", "consent": True, "website": "https://spam.example"},
    ):
        with pytest.raises(HTTPException) as exc:
            prereg_api.create_preregistration(prereg_api.PreRegistrationRequest(**payload), req)
        assert exc.value.status_code == 400

    conn = sqlite3.connect(str(db_file))
    count = conn.execute("SELECT COUNT(*) FROM app_preregistrations").fetchone()[0]
    conn.close()
    assert count == 0


def test_preregistration_verified_preference_update(isolated_prereg):
    db_file, repo = isolated_prereg
    req = _fake_request()
    _, created, token = repo.register(
        email="driver@example.com",
        platform="android",
        consent_accepted=True,
        consent_text="Launch updates",
        ip_address="127.0.0.1",
    )
    assert created is True
    assert token is not None

    with pytest.raises(HTTPException) as exc:
        prereg_api.update_preregistration_preferences(
            prereg_api.PreferenceUpdateRequest(token="invalid-token-value-1234", platform="both"),
            req,
        )
    assert exc.value.status_code == 404

    ok = prereg_api.update_preregistration_preferences(
        prereg_api.PreferenceUpdateRequest(token=token, platform="both"),
        req,
    )
    assert ok["platform"] == "both"

    conn = sqlite3.connect(str(db_file))
    platform = conn.execute("SELECT platform FROM app_preregistrations WHERE email = ?", ("driver@example.com",)).fetchone()[0]
    conn.close()
    assert platform == "both"


def test_preregistration_rate_limit(isolated_prereg):
    req = _fake_request("10.0.0.5")
    for idx in range(prereg_api.RATE_LIMIT_MAX_REQUESTS):
        res = prereg_api.create_preregistration(
            prereg_api.PreRegistrationRequest(email=f"user{idx}@example.com", platform="both", consent=True),
            req,
        )
        assert res["status"] == "registered"

    with pytest.raises(HTTPException) as exc:
        prereg_api.create_preregistration(
            prereg_api.PreRegistrationRequest(email="user_over@example.com", platform="both", consent=True),
            req,
        )
    assert exc.value.status_code == 429
