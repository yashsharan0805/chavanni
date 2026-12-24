"""Issue #209: not keeping original statement files, and deleting the saved ones."""

from __future__ import annotations

import hashlib
import os
import time
from contextlib import closing
from pathlib import Path

import pytest

from chavanni.core.db.connect import connect_rw
from chavanni.core.db.migrate import migrate
from chavanni.core.ingest.models import IngestionError
from chavanni.core.ingest.pipeline import (
    commit_import,
    preview_import,
    preview_import_with_auto_unlock,
)
from chavanni.core.ingest.pipeline.reread import commit_reread_import, reread_import_preview
from chavanni.core.ingest.pipeline.undo import reverse_import
from chavanni.core.jobs import run_job
from chavanni.core.ledger_export import (
    commit_ledger_export,
    export_ledger_archive,
    parse_ledger_export,
)
from chavanni.core.review_queue import (
    ReviewConflictError,
    approve_review_item,
    list_review_items,
    preview_review_item,
    reject_review_item,
    reopen_review_item,
    undo_review_item,
)
from chavanni.core.settings import get_app_settings, set_app_settings
from chavanni.web.auth import session_cookie_name
from tests.core.test_auto_apply_cas import CAS_PW, _build_month_pdf, _setup_known_folio_env
from tests.support.mfcentral_pdf_builder import SyntheticTxn

KEEP = "keep_statements_enabled"


def _february() -> bytes:
    return _build_month_pdf(
        opening="100.000",
        closing="150.000",
        period="01-Feb-2025 To 28-Feb-2025",
        txns=[
            SyntheticTxn(
                date="10-Feb-2025",
                description="Purchase - SIP",
                amount="5,000.00",
                units="50.000",
                nav="100.0000",
                balance="150.000",
            )
        ],
        password=CAS_PW,
    )


@pytest.fixture
def env(tmp_path: Path):
    """A portfolio with January's statement imported and kept."""
    env = _setup_known_folio_env(tmp_path)
    env["client"].cookies.set(session_cookie_name(env["cfg"]), env["sess"].session_id)
    env["january"] = {p.name for p in env["cfg"].imports_dir.iterdir()}
    assert len(env["january"]) == 1
    yield env
    env["conn"].close()


def _saved(env) -> set[str]:
    return {p.name for p in env["cfg"].imports_dir.iterdir()}


def _units(env) -> float:
    holdings = env["client"].get("/api/holdings").json()
    return sum(float(h["units"]) for h in holdings)


def _send_to_inbox(env, content: bytes, *, auto: bool = False) -> None:
    res = env["client"].post(
        "/api/ext/submit/file",
        headers={"Authorization": f"Bearer {env['tok_auto' if auto else 'tok_manual']}"},
        data={
            "channel": "email",
            "email_dkim_passed": "true",
            "email_from_domain": "mfcentral.com",
            "email_sender_domain": "mfcentral.com",
        },
        files={"file": ("feb_cas.pdf", content, "application/pdf")},
    )
    assert res.status_code == 200, res.text


def _pending_id(env) -> int:
    items = list_review_items(env["conn"], state="pending")["items"]
    assert len(items) == 1
    return items[0]["id"]


def _approve(env, item_id: int) -> None:
    conn, cfg = env["conn"], env["cfg"]
    preview = preview_review_item(conn, cfg, item_id)
    approve_review_item(conn, cfg, item_id, preview_revision=preview["preview_revision"])


def _disk_has(env, needle: bytes) -> bool:
    """Whether the bytes are anywhere a file copy or a new backup would take them."""
    backup = Path(str(run_job(env["cfg"], "backup").summary["backup_path"]))
    db = env["cfg"].db_path
    files = [backup, db, db.with_name(db.name + "-wal")]
    return any(needle in p.read_bytes() for p in files if p.exists())


@pytest.mark.parametrize("route", ["import", "inbox", "auto_apply", "reread"])
def test_statement_is_imported_but_not_kept_on_every_route(env, route: str) -> None:
    conn, cfg = env["conn"], env["cfg"]
    content = _february()
    assert _units(env) == 100
    if route == "reread":
        preview = preview_import_with_auto_unlock(conn, cfg, content, "feb.pdf")
        import_id = commit_import(conn, cfg, preview, content).import_file_id
        assert len(_saved(env)) == 2
        (cfg.imports_dir / hashlib.sha256(content).hexdigest()).rename(cfg.data_dir / "feb.pdf")

    set_app_settings(conn, {KEEP: "false"})
    if route == "import":
        preview = preview_import_with_auto_unlock(conn, cfg, content, "feb.pdf")
        commit_import(conn, cfg, preview, content)
    elif route == "inbox":
        _send_to_inbox(env, content)
        assert _disk_has(env, content[200:400])  # needed until it is approved
        _approve(env, _pending_id(env))
    elif route == "auto_apply":
        _send_to_inbox(env, content, auto=True)
    else:
        saved = cfg.imports_dir / hashlib.sha256(content).hexdigest()
        (cfg.data_dir / "feb.pdf").rename(saved)
        preview, raw, context = reread_import_preview(conn, cfg, import_id)
        saved.unlink()
        commit_reread_import(conn, cfg, preview, raw, context)

    assert _units(env) == 150
    # What was saved while the setting was on is only removed when the user asks.
    assert _saved(env) == env["january"]
    assert not _disk_has(env, content[200:400])


def test_import_without_its_file_can_be_undone_and_imported_again(env) -> None:
    conn, cfg = env["conn"], env["cfg"]
    set_app_settings(conn, {KEEP: "false"})
    content = _february()
    result = commit_import(
        conn, cfg, preview_import_with_auto_unlock(conn, cfg, content, "feb.pdf"), content
    )
    with pytest.raises(IngestionError, match="Upload the file again"):
        reread_import_preview(conn, cfg, result.import_file_id)

    reverse_import(conn, result.import_file_id)
    assert _units(env) == 100
    commit_import(
        conn, cfg, preview_import_with_auto_unlock(conn, cfg, content, "feb.pdf"), content
    )
    assert _units(env) == 150


def test_inbox_item_without_its_file_is_not_reopened(env) -> None:
    conn = env["conn"]
    _send_to_inbox(env, _february())
    item_id = _pending_id(env)
    reject_review_item(conn, item_id)
    reopen_review_item(conn, item_id)  # the file is kept by default, so this still works

    set_app_settings(conn, {KEEP: "false"})
    reject_review_item(conn, item_id)
    with pytest.raises(ReviewConflictError, match="Upload it again"):
        reopen_review_item(conn, item_id)
    # The same file can come in again and be approved, undone, and is still not reopened.
    _send_to_inbox(env, _february())
    item_id = _pending_id(env)
    _approve(env, item_id)
    undo_review_item(conn, item_id)
    with pytest.raises(ReviewConflictError, match="Upload it again"):
        reopen_review_item(conn, item_id)
    assert list_review_items(conn, state="pending")["pending_count"] == 0


@pytest.mark.parametrize("action", ["approve", "reject"])
def test_inbox_file_is_dropped_without_waiting_for_someone_reading_the_database(
    env, action: str
) -> None:
    conn, cfg = env["conn"], env["cfg"]
    set_app_settings(conn, {KEEP: "false"})
    _send_to_inbox(env, _february())
    item_id = _pending_id(env)
    with closing(connect_rw(cfg.db_path)) as reader:
        reader.execute("BEGIN")
        reader.execute("SELECT count(*) FROM review_item_files").fetchone()
        before = conn.execute("PRAGMA busy_timeout").fetchone()[0]
        started = time.monotonic()
        if action == "approve":
            _approve(env, item_id)
        else:
            reject_review_item(conn, item_id)
        assert before >= 5000 and time.monotonic() - started < before / 1000
        assert conn.execute("PRAGMA busy_timeout").fetchone()[0] == before
    assert conn.execute("SELECT count(*) FROM review_item_files").fetchone()[0] == 0
    assert _units(env) == (150 if action == "approve" else 100)


def test_deleting_saved_statements_removes_only_those(env) -> None:
    conn, cfg, client = env["conn"], env["cfg"], env["client"]
    content = _february()
    _send_to_inbox(env, content)
    _approve(env, _pending_id(env))
    waiting = b"%PDF-1.4 another file, still waiting"
    _send_to_inbox(env, waiting)
    assert len(_saved(env)) == 2

    notes = cfg.imports_dir / "notes.txt"
    notes.write_bytes(b"the user's own file")
    # Left by an import that was killed; the second may belong to one that is still going.
    (cfg.imports_dir / ("b" * 64)).write_bytes(b"cut off")
    unfinished = cfg.imports_dir / ".0123456789ab-abcd_123"
    unfinished.write_bytes(b"part of a statement")
    os.utime(unfinished, (time.time() - 3600,) * 2)
    in_use = cfg.imports_dir / ".ba9876543210-abcd_123"
    in_use.write_bytes(b"part of a statement")
    outside = cfg.data_dir / "outside.pdf"
    outside.write_bytes(b"linked")
    link = cfg.imports_dir / hashlib.sha256(b"linked").hexdigest()
    link.symlink_to(outside)
    # Left by restoring a database that does not know this import.
    orphan = cfg.imports_dir / hashlib.sha256(b"orphan").hexdigest()
    orphan.write_bytes(b"orphan")

    assert client.get("/api/settings/summary").json()["resolved_inbox_files_count"] == 1
    res = client.delete("/api/settings/statements", headers={"Origin": "http://testserver"})
    assert (res.status_code, res.json()) == (200, {"deleted": 5, "kept": 2})
    assert _saved(env) == {"notes.txt", in_use.name, link.name}
    assert outside.exists()
    assert _units(env) == 150
    summary = client.get("/api/settings/summary").json()
    assert (summary["resolved_inbox_files_count"], summary["raw_statements_count"]) == (0, 2)

    # The waiting item keeps its file; the approved one's bytes are gone from later backups too.
    stored = conn.execute("SELECT content_blob FROM review_item_files").fetchall()
    assert [bytes(r[0]) for r in stored] == [waiting]
    assert not _disk_has(env, content[200:400])


def test_deleting_statements_does_not_claim_success_when_the_folder_cannot_be_read(
    env, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg, client = env["cfg"], env["client"]
    saved = _saved(env)
    listing = Path.iterdir

    def unreadable(path: Path):
        if path == cfg.imports_dir:
            raise PermissionError(13, "Permission denied")
        return listing(path)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "iterdir", unreadable)
        res = client.delete("/api/settings/statements", headers={"Origin": "http://testserver"})
    assert res.status_code == 400
    assert saved and _saved(env) == saved


def test_choice_stays_on_this_computer(env, tmp_path: Path) -> None:
    conn = env["conn"]
    set_app_settings(conn, {KEEP: "false"})
    archive = export_ledger_archive(conn)
    parsed = parse_ledger_export(archive)
    # Older versions refuse an archive with a setting they do not know.
    assert KEEP not in {row["key"] for row in parsed.tables["app_settings"]}

    for name, local in (("keeps", None), ("does-not", "false")):
        db = tmp_path / f"{name}.db"
        migrate(db)
        other = connect_rw(db)
        try:
            if local is not None:
                set_app_settings(other, {KEEP: local})
            commit_ledger_export(other, preview_import(other, archive, "export.zip"), parsed)
            assert get_app_settings(other)[KEEP] == (local or "true")
        finally:
            other.close()


def test_mapped_pan_column_is_not_suggested_as_the_account_number() -> None:
    from chavanni.core.ingest.parsers.mapped import analyze_mapping

    raw = (
        b"Date,Type,Name,ISIN,Quantity,Price,PAN\n"
        b"15-04-2025,BUY,Test Ltd,INE000A01011,10,100,ABCDE1234F\n"
    )
    columns = analyze_mapping(None, raw, "trades.csv")["columns"]
    pan = next(col for col in columns if col["name"] == "PAN")
    assert (pan["field"], pan["suggested_field"]) == ("ignore", "ignore")
