# Contributing

Chavanni is a private, local-first portfolio and Indian tax workbench for a household. Budgeting, everyday banking and debt tracking aren't part of it today; changing that needs a discussion with the maintainer in an issue first. Paid data feeds, getting around a site's bot protection and multi-tenant hosting won't be accepted.

## Where to start

| You want to… | Do this |
| --- | --- |
| Report a bug | [Open a bug](https://github.com/shantanugoel/chavanni/issues/new?template=bug.md) |
| Fix a clear bug, docs or tests | Open a PR |
| Add or request a broker CSV/Excel format | [Open a broker recipe](https://github.com/shantanugoel/chavanni/issues/new?template=broker-recipe.yml) |
| Build a plugin or connected app | Use [Extending Chavanni](docs/extending/README.md) and keep it in your own repo |
| Change anything listed below | [Open a proposal](https://github.com/shantanugoel/chavanni/issues/new?template=proposal.md) first |
| Report a security problem | Follow [SECURITY.md](SECURITY.md) |

## Propose first

Open a proposal before writing code for a new feature, asset type, page or file parser, a redesign, a database migration, a new dependency or network request, a tax interpretation, or a change to the API, MCP tools or extension contract.

1. Read [Core or extension?](docs/extending/README.md#core-or-extension) and search existing issues. If one covers it, comment there.
2. Fill in the proposal template. You can link a prototype branch or sketch.
3. Wait for the maintainer to add the `accepted` label and confirm the scope, then open the PR. If the scope changes, update the issue first.

A PR that skips this will be closed with a link back here, however good the code is.

## Pull requests

- Solve one problem per PR, and keep at most three open.
- Follow [Development](docs/development.md) to set up and run the checks.
- Commit under your own GitHub identity. Coding agents often set their own, which hides your contribution.

### Evidence

"Tests pass" isn't enough. Show the change working, using sample data only:

| Change | Show |
| --- | --- |
| UI | The same screen before and after, plus dark mode and phone width if they're affected. Add a short video only when a still can't show it, such as motion or a multi-step flow. |
| Figures | A worked example with the old and new result, plus the official source for tax |
| Bug fix | A test that fails before the fix and passes after |
| File import | See [File formats](#file-formats) |
| API, CLI or MCP | The request or command, and its output |

### File formats

Code that reads a broker, bank or depository file must be tried on a real one before the PR.

- **Say what you tested:** the report name, the period it covers, where to download it, and whether the row count and totals matched. Don't post its contents.
- **No real file?** Open an issue asking for the format instead, so someone who has one can help.
- **Add a test file.** Use the original only if it never held anyone's data, such as an exchange's public file or a blank template. Otherwise make a synthetic one with the same headings, layout, date and number formats and odd rows, but made-up people, holdings and amounts.
- **Don't redact a real statement.** Hidden text and file details can survive.

**Contribute this format** in the app makes a synthetic CSV/Excel sample. For PDFs, see [`mfcentral_pdf_builder.py`](tests/support/mfcentral_pdf_builder.py).

## Using AI

AI tools and agents are welcome. Name them in the PR, read every change before you submit it, and answer review questions yourself. PRs nobody has read will be closed.
