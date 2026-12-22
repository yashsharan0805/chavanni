# SBI Multi Option Deposit statement converter

Convert a locally exported SBI Multi Option Deposit (MOD) statement into a Chavanni Universal CSV for detailed fixed-deposit tracking. The converter runs on your computer.

## Convert the statement

1. Export the unlocked statement to CSV or XLSX. Keep the transaction header and all rows, including the brought-forward balance and bank totals when present. The transaction header has **Post Date**, **Value Date**, **Description**, **Debit**, **Credit**, and **Balance** columns.
2. Run the command below from the repository root. Replace the example PAN and receipt reference with the deposit's actual values. Use the same Chavanni account, institution, owner PAN, and FD reference for each update. Choose a new filename for the output.

   ```bash
   python3 scripts/sbi_mod/convert_sbi_mod.py ./sbi-mod-export.csv ./chavanni-fd.csv \
     --account "Bank account label" \
     --institution "SBI" \
     --pan "ABCDE1234F" \
     --name "SBI MOD" \
     --fd-reference "FD-EXAMPLE"
   ```

3. In Chavanni, open **Imports**, choose **Chavanni Universal CSV**, and preview the converted file. Review the proposed changes before committing. Identical recorded movements are skipped on overlapping uploads. A changed movement may require conflict review.

CSV needs Python 3.10 or newer and uses the standard library. For XLSX input, use the Chavanni Python environment (which includes `openpyxl`) or install `openpyxl` in your own environment. For workbooks with multiple sheets, pass `--sheet "Transactions"` using the sheet's actual name.

The converter uses the posting date by default. Pass `--date-field value` to use the value date. Keep the date basis consistent on overlapping exports so the same movements match. For a partial statement, pass `--opening-balance AMOUNT` only when Chavanni already accounts for that balance. The output starts with the dated movements in the export.

## How rows are handled

| Statement row | Required direction | Chavanni event |
| --- | --- | --- |
| DEP TFR | Credit | CONTRIBUTION |
| INTEREST CREDIT | Credit | INTEREST |
| NPB WDL | Debit | WITHDRAWAL |
| WDL TFR | Debit | WITHDRAWAL |

The converter keeps the statement order and reconciles every running balance and any closing totals. A projected maturity amount in the statement header is informational. If a row is ambiguous, a balance fails to reconcile, or the output already exists, the converter exits without writing a CSV. Review the indicated row or ask the bank for a corrected export before retrying.

To record a bank-reported balance as of a date, use **Holdings → Bank accounts → Upload FD summary** and download the FD summary template. Its required columns are `account`, `pan`, `name`, `as_of`, and `balance`.

## Tests

Run the synthetic converter tests from the repository root.

```bash
uv run python -m pytest tests/ingest/test_sbi_mod_converter.py
```
