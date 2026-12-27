# Data Contracts & Policy Guardrails

This document summarizes the key payload contracts across the Apps Script control panel, n8n processing nodes, and offline verification tools.

## 1. Report Request Envelope (`src/apps-script/Code.gs`)

All report types share an async webhook submission contract validated in `Code.gs` before dispatch:

| Field | Applies To | Format / Rule |
|---|---|---|
| `report_type` | All | One of `positions`, `traffic`, `tasks` (composite final report), or `weekly` |
| `request_id` | All | Deterministic or UUID v4 correlation key used for async status polling |
| `project_key` | `positions`, optional in `tasks` | Configurable account-prefixed ID matching `SETTINGS.PROJECT_KEY_PATTERN` (`^[a-z][a-z0-9_-]*:[1-9]\d*$`, e.g. `tv1:101`, `acct1:42`) |
| `period_from`, `period_to` | `positions`, `weekly`, optional in `tasks` | Strict ISO dates `YYYY-MM-DD` with `period_from <= period_to` |
| `position_configuration_ids` | `positions`, optional in `tasks` | Optional sorted unique array of `region:<non-negative-int>` selectors; omitted means all enabled regions |
| `position_date_overrides` | `positions`, optional in `tasks` | Optional per-region `{ date_from, date_to }` map validated against preflight available dates |
| `traffic_provider` | `traffic`, optional in `tasks` | `gsc` (Google Search Console) or `metrica` (Yandex Metrica) |
| `gsc_property` | `gsc` traffic | Exact `sc-domain:<host>` or URL-prefix property URI |
| `metrica_counter_id` | `metrica` traffic | Positive integer string (`^[1-9]\d*$`) |
| `traffic_period_mode` | `traffic`, optional in `tasks` | `calendar` (calendar month comparison) or `explicit` (manual custom intervals) |
| `traffic_months_count` | `calendar` traffic | Integer `1..120` |
| `traffic_history_periods` | `explicit` traffic | Chronologically ordered array of `{ from, to, label? }` explicit intervals |
| `task_sheet_url` | `weekly`, optional in `tasks` | Valid Google Sheets URL (`https://docs.google.com/spreadsheets/d/<id>/...`) |

## 2. Tasks Normalization Envelope (`src/n8n/tasks-adapter.js`)

The tasks adapter transforms raw Google Sheets `values.get` responses (`FORMATTED_VALUE` 2D arrays) into a deterministic, JSON-safe envelope:

- **Public status fields**: `report_type: "tasks"`, `status` (`"success" | "empty" | "error"`), `tasks_ready` (boolean), `error_code`, `warnings` (privacy-safe messages containing no task prose, URLs, or assignees).
- **Normalized task collections**: `tasks_context_v2.current_tasks`, `tasks_context_v2.next_tasks`, `completed`, `waiting_client`, `waiting_client_groups`, `next_plan`, `counts`, `metrics`, and `status_groups`.
- **Evidence sidecar (`_tasks_recognition_evidence`)**: attached locally for auditability and workflow verification (raw row ledger, column schema resolution, block partition, row accounting, selection provenance), and stripped from the public user-facing response by downstream finalizers.

## 3. Explicit Open Policy Guardrails (`POLICY-01..04`)

Ambiguous domain rules are **never guessed silently** by the tracker recognizer or composite finalizer. Instead, they surface explicit policy codes tracked in `fixtures/tracker/unresolved-business-cases.json`:

| Policy ID | Scope | Conservative Default Behavior |
|---|---|---|
| `POLICY-01` | Non-calendar / partial-month custom reporting ranges | Refuses silent comparison-window inference or single-month auto-selection when a heading spans a partial or cross-month range; requires explicit period parameters or operator selection. |
| `POLICY-02` | Ambiguous / multi-block / yearless / unanchored ordinal sheet headings | Surfaces all candidate blocks and stops auto-selection (`selected_block = null`) when multiple blocks compete, a heading omits a year, or an ordinal month lacks an explicit anchor. |
| `POLICY-03` | Undated completed rows, carryovers, and mixed task/file status pairs | Preserves raw row counts and status pairs faithfully without fabricating dates or silently remapping unapproved status combinations. |
| `POLICY-04` | Partial-success vs. empty module outcomes in composite reports | Preserves per-module `success` / `empty` / `error` statuses distinctly during composite finalization without masking degraded sources as complete success. |

## 4. OOXML Export Verification Spec (`tools/offline/verify_report_exports.py`)

The CLI accepts `--xlsx <file> --docx <file> --expect <spec.json>` (plus optional `--show-values`) with the following assertion schema:

```json
{
  "xlsx_cells": [
    { "sheet": "Positions", "cell": "A1", "type": "string", "value": "alpha" },
    { "sheet": "Positions", "cell": "B1", "type": "number", "value": 0 },
    { "sheet": "Positions", "cell": "C1", "type": "blank" },
    { "sheet": "Positions", "cell": "D1", "type": "formula", "value": "1+1" },
    { "sheet": "Positions", "cell": "E1", "type": "boolean", "value": true }
  ],
  "docx": {
    "heading": "KPI",
    "stop_headings": ["Summary"],
    "rows": [
      { "index": 1, "cells": ["Metric", "Value"] },
      { "index": 2, "cells": ["Visits", "0"] }
    ],
    "chart_titles": []
  }
}
```

Exit codes: `0` on full pass, `1` on assertion mismatch, `2` on invalid specification or unreadable OOXML package.
