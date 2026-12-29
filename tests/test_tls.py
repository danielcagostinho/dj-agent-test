"""HTTPS from the sidecar checks certificates the way the system does."""

from __future__ import annotations

import ssl

import truststore

from dj_agent import tls


def test_the_systems_certificates_are_used():
    try:
        assert tls.use_system_certificates() is True
        assert ssl.SSLContext is truststore.SSLContext
    finally:
        truststore.extract_from_ssl()
    assert ssl.SSLContext is not truststore.SSLContext
