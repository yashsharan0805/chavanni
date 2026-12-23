"""Module entrypoint for `python -m chavanni`."""

from __future__ import annotations

from chavanni.cli.main import main

if __name__ == "__main__":
    raise SystemExit(main() or 0)
