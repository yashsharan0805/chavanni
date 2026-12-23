"""Statement parsers package: one parser list and the shared interface."""

from chavanni.core.ingest.parsers import (
    cas_pdf,
    cdsl_dpc9,
    chavanni_csv,
    mapped,
    standard_statement,
    zerodha,
)
from chavanni.core.ingest.parsers.interface import (
    PARSERS,
    Detection,
    Parser,
    detect,
    match_accounts,
    parse,
)

PARSERS.extend(
    [
        cas_pdf.PARSER,
        zerodha.PARSER,
        cdsl_dpc9.DPC9_PARSER,
        cdsl_dpc9.CSV_PARSER,
        standard_statement.PARSER,
        chavanni_csv.PARSER,
        mapped.PARSER,
    ]
)

__all__ = [
    "PARSERS",
    "Detection",
    "Parser",
    "detect",
    "match_accounts",
    "parse",
]
