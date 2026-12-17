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

Confirm in a live Workspace after setting up a schedule in Settings → Preferences. Each item has a fallback, so a failure degrades to the saved view plus Run Searches now instead of breaking the Overview.

1. **Files Search across Datasets.** Failed: `dataset in (...) | summarize ... by dataset` is refused when a Lakehouse Dataset is included ("This query uses operations that aren't supported across multiple Datasets"). Since 1.2.9 the query is `.show objects(a, b) | summarize files=count(), bytes=sum(size) by dataset`; a run over the last 24 hours with a Lakehouse Dataset and another Lake Dataset returned one row per Dataset. Still to confirm: the first scheduled run after saving the schedule again.
2. **Scheduled jobs visible to every App user.** The saved searches are saved with `isPrivate: false` and run as the user who saved them. Open the App as a different user and check that the header says "Cached results of the scheduled Searches". If not, the jobs list does not include another user's scheduled jobs, and that user sees the saved view and runs Searches with Run Searches now.
3. **Jobs list matching.** Failed before matching: `GET /search/jobs?type=scheduled&limit=200` returns HTTP 400 "missing 'offset' parameter, 'offset' is required when 'limit' is provided", which the Overview hid. Since 1.2.9 the request sends `offset` and pages back up to 1,000 jobs. Still to confirm: Preferences shows the last scheduled run of each saved search, matched by `correlationId` (the saved search ID, per the OpenAPI `SearchJob` schema) or a job ID that starts with `<saved search id>.`.

Result: items 1 and 3 failed in 1.2.8 and are fixed in 1.2.9; items 2 and 3 matching still to confirm.

## VERIFY-11: Saved searches in a Search Pack (1.2.10)

Search Packs are a Preview feature, and the OpenAPI spec documents saved searches with a `schedule` under `/m/default_search/p/{pack}/search/saved` without saying how scheduling behaves inside a Pack. Confirm in a live Workspace after saving the schedule in Settings → Preferences:

1. **Pack creation.** `POST /m/default_search/packs` with an ID and no `source` creates the empty Pack `cc-lake-compression-searches`. If Cribl refuses, the App keeps the saved searches outside a Pack and shows the reason in a warning toast.
2. **Move.** `PUT /search/saved/{id}/move` with `{ context: { id: 'cc-lake-compression-searches', type: 'pack' } }` moves each saved search from before 1.2.10 into the Pack, keeping its ID and schedule. If the first move fails, the App keeps them outside and says why.
3. **Scheduled runs inside the Pack.** The saved searches in the Pack run on their cron. Check Cribl Search, Packs, `cc-lake-compression-searches`, and the job list.
4. **Job matching.** Preferences shows the last run of each saved search in the Pack. The App matches the saved search ID as a whole word in `correlationId` or the job ID, so `<id>`, `<pack>.<id>`, `<pack>:<id>`, and `<id>.<run>` all match. If none of these hold, record the actual `correlationId` and job ID format here.
5. **Results for every App user.** Another App user's Overview says "Cached results of the scheduled Searches" (as VERIFY-10 item 2, now for Pack runs).

Result: not yet run.
