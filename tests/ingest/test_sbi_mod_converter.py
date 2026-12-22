"""Synthetic SBI exports and an end-to-end check against Chavanni's real importer."""

import csv
from datetime import date
from decimal import Decimal

import pytest
from openpyxl import Workbook
from scripts.sbi_mod.convert_sbi_mod import ConversionError, convert, main

from chavanni.core.ingest.parsers.chavanni_csv import parse_chavanni_csv
from chavanni.core.ledger.engine import load_ledger, replay_lots

from .test_bank_accounts import save
from .test_manual_account_ownership import PAN, setup

HEADER = ["Post Date", "Value Date", "Description", "Reference", "Debit", "Credit", "Balance"]
PREAMBLE = [["SBI Multi Option Deposit Statement"], ["Projected maturity value", "125,000.00"], []]
OPENING = ["", "", "BROUGHT FORWARD", "", "", "", "0.00"]
DATA = [
    ["01-04-2026", "01-04-2026", "DEP TFR SYN/002", "", "", "1,00,000.03", "1,00,000.03"],
    ["02-04-2026", "02-04-2026", "INTEREST CREDIT", "", "", "100.05", "1,00,100.08"],
    ["02-04-2026", "02-04-2026", "NPB WDL SYN-01", "", "300.04", "", "99,800.04"],
    ["03-04-2026", "03-04-2026", "WDL TFR SYN-03", "", "20.01", "", "99,780.03"],
]
FOOTER = [
    [],
    ["Statement Summary:"],
    [
        "Brought Forward",
        "Debit Count",
        "Credit Count",
        "",
        "Total Debits",
        "Total Credits",
        "Closing Balance",
    ],
    ["0.00", "2", "2", "", "320.05", "1,00,100.08", "99,780.03"],
    ["End of statement"],
]


def export_csv(path, rows):
    with path.open("w", newline="", encoding="utf-8-sig") as stream:
        csv.writer(stream).writerows(rows)


def invoke(src, dst, *extra):
    main(
        [
            str(src),
            str(dst),
            "--account",
            "Test Bank",
            "--pan",
            PAN,
            "--name",
            "Synthetic MOD",
            "--fd-reference",
            "000MOD-01",
            *extra,
        ]
    )


def test_sbi_conversion_and_reimport_add_only_new_interest(tmp_path):
    source, output = tmp_path / "test.csv", tmp_path / "converted.csv"
    export_csv(source, [*PREAMBLE, HEADER, OPENING, *DATA, *FOOTER])
    invoke(source, output)
    assert output.stat().st_mode & 0o777 == 0o600
    exact = output.read_bytes()
    parsed = parse_chavanni_csv(exact)
    assert [(e.event_type, e.trade_date, e.amount) for e in parsed.events] == [
        ("CONTRIBUTION", date(2026, 4, 1), Decimal("100000.03")),
        ("INTEREST", date(2026, 4, 2), Decimal("100.05")),
        ("WITHDRAWAL", date(2026, 4, 2), Decimal("300.04")),
        ("WITHDRAWAL", date(2026, 4, 3), Decimal("20.01")),
    ]
    (instrument,) = parsed.instruments.values()
    assert instrument.metadata["fixed_deposit"]["reference"] == "000MOD-01"
    cfg, conn = setup(tmp_path / "ledger")
    with conn:
        assert save(conn, cfg, exact, "first.csv")[1].inserted_events == 4
        more_interest = ["04-05-2026", "04-05-2026", "INTEREST CREDIT", "", "", "3.12", "99,783.15"]
        export_csv(source, [HEADER, OPENING, *DATA, more_interest])
        revised = tmp_path / "updated.csv"
        invoke(source, revised)
        assert save(conn, cfg, revised.read_bytes(), "updated.csv")[1].inserted_events == 1
        (state,) = replay_lots(load_ledger(conn)).cash_balances.values()
        assert state.balance == Decimal("99783.15")
        assert state.taxable_interest == Decimal("103.17")
    conn.close()
    with pytest.raises(SystemExit) as err:
        invoke(source, output)
    assert err.value.code == 2
    assert output.read_bytes() == exact


@pytest.mark.parametrize(
    ("column", "value", "reason"),
    [
        (0, "31-04-2026", "invalid post date"),
        (1, "01.04.2026", "invalid value date"),
        (2, "MATURITY INTEREST PROJECTION", "unknown or ambiguous"),
        (2, "INTEREST CREDIT REVERSAL 2026", "unknown or ambiguous"),
        (2, "NPB WDL", "debit/credit is ambiguous"),
        (4, "2.01", "debit/credit is ambiguous"),
        (5, "1,0,000.03", "invalid credit"),
        (6, "1,00,000.04", "running balance mismatch"),
    ],
)
def test_rejects_unknown_and_malformed_rows_without_publishing(
    tmp_path, capsys, column, value, reason
):
    source, output = tmp_path / "test.csv", tmp_path / "failed.csv"
    first = DATA[0][:]
    first[column] = value
    export_csv(source, [HEADER, OPENING, first])
    with pytest.raises(SystemExit) as err:
        invoke(source, output)
    assert err.value.code == 2
    message = capsys.readouterr().err
    assert reason in message
    assert value not in message
    assert not output.exists()


def test_rejects_summary_mismatch_and_activity_after_footer():
    incorrect = [*FOOTER[:3], [*FOOTER[3][:-1], "99,780.04"]]
    with pytest.raises(ConversionError, match="summary totals do not reconcile"):
        convert([HEADER, OPENING, *DATA, *incorrect])
    with pytest.raises(ConversionError, match="after the statement summary"):
        convert([HEADER, OPENING, *DATA, *FOOTER, DATA[-1]])


def test_partial_xlsx_requires_verified_opening_and_preserves_selected_dates(tmp_path):
    source, output = tmp_path / "partial.xlsx", tmp_path / "converted.csv"
    wb = Workbook()
    wb.active.title = "Instructions"
    data = wb.create_sheet("Transactions")
    data.append(HEADER)
    data.append(["", "", "BROUGHT FORWARD", "", "", "", "100.00"])
    data.append([date(2026, 4, 3), date(2026, 4, 2), "INTEREST CREDIT", "", None, 0.14, 100.14])
    wb.save(source)
    with pytest.raises(SystemExit):
        invoke(source, output)
    with pytest.raises(SystemExit):
        invoke(source, output, "--sheet", "Transactions")
    invoke(
        source,
        output,
        "--sheet",
        "Transactions",
        "--date-field",
        "value",
        "--opening-balance",
        "100",
    )
    (event,) = parse_chavanni_csv(output.read_bytes()).events
    assert (event.trade_date, event.event_type, event.amount) == (
        date(2026, 4, 2),
        "INTEREST",
        Decimal("0.14"),
    )
