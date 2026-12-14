# Runtime checks

The App was built offline against the OpenAPI spec bundled with the scaffold (`info.version` `4.21.1-56d22d04`), without calling a live Workspace. Assumptions that only a live Workspace can confirm are checked at runtime instead: **Settings, Diagnostics** runs each check as the signed-in user and shows the raw response next to the conclusion. Review those responses before sharing them; they contain Dataset and Destination names.

## Checks on the Diagnostics page

| Item | How it is verified | Design choice that removed the build-time dependency |
|---|---|---|
| VERIFY-1 lakeId, Dataset fields, stored size | Diagnostics: **Lake Dataset sizes** | Lake `default` is assumed (no list endpoint). Datasets without `metrics` show **No stored size**. |
| VERIFY-2 `output` dimension format | Diagnostics: **Output names in Stream metrics** | The Pack and the Searches keep outputs named `cribl_lake:<id>`, the only Destination type whose byte count (content before compression) compares with stored size. Unmatched Lake bytes are listed, never dropped. |
| VERIFY-3 Parquet byte count | Diagnostics: **Stream count vs. stored event text** (explicit, confirmed, 0.1% sample) | Wording of "uncompressed" in the UI, README, and CSV. |
| VERIFY-4 forwarded field names, volume | Diagnostics: **Metrics Dataset volume** | The Pack writes its own schema (`_time, bytes, output, worker_group, metric_name, schema_version`); the day is derived in Search. |
| VERIFY-5 Search job API | Overview load (fails into **Metrics unavailable**) and every Search-based check | NDJSON parser tested on the spec's example. |
| VERIFY-6 Pack install, selective commit, deploy | Setup run log per group (committed files, commit ID, Workers on version) | Pack built from documented endpoints; the commit lists only the Pack's files and the group files Setup changed. |
| VERIFY-7 Destination to Dataset | Diagnostics: **Cribl Lake Destinations** | Reads `destPath` or `dataset` (the spec's own example uses `dataset`). Dynamic Datasets are listed as unattributable. |
| VERIFY-8 version | Diagnostics: **Cribl version** | `minLogStreamVersion` 4.20.3. |
| VERIFY-9 Leader metrics history | Diagnostics: **Leader metrics history**, then **Pack bytes vs. Leader metrics** | Not used for the ratio, only for the cross-check. |

## VERIFY-10: Scheduled refresh (1.2.0)

Confirm in a live Workspace after setting up a schedule in Settings → Preferences. Each item has a fallback, so a failure degrades to the saved view plus Refresh instead of breaking the Overview.

1. **`dataset in (...)` in the files Search.** `cc_lake_compression_files` uses `dataset in ("a", "b") | summarize events=count(), files=dcount(source) by dataset`. Check its first run in Settings → Preferences (or in Search, under the saved search). If it fails, small files are still flagged from the Diagnostics File sizes check.
2. **Scheduled jobs visible to every App user.** The saved searches are saved with `isPrivate: false` and run as the user who saved them. Open the App as a different user and check that the header says "From the scheduled Search". If not, the jobs list does not include another user's scheduled jobs, and that user sees the saved view and runs Searches on Refresh.
3. **Jobs list matching.** The App matches scheduled jobs by `correlationId` (the saved search ID, per the OpenAPI `SearchJob` schema) or by a job ID that starts with `<saved search id>.`. If neither matches, Preferences shows "No completed run yet" after runs completed.

Result: _pending_
