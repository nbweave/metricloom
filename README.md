# MetricLoom

Deterministic, zero-dependency **Node.js 22 + Python 3.11+ stdlib** toolkit for automated SEO reporting pipelines across Google Apps Script, n8n workflows, search analytics providers (Topvisor, Google Search Console, Yandex Metrica), Google Sheets task trackers, and OOXML (`.xlsx` / `.docx`) report exports.

## Highlights

- **Zero external runtime or test dependencies**: built purely on Node.js 22 (`node:test`, `node:vm`, `node:crypto`, `node:assert`) and Python standard library (`unittest`, `zipfile`, `xml.etree.ElementTree`, `decimal`).
- **Conservative, multi-locale spreadsheet recognizer (`src/tracker/tracker-recognition.js`)**: parses semi-structured SEO plan and tracker sheets (both English and Russian headers/month headings) without silent row loss, fabricated dates, or unsafe guessing across ambiguous blocks.
- **Deterministic reporting period engine (`src/periods/explicit-traffic-periods.js`)**: resolves calendar-month and explicit custom comparison windows with strict date validation and chronological history ordering.
- **Static n8n Code-node bundler & local VM runner (`tools/n8n/`)**: packages runtime-neutral modules into a verifiable, self-contained n8n Code-node bundle (`src/n8n/generated/tasks-normalize.bundle.js`) with forbidden-token scanning (`require`, `eval`, `process`, `fetch`, `fs`) and executes isolated synthetic workflow graphs inside `node:vm`.
- **Fail-closed Google Apps Script sandbox (`tools/offline/apps-script-sandbox.mjs`)**: runs `src/apps-script/Code.gs` and `src/apps-script/Sidebar.html` completely offline inside `node:vm` with deterministic clocks, seeded DOM elements, and blocked cloud/network globals.
- **Pure-stdlib OOXML export verifier (`tools/offline/verify_report_exports.py`)**: validates `.xlsx` cell types/formulas/values (distinguishing numeric `0`, blanks, formulas, and string literals) and `.docx` KPI tables and embedded PNG chart anchors with redacted-by-default failure diagnostics.

## Quickstart

### Prerequisites

- Node.js `>= 22.0.0`
- Python `>= 3.11`

### Run the Full Verification Suite

```bash
# Run all Node.js offline tests (521 tests) + Python OOXML export verifier tests (9 tests)
npm test

# Verify the generated n8n Code-node bundle matches its source modules byte-for-byte
npm run bundle:check
```

### Individual Commands

```bash
# Node test suites (n8n modules, Apps Script sandbox, tracker recognition)
npm run test:node

# Python OOXML export verifier unit tests
npm run test:py

# Regenerate src/n8n/generated/tasks-normalize.bundle.js from tracker-recognition.js + tasks-adapter.js
npm run bundle:build

# Verify an .xlsx + .docx report pair against an independent JSON assertion spec
python3 tools/offline/verify_report_exports.py \
  --xlsx path/to/positions.xlsx \
  --docx path/to/report.docx \
  --expect path/to/expected.json
```

## Repository Layout

```text
metricloom/
├── src/
│   ├── apps-script/              # Google Sheets control panel (Code.gs + Sidebar.html)
│   ├── n8n/                      # Pluggable n8n Code-node modules (GSC, Topvisor, Metrica, Tasks, AI budget/diagnostics, composite assembly)
│   │   └── generated/            # Deterministically bundled n8n Code node (tasks-normalize.bundle.js)
│   ├── periods/                  # Calendar & explicit custom reporting period resolver
│   └── tracker/                  # Runtime-neutral, multi-locale spreadsheet structure recognizer
├── tools/
│   ├── n8n/                      # Code-node bundler (--bundle-only / --check) & node:vm workflow double runner
│   └── offline/                  # Fail-closed Apps Script VM sandbox & pure-stdlib OOXML export verifier
├── fixtures/
│   ├── n8n/                      # Sanitized synthetic workflow, adapter, resolution, and GSC availability cases
│   ├── tracker/                  # Structural plan-sheet cases & unresolved policy contracts
│   └── tracker-recognition/      # Executable multi-schema recognition fixture packs
├── tests/
│   ├── n8n/                      # Unit & VM-double tests for n8n node modules and bundler
│   ├── offline/                  # Apps Script sandbox, period validation, UI panel, and universal config tests
│   ├── output/                   # Python unittest suite for OOXML .xlsx/.docx export verification
│   └── tracker/                  # Tracker recognition, schema resolution, and sanitization invariant tests
├── docs/
│   ├── ARCHITECTURE.md           # System topology, runtime neutrality, and sandbox boundaries
│   └── DATA-CONTRACTS.md         # Webhook payloads, module envelopes, and explicit policy boundaries
├── package.json
├── pyproject.toml
└── .github/workflows/ci.yml
```

## Documentation

- [Architecture & Verification Boundaries](docs/ARCHITECTURE.md)
- [Data Contracts & Policy Guardrails](docs/DATA-CONTRACTS.md)

## License

MIT License — see [LICENSE](LICENSE).
