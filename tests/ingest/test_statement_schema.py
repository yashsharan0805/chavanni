"""Tests for unified statement schema (`statement_schema.py`) and `statement-v1` parser (issue #212)."""

from __future__ import annotations

import json
from decimal import Decimal

import pytest

from chavanni.core.ingest.parsers.chavanni_csv import parse_chavanni_csv
from chavanni.core.ingest.parsers.standard_statement import (
    parse_standard_statement,
    parse_standard_statement_dict,
)
from chavanni.core.ingest.statement_schema import (
    CORPORATE_ACTION_EVENT_TYPES,
    StatementValidationError,
    statement_v1_json_schema,
)


def test_schema_examples_all_parse_cleanly() -> None:
    schema = statement_v1_json_schema()
    assert len(schema["examples"]) == 4
    for idx, example in enumerate(schema["examples"]):
        parsed = parse_standard_statement_dict(example, transcribed_by_agent=True)
        assert parsed.source_kind == "statement_v1", f"example {idx}"
        assert parsed.transcribed_by_agent is True
        assert len(parsed.events) >= 1


def test_csv_and_statement_v1_full_parity() -> None:
    """Equity, MF, EPF, PPF, FD, NPS (contribution + charge + 2-row scheme change) match across CSV and statement-v1."""
    csv_lines = [
        "account,pan,institution,kind,isin,ticker,exchange,name,fd_reference,event_type,trade_date,quantity,price,amount,fees,employee_amount,employer_amount,voluntary_amount,taxable_corpus,pran,nps_tier,scheme_code,pension_fund_manager,asset_class,nps_charge,nps_scheme_change,change_id",
        "ZRD-01,ABCDE1234F,Zerodha,equity,INE002A01018,RELIANCE,NSE,Reliance Industries,,BUY,2024-06-15,10,2950.00,29500.00,45.50,,,,,,,,,,,,",
        "FOLIO-1,ABCDE1234F,Parag Parikh,mutual_fund,INF879O01027,,,PPFAS Flexi Cap,,BUY,2024-07-01,100.5,79.6020,8000.00,0,,,,,,,,,,,,",
        "EPF-1,ABCDE1234F,EPFO,epf,,,,EPF Account,,OPENING_LOT,2024-04-01,1,500000.00,500000.00,0,,,,120000.00,,,,,,,,",
        "EPF-1,ABCDE1234F,EPFO,epf,,,,EPF Account,,CONTRIBUTION,2024-04-30,1,1,15000.00,0,7500.00,7500.00,,,,,,,,,,",
        "PPF-1,ABCDE1234F,SBI,ppf,,,,SBI PPF,,CONTRIBUTION,2024-04-05,1,1,150000.00,0,,,,,,,,,,,,",
        "SBI-FD,ABCDE1234F,SBI,fixed_deposit,,,,SBI 1Y FD,FD-9988,CONTRIBUTION,2024-05-01,1,1,200000.00,0,,,,,,,,,,,,",
        ",ABCDE1234F,,nps,,,,HDFC NPS Scheme E Tier I,,BUY,2024-05-10,120.5,41.4938,5000.00,0,3000.00,2000.00,,,110012345678,I,SM008001,HDFC,E,,,",
        ",ABCDE1234F,,nps,,,,HDFC NPS Scheme E Tier I,,TRANSFER_OUT,2024-06-10,0.5,0,0,0,,,,,110012345678,I,SM008001,HDFC,E,true,,",
        ",ABCDE1234F,,nps,,,,HDFC NPS Scheme E Tier I,,TRANSFER_OUT,2024-07-10,20,0,0,0,,,,,110012345678,I,SM008001,HDFC,E,,true,chg-1",
        ",ABCDE1234F,,nps,,,,HDFC NPS Scheme C Tier I,,TRANSFER_IN,2024-07-10,30,0,0,0,,,,,110012345678,I,SM008002,HDFC,C,,true,chg-1",
    ]
    csv_parsed = parse_chavanni_csv("\n".join(csv_lines).encode("utf-8"))

    stmt_v1 = {
        "format": "statement-v1",
        "events": [
            {
                "account": "ZRD-01",
                "pan": "ABCDE1234F",
                "institution": "Zerodha",
                "kind": "equity",
                "isin": "INE002A01018",
                "ticker": "RELIANCE",
                "exchange": "NSE",
                "name": "Reliance Industries",
                "event_type": "BUY",
                "trade_date": "2024-06-15",
                "quantity": "10",
                "price": "2950.00",
                "amount": "29500.00",
                "fees": "45.50",
            },
            {
                "account": "FOLIO-1",
                "pan": "ABCDE1234F",
                "institution": "Parag Parikh",
                "kind": "mutual_fund",
                "isin": "INF879O01027",
                "name": "PPFAS Flexi Cap",
                "event_type": "BUY",
                "trade_date": "2024-07-01",
                "quantity": "100.5",
                "price": "79.6020",
                "amount": "8000.00",
                "fees": "0",
            },
            {
                "account": "EPF-1",
                "pan": "ABCDE1234F",
                "institution": "EPFO",
                "kind": "epf",
                "name": "EPF Account",
                "event_type": "OPENING_LOT",
                "trade_date": "2024-04-01",
                "quantity": "1",
                "price": "500000.00",
                "amount": "500000.00",
                "fees": "0",
                "taxable_corpus": "120000.00",
            },
            {
                "account": "EPF-1",
                "pan": "ABCDE1234F",
                "institution": "EPFO",
                "kind": "epf",
                "name": "EPF Account",
                "event_type": "CONTRIBUTION",
                "trade_date": "2024-04-30",
                "quantity": "1",
                "price": "1",
                "amount": "15000.00",
                "fees": "0",
                "employee_amount": "7500.00",
                "employer_amount": "7500.00",
            },
            {
                "account": "PPF-1",
                "pan": "ABCDE1234F",
                "institution": "SBI",
                "kind": "ppf",
                "name": "SBI PPF",
                "event_type": "CONTRIBUTION",
                "trade_date": "2024-04-05",
                "quantity": "1",
                "price": "1",
                "amount": "150000.00",
                "fees": "0",
            },
            {
                "account": "SBI-FD",
                "pan": "ABCDE1234F",
                "institution": "SBI",
                "kind": "fixed_deposit",
                "name": "SBI 1Y FD",
                "fd_reference": "FD-9988",
                "event_type": "CONTRIBUTION",
                "trade_date": "2024-05-01",
                "quantity": "1",
                "price": "1",
                "amount": "200000.00",
                "fees": "0",
            },
            {
                "pan": "ABCDE1234F",
                "kind": "nps",
                "pran": "110012345678",
                "nps_tier": "I",
                "scheme_code": "SM008001",
                "pension_fund_manager": "HDFC",
                "asset_class": "E",
                "name": "HDFC NPS Scheme E Tier I",
                "event_type": "BUY",
                "trade_date": "2024-05-10",
                "quantity": "120.5",
                "price": "41.4938",
                "amount": "5000.00",
                "fees": "0",
                "employee_amount": "3000.00",
                "employer_amount": "2000.00",
            },
            {
                "pan": "ABCDE1234F",
                "kind": "nps",
                "pran": "110012345678",
                "nps_tier": "I",
                "scheme_code": "SM008001",
                "pension_fund_manager": "HDFC",
                "asset_class": "E",
                "name": "HDFC NPS Scheme E Tier I",
                "event_type": "TRANSFER_OUT",
                "trade_date": "2024-06-10",
                "quantity": "0.5",
                "nps_charge": True,
            },
            {
                "pan": "ABCDE1234F",
                "kind": "nps",
                "pran": "110012345678",
                "nps_tier": "I",
                "scheme_code": "SM008001",
                "pension_fund_manager": "HDFC",
                "asset_class": "E",
                "name": "HDFC NPS Scheme E Tier I",
                "event_type": "TRANSFER_OUT",
                "trade_date": "2024-07-10",
                "quantity": "20",
                "nps_scheme_change": True,
                "change_id": "chg-1",
            },
            {
                "pan": "ABCDE1234F",
                "kind": "nps",
                "pran": "110012345678",
                "nps_tier": "I",
                "scheme_code": "SM008002",
                "pension_fund_manager": "HDFC",
                "asset_class": "C",
                "name": "HDFC NPS Scheme C Tier I",
                "event_type": "TRANSFER_IN",
                "trade_date": "2024-07-10",
                "quantity": "30",
                "nps_scheme_change": True,
                "change_id": "chg-1",
            },
        ],
        "snapshots": [
            {
                "account": "FOLIO-1",
                "pan": "ABCDE1234F",
                "institution": "Parag Parikh",
                "kind": "mutual_fund",
                "isin": "INF879O01027",
                "name": "PPFAS Flexi Cap",
                "as_of": "2024-07-31",
                "reported_units": "100.5",
                "reported_value": "8250.00",
            }
        ],
    }
    json_parsed = parse_standard_statement(json.dumps(stmt_v1).encode("utf-8"))

    assert len(json_parsed.events) == len(csv_parsed.events) == 10
    for ev_csv, ev_json in zip(csv_parsed.events, json_parsed.events, strict=True):
        assert ev_json.account_key == ev_csv.account_key
        assert ev_json.instrument_key == ev_csv.instrument_key
        assert ev_json.event_type == ev_csv.event_type
        assert ev_json.trade_date == ev_csv.trade_date
        assert ev_json.quantity == ev_csv.quantity
        assert ev_json.price == ev_csv.price
        assert ev_json.amount == ev_csv.amount
        assert ev_json.fees == ev_csv.fees
        assert ev_json.dedup_key == ev_csv.dedup_key
        assert ev_json.detail == ev_csv.detail

    assert len(json_parsed.snapshots) == 1
    assert json_parsed.snapshots[0].reported_units == Decimal("100.5")
    assert json_parsed.snapshots[0].reported_value == Decimal("8250.00")


@pytest.mark.parametrize("bad_val", [10, 10.5, True])
def test_statement_v1_rejects_non_string_decimals(bad_val: object) -> None:
    payload = {
        "format": "statement-v1",
        "events": [
            {
                "account": "ZRD-01",
                "kind": "equity",
                "isin": "INE002A01018",
                "name": "Reliance",
                "event_type": "BUY",
                "trade_date": "2024-06-15",
                "quantity": bad_val,
                "price": "100.00",
                "amount": "1000.00",
            }
        ],
    }
    with pytest.raises(StatementValidationError) as exc_info:
        parse_standard_statement_dict(payload)
    assert "events[0].quantity" in str(exc_info.value)

    snap_payload = {
        "format": "statement-v1",
        "events": [],
        "snapshots": [
            {
                "account": "FOLIO-1",
                "kind": "mutual_fund",
                "isin": "INF879O01027",
                "name": "PPFAS",
                "as_of": "2024-07-31",
                "reported_units": bad_val,
            }
        ],
    }
    with pytest.raises(StatementValidationError) as snap_exc:
        parse_standard_statement_dict(snap_payload)
    assert "snapshots[0].reported_units" in str(snap_exc.value)


@pytest.mark.parametrize("ca_type", sorted(CORPORATE_ACTION_EVENT_TYPES))
def test_statement_v1_rejects_corporate_action_event_types(ca_type: str) -> None:
    payload = {
        "format": "statement-v1",
        "events": [
            {
                "account": "ZRD-01",
                "kind": "equity",
                "isin": "INE002A01018",
                "name": "Reliance",
                "event_type": ca_type,
                "trade_date": "2024-06-15",
                "quantity": "10",
            }
        ],
    }
    with pytest.raises(StatementValidationError) as exc_info:
        parse_standard_statement_dict(payload)
    msg = str(exc_info.value)
    assert "events[0].event_type" in msg
    assert "propose_corporate_action" in msg


def test_statement_v1_rejects_nan_unknown_keys_and_redacts_pan() -> None:
    with pytest.raises(StatementValidationError):
        parse_standard_statement(b'{"format": "statement-v1", "events": [{"trade_date": NaN}]}')

    with pytest.raises(StatementValidationError) as unknown_exc:
        parse_standard_statement_dict(
            {
                "format": "statement-v1",
                "events": [
                    {
                        "kind": "equity",
                        "name": "Reliance",
                        "trade_date": "2024-06-15",
                        "quantity": "1",
                        "bogus_col": "x",
                    }
                ],
            }
        )
    assert "events[0].bogus_col" in str(unknown_exc.value)

    # Error messages must never leak a raw PAN.
    with pytest.raises(StatementValidationError) as pan_exc:
        parse_standard_statement_dict(
            {
                "format": "statement-v1",
                "events": [
                    {
                        "account": "ACC-FGHIJ5678K",
                        "pan": "FGHIJ5678K",
                        "kind": "fixed_deposit",
                        "isin": "INE002A01018",
                        "name": "FD",
                        "event_type": "CONTRIBUTION",
                        "trade_date": "2024-06-15",
                        "amount": "1000",
                    }
                ],
            }
        )
    assert "FGHIJ5678K" not in str(pan_exc.value)
