#!/usr/bin/env python3
"""Turn on an encrypted second backup folder in a running install, as a user does in Settings.

The caller then runs a backup in another process and restores it into empty folders. Standard
library only, so it also runs on the CI host against the Docker container.
Usage: check_encrypted_backup.py <base-url> <session-cookie-value> <folder-as-the-app-sees-it>
The passphrase is read from CHAVANNI_TEST_PASSPHRASE.
"""

from __future__ import annotations

import os
import sys

from check_fresh_install import request

PERSON = "Restored from the folder"


def main() -> int:
    if len(sys.argv) != 4:
        raise SystemExit("Usage: check_encrypted_backup.py <base-url> <session> <folder>")
    base, session, folder = sys.argv[1].rstrip("/"), sys.argv[2].strip(), sys.argv[3]

    pan = {"pan": "ABCDE1234F", "label": PERSON, "is_primary": True}
    request(base, "/api/settings/pans", session, "POST", pan)
    preferences = {
        "preferences": {"backup_second_dir": folder},
        "confirm_backup_second_dir": True,
    }
    request(base, "/api/settings/preferences", session, "PATCH", preferences)
    passphrase = {"passphrase": os.environ["CHAVANNI_TEST_PASSPHRASE"]}
    _status, second = request(
        base, "/api/settings/second-backup/encryption", session, "PUT", passphrase
    )
    assert second["encrypted"] is True and second["encryption_error"] is None, second
    print("Encryption is on for the second backup folder.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
