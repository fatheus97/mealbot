"""Tests for the two public reads the pages start from: /api/config, /api/countries."""
import re
from unittest.mock import patch

import pytest
from httpx import AsyncClient

from app.core.country_whitelist import COUNTRY_CODES, SUPPORTED_COUNTRIES


class TestPublicConfig:
    @pytest.mark.parametrize("open_", [True, False])
    async def test_config_reports_whether_registration_is_open(
        self, unauthed_client: AsyncClient, open_: bool
    ) -> None:
        # Frontend gates the Register UI on this — a value change here is a
        # user-visible behavior change, so the shape is locked in tests.
        with (
            patch("app.core.config.settings.registration_enabled", open_),
            patch("app.core.config.settings.stripe_price_id_annual", None),
        ):
            resp = await unauthed_client.get("/api/config")
        assert resp.status_code == 200
        assert resp.json() == {
            "registration_enabled": open_,
            "annual_billing_available": False,
            "households_enabled": False,
            "people_enabled": False,
        }


class TestCountriesEndpoint:
    async def test_countries_returns_every_entry_with_its_code(
        self, unauthed_client: AsyncClient
    ) -> None:
        # Unauthenticated — the country list is public, same trust level as
        # /api/config. The frontend picker fetches this on mount so the
        # picker can never offer a value PATCH will reject.
        resp = await unauthed_client.get("/api/countries")
        assert resp.status_code == 200
        entries = resp.json()["entries"]
        names = [e["name"] for e in entries]
        # Must contain every canonical entry — the set is the source of truth.
        assert set(names) == SUPPORTED_COUNTRIES
        # Sorted for deterministic responses / caching.
        assert names == sorted(names)
        # The picker names each entry from its code: one without a code would
        # show up blank.
        assert {e["name"]: e["code"] for e in entries} == COUNTRY_CODES

    def test_every_country_has_a_distinct_alpha2_code(self) -> None:
        assert set(COUNTRY_CODES) == SUPPORTED_COUNTRIES
        codes = list(COUNTRY_CODES.values())
        assert [c for c in codes if not re.fullmatch(r"[A-Z]{2}", c)] == []
        # Two names on one code would show the same label twice.
        assert len(set(codes)) == len(codes)
