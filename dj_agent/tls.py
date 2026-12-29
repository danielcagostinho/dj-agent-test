"""HTTPS certificates checked by the system, not only Python's own list.

The sidecar's Python can't always see the roots the system trusts: Windows
fetches some (like Let's Encrypt's, which the proxy uses) only when the system
itself asks, and antivirus that checks web traffic adds its own. The system's
browser trusts the proxy there, and Python didn't, so signing in failed.
truststore hands each check to the system (Windows, macOS; OpenSSL's store on
Linux). Called once when the sidecar starts.
"""

from __future__ import annotations

import logging

log = logging.getLogger(__name__)


def use_system_certificates() -> bool:
    try:
        import truststore

        truststore.inject_into_ssl()
    except Exception as err:  # Python's own checks still apply
        log.warning("can't use the system's certificates: %s", err)
        return False
    return True
