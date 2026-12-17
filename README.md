# Cribl Lake Compression Monitoring

Shows how well each Cribl Lake Dataset compresses: stored size, uncompressed size, compression ratio, and how much of it was measured rather than estimated.

This README uses fixed section names and a fixed metadata table so it can be rendered as normal Markdown today and parsed into App Gallery components later.

## Summary

Cribl Lake Compression Monitoring is a Cribl app for understanding Cribl Lake storage efficiency. It helps users see the compression ratio of every Lake Dataset, compare Datasets and formats, and export the numbers with their caveats for capacity and cost discussions.

## What This App Does

* Primary purpose: per-Dataset compression ratio for Cribl Lake, computed as the bytes Stream sent to the Dataset divided by the size Lake stores.
* Key capabilities:
  * Overview of every Lake Dataset with stored size, uncompressed size, ratio, percent saved, measured days out of held days, and status.
  * Totals across Datasets, filtering, sorting, deep links that keep filter and sort, and CSV export with retention, measured and held days, the estimate flag, and warnings per row.
  * A page per Dataset with its daily volume, feeds, warnings, file sizes, the stored size at full retention, and an estimated storage cost.
  * An estimated Cribl Lake storage cost in credits per month, now and once every Dataset holds its full retention, at a rate you can change.
  * Small-file detection: Datasets whose files hold under a megabyte are flagged with the Destination settings that fix it.
  * Optional scheduled refresh: saved searches in the App's Cribl Search Pack measure the volume on a schedule, so opening the App reads their stored results instead of running Searches. The last view is saved and shown right away on the next visit.
  * One-click Setup that installs a small metrics Pack in the selected Stream Worker Groups, commits only the Pack's files, and deploys them.
  * Diagnostics that check the App's assumptions against your Workspace and show the raw API responses.
* Intended users:
  * Admins and platform owners responsible for Cribl Lake and Stream.
* Works with:
  * Cribl.Cloud, Lake, Stream, Search.

## When To Use This App

* Estimate how much raw data a Dataset represents, or what retention changes would cost.
* Compare compression between Datasets and formats (JSON, Parquet, and so on).
* Show stakeholders the storage savings of Cribl Lake, with the caveats attached.

## Before You Install

* Required Cribl product or deployment type: Cribl.Cloud with Cribl Lake, Stream, and Search. Cribl 4.20.3 or later.
* Required permissions or roles: an admin installs the App and shares it. The App installs with Strict mode off (`appAuthMode: legacy` in `package.json`), so installs and upgrades keep it off: calls run with the signed-in user's own permissions plus the paths in `config/policies.yml`, which Cribl grants to every user the App is shared with. **Every user the App is shared with can run Setup and Uninstall**, which create a Lake Dataset, add a Pack, a Destination, and a Route to Stream Worker Groups, and commit and deploy those groups. Share the App only with people who may do that. An admin can turn Strict mode on in the App's **Permissions** tab; the App can then call only the paths in `config/policies.yml`.
* Required external systems or APIs: none.
* Required configuration values: none. Setup creates everything it needs.
* Known limits or prerequisites: the optional scheduled refresh creates a Cribl Search Pack with saved searches that run as the user who sets it up. Packs are a Preview feature in Cribl Search. Uncompressed sizes are only measured for data sent by Stream Cribl Lake Destinations: about 30 days back from Stream's own `cribl_metrics`, and up to 90 days once Setup runs. Days that were not measured are estimated from the average daily volume.

## Installation

Use Marketplace installation as the default path whenever the app is available there. This gives users the easiest install path and makes future upgrades simpler.

### Install From Marketplace or URL
1. Go to Apps in your Cribl environment.
2. Choose the Marketplace or import from URL option.
3. If the app is available in the Cribl Marketplace, install it directly from there.
4. If the app is distributed as a Marketplace-hosted URL, use the URL to import it.
5. Review the app details and complete installation.

### Install From Git
Import the repository's `main` branch. Its root contains the packaged App next to the source code: `package.json`, `README.md`, `static/index.html`, and `default/policies.yml`.

* Repository: `https://github.com/michel-de-jong/cc-cribl-lake-compression-monitoring.git`
* Branch: `main`

### If The App Is Not Yet In The Cribl Marketplace
1. Go to the app's GitHub repository.
2. Open the Releases section.
3. Download the `.tgz` app package for the version you want.
4. In Cribl, go to Apps and choose import from file.
5. Upload the downloaded `.tgz` file.
6. Review the app details, including the requested API permissions, and complete installation.

## Configuration

**Settings, Preferences** holds the two settings, both optional:

* **Scheduled refresh**: how often the volume Searches run, and whether a Search counts files per Dataset for small-file detection. Presets run the volume Searches every hour, 4 hours, 12 hours, or daily, and the files Search daily at 02:20 UTC. **Custom cron per Search** gives each saved search its own 5-field cron expression in UTC; the App checks each expression, shows its runs per day, and warns when a volume Search would run more than hourly. Saving creates or updates the App's saved searches in Cribl Search; **Remove schedule** deletes them.
* **Storage cost rate**: credits per GB per month used for the cost estimates. Presets are the list rates for Cribl-managed storage (0.05) and a self-managed storage location (0.02); enter a custom rate if your contract differs.

Other constants live in `src/config.ts`:

| Setting | Required | Description | Example | Scope |
|---|---|---|---|---|
| Metrics Dataset | No | Lake Dataset the Pack writes to; created by Setup | `cc_lake_compression_metrics` (90 days, JSON) | shared |
| Pack | No | Pack installed by Setup in each selected Worker Group | `cribl-lake-compression-metrics` 1.0.0 | per Worker Group |
| Rollup window | No | How often the Pack writes a byte total per Destination | 5 minutes | shared |
| Metrics window | No | Longest period summed for the uncompressed size | 90 days | shared |
| Stale threshold | No | Age of the Lake stored size after which a row is flagged | 2 days | shared |

## How To Use

### Typical Workflow
1. Open the App and go to **Settings, Setup**.
2. Review the Worker Groups. Groups with Cribl Lake Destinations are pre-selected.
3. Select **Install**, review the confirmation (Dataset, Pack, the commit rule, deploy), and confirm.
4. Watch each group go through install, configure, commit, deploy, and wait for Workers.
5. After 5 to 10 minutes, open **Overview**. Ratios appear marked **Estimated** until the measured days cover all the data a Dataset holds.
6. Optionally, in **Settings, Preferences**, set up a scheduled refresh so opening the App no longer runs Searches, and set your storage rate.
7. Select a Dataset name for its daily volume, file sizes, growth, and cost.

### First-Run Checklist
* Run **Settings, Diagnostics** and confirm the version, Lake Dataset sizes, and Destination mapping checks pass.
* Run Setup in every Worker Group that writes to Cribl Lake. Groups without the Pack are named in row warnings.
* About an hour after Setup, run Diagnostics again and check **Pack bytes vs. Leader metrics**, **Metrics Dataset volume**, and **Stream events vs. stored events**.
* For Parquet Datasets, optionally run the sampled check in Diagnostics to see how Stream's byte count compares with the stored event text.
* For a ratio below 1:1, run **File sizes** in Diagnostics: it shows the files per day and the average data per file for each Dataset (one `.show objects` Search that reads no events, on request). The result is saved, so the Overview flags small files from it until a newer count replaces it.

### How the numbers are calculated
* **Stored size**: Lake's `currentSizeBytes` for the Dataset, calculated once a day; the date is shown in **Size date**.
* **Uncompressed size**: Stream's `total.out_bytes` for each Cribl Lake Destination that writes to the Dataset, for the data the Dataset holds. Two Cribl Search jobs read it: one over Stream's built-in `cribl_metrics` (about 30 days), one over the Pack's `cc_lake_compression_metrics` (up to 90 days). `cribl_metrics` holds a second copy of every metric under the `data_insights` namespace; the App drops that copy. Per Destination and day the larger value of the two sources is used.
  * Measured days are summed up to the stored size date.
  * Held days that were not measured are estimated as the average daily volume times those days.
  * Held days run from the Dataset's oldest retained event to the stored size date, capped at the retention. The App finds the oldest event with a few small Search jobs per Dataset (each asks whether any event is older than a given hour, stopping at the first event), then saves it in the App's KV store and reuses it while the retention is unchanged.
* **Ratio**: uncompressed divided by stored, shown as N:1 with percent saved. Estimated ratios start with ≈.
* **Measured / held**: days of held data whose volume was measured, out of the days of data the Dataset holds.
* **At full retention**: stored size divided by held days, times the retention. Shown once a Dataset holds at least a day of data.
* **Storage cost**: stored GB (1 GB = 10^9 bytes) times the rate in **Settings, Preferences**. An estimate only: FinOps Center shows actual usage.
* **Small files**: the files each Dataset wrote in the last 24 hours and their stored bytes, from `.show objects`, which lists the stored files without reading events and works for Lakehouse Datasets too. The data per file is the bytes Stream sent on the last full day divided by the files, or the files' stored bytes divided by the files when Stream's bytes are unknown. Under 1 MB per file is flagged.

### Where the Overview data comes from
* The first visit runs the Searches, then saves the result in the App's KV store.
* Later visits show that saved view right away. If a scheduled run finished after it was saved, the App reads that run's stored results (no new Search) and saves the new view. Otherwise it starts nothing; **Run Searches now** runs the Searches again, which can take several minutes.
* Scheduled loads reuse saved Dataset ages and do not probe new ones, so a new Dataset shows **Age unknown** until the Searches run again.
* The header says whether the numbers are cached results of the scheduled Searches or results of Searches the App ran, and when. If the App cannot look up the scheduled runs, the Overview says why and keeps the saved view.

### Caveats
* Lake reports only the total stored size, so a ratio is **Estimated** until every held day was measured. The estimate assumes a steady daily volume, so it can be off when volume swings. Datasets with retention over 90 days always stay Estimated.
* "Uncompressed" means the bytes the Stream Destination counted before compression. It can differ from the size at the original source.
* Each Destination type counts `total.out_bytes` its own way ([How Destinations Count Bytes Sent](https://docs.cribl.io/stream/destinations/#how-destinations-count-bytes-sent)). Cribl Lake is in the object-storage group, which counts the content before compression, so the App uses only Cribl Lake Destinations. Other types (HTTP, TCP, Splunk, message queues, Cribl HTTP or TCP hops between Worker Groups) are not counted, so data that passes through them on its way to a Lake Destination is not counted twice. An Output Router counts nothing itself; the Lake Destination it forwards to does. Retries and failed deliveries are not counted.
* Data that reaches a Dataset by any path other than a Stream Cribl Lake Destination is not counted. The App only detects this when no Destination maps to the Dataset (status **No Stream feed**).
* Destinations that choose the Dataset per event cannot be attributed; their bytes are listed under **Bytes not attributed to a Dataset**.
* The stored size is a daily snapshot, so expect up to about a day of skew.
* A ratio below 1:1 is real, not a calculation error: Cribl Lake stores more than Stream sent. It usually means many small files, where each file's fixed overhead (for Parquet: schema, column statistics, footer) outweighs the compression. Raise **Max file open time** and **Max file idle time** on the Cribl Lake Destination to write fewer, larger files.
* The CSV export carries retention, measured and held days, the estimate flag, and all warnings for each row.
* The projection and cost assume the current daily volume continues; they are not a bill.

## Permissions

The App calls only the Cribl API paths declared in `config/policies.yml`. A unit test (`src/api/policies.test.ts`) fails if code calls an undeclared path or if a declared path is unused.

If a call is denied or fails, the App keeps working with what it could load and names what is missing. For example, a Worker Group whose Packs cannot be read is reported as unknown instead of hiding its Datasets.

### Cribl API Endpoints Used

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/v1/system/info` | Cribl version (Diagnostics) |
| POST | `/api/v1/system/metrics/query` | Leader metrics for output naming, history, and the byte cross-check (Diagnostics) |
| GET | `/api/v1/products/lake/lakes/default/datasets` | Datasets with stored size (`includeMetrics=true`) |
| POST | `/api/v1/products/lake/lakes/default/datasets` | Create the metrics Dataset (Setup) |
| GET | `/api/v1/products/stream/groups`, `.../groups/<group>` | List Stream Worker Groups; deployed config version while waiting for Workers |
| GET | `/api/v1/m/<group>/system/inputs` | Find the built-in Cribl Internal metrics Source (never changed) |
| GET, POST | `/api/v1/m/<group>/system/outputs` | Cribl Lake Destinations and their Datasets; create the App's Destination |
| PATCH, DELETE | `/api/v1/m/<group>/system/outputs/lake_compression_metrics_writer` | Update or remove the App's Destination |
| GET, PATCH | `/api/v1/m/<group>/routes/default` | Add or remove the App's Route |
| GET, POST, DELETE | `/api/v1/m/<group>/packs`, `.../packs/cribl-lake-compression-metrics` | Find, create, and remove the App's Pack |
| GET, POST, PATCH | `/api/v1/m/<group>/p/cribl-lake-compression-metrics/{pipelines, routes/default}` | Configure the Pack's Pipeline and route |
| DELETE | `/api/v1/m/<group>/p/cribl-lake-compression-metrics/system/outputs/lake_compression_metrics_writer` | Remove the Destination that versions before 1.1.0 put inside the Pack |
| GET | `/api/v1/version/status?group=<group>` | Pending files, to commit only what Setup changed |
| POST | `/api/v1/version/commit` | Commit those files (`{ message, group, files }`) |
| PATCH | `/api/v1/master/groups/<group>/deploy` | Deploy the commit |
| POST | `/api/v1/m/default_search/search/jobs` | Search for uncompressed bytes (`cribl_metrics` and the metrics Dataset), Dataset age probes, and Diagnostics queries |
| GET | `/api/v1/m/default_search/search/jobs?type=scheduled` | Find the latest run of the App's scheduled saved searches |
| GET | `/api/v1/m/default_search/search/jobs/<job>`, `.../results` | Poll and read Search results, including the stored results of scheduled runs |
| GET, POST | `/api/v1/m/default_search/search/saved` | List saved searches outside a Pack; create them there only when Cribl refuses the Search Pack (Preferences) |
| PATCH, DELETE | `/api/v1/m/default_search/search/saved/cc_lake_compression_{history,pack,files}` | Update or remove the App's saved searches from before 1.2.10, which sit outside a Pack |
| PUT | `/api/v1/m/default_search/p/cc-lake-compression-searches/search/saved/cc_lake_compression_{history,pack,files}/move` | Move a saved search that 1.2.10 moved into the Pack without its scheduler job back out, to delete it there |
| GET, POST, DELETE | `/api/v1/m/default_search/packs`, `.../packs/cc-lake-compression-searches` | Find, create, and remove the App's Search Pack |
| GET, POST, PATCH, DELETE | `/api/v1/m/default_search/p/cc-lake-compression-searches/search/saved`, `.../saved/<id>` | The App's scheduled saved searches in its Search Pack |

## External API Access

### Default Configuration
* `config/policies.yml` — the Cribl API paths above.
* `config/proxies.yml` — empty. The App makes no external calls.

### External Endpoints
None.

## Data And Storage

* The App stores nothing in the browser. Its app-scoped KV store, which needs no policy, holds each Dataset's oldest-event time (`dataset-age/<Dataset>`), the last Overview (`overview/snapshot`, trimmed to stay under the store's value limit), the storage rate (`settings`), and the last Diagnostics file counts (`file-sizes/latest`).
* The scheduled refresh, when set up, creates the Cribl Search Pack `cc-lake-compression-searches` (Cribl Search, Packs) with up to three saved searches: `cc_lake_compression_history` (Stream's `cribl_metrics`), `cc_lake_compression_pack` (the metrics Dataset, when the Pack is installed), and `cc_lake_compression_files` (files per Dataset, daily unless given its own cron). They run as the user who saved them, are shared so every App user can read their results, and keep their last 2 results.
* Versions before 1.2.10 saved these searches outside a Pack. Saving the schedule creates them again in the Search Pack with the same IDs, updates each once to check that Cribl gave it the scheduler job that runs it, and deletes the old ones outside the Pack only after that. The App never moves a saved search into the Pack, because Cribl moves it without its scheduler job. If Cribl refuses to create the Pack, or creates the first saved search in it without a scheduler job (Packs are a Preview feature in Cribl Search), the saved searches stay outside it and the App says why. **Remove schedule** deletes the saved searches and the Search Pack.
* Setup creates the Lake Dataset `cc_lake_compression_metrics` (90 days, JSON). In each selected Worker Group it installs the Pack `cribl-lake-compression-metrics` (the rollup Pipeline), the Cribl Lake Destination `lake_compression_metrics_writer`, and the Route `lake_compression_out_bytes` at the top of the `default` routing table. The Route copies `total.out_bytes` of Cribl Lake Destinations from the built-in Cribl Internal metrics Source (a singleton Stream creates in every group; Setup never changes it) and is not final, so other Routes still get every event. Setup commits only the Pack and the files it changed, and skips a group whose routing table (`local/cribl/pipelines/route.yml`) or `local/cribl/outputs.yml` already has uncommitted changes. The Pack writes one event per Cribl Lake Destination, Worker Group, and 5-minute window with these fields: `_time`, `bytes`, `output`, `worker_group`, `metric_name`, `schema_version`. Diagnostics shows the measured volume.
* Setup commits only the Pack's files and the group files it changed during the run; other pending changes stay uncommitted. It never deploys changes it did not commit.
* Uninstall removes the Pack from a group, commits that removal, and deploys it. The metrics Dataset and its data are kept until retention ends; delete the Dataset in Cribl Lake if you no longer need it.

## Support

### Internal Only
This app is intended for internal use and proof-of-concept workflows. It should not be treated as a generally supported production app unless its support model changes. Contact the maintainer at mdejong@cribl.io.

## Known Limitations

* Only lake `default` is read. The API has no endpoint to list lakes.
* Only data sent by Stream Cribl Lake Destinations is measured: about 30 days back, and up to 90 days after Setup.
* Ratios are estimates until every held day was measured; Datasets with retention over 90 days always show an estimate.
* Destinations with a per-event (dynamic) Dataset cannot be attributed.
* Stored size comes from a daily calculation in Lake.
* Scheduled runs read whatever the saving user may see in Cribl Search. If App users cannot see the scheduled jobs, the Overview falls back to the saved view and **Run Searches now**.

## Troubleshooting

### The App Opens But Some Features Do Not Work
* A warning above the table names each call that failed. A 403 means the path is not granted to the App; check that the installed version's `policies.yml` matches the one in this repository.
* Run **Settings, Diagnostics** and share the raw responses (review them first; they contain Dataset and Destination names).

### Ratios Stay On "Waiting for metrics"
* A ratio needs at least an hour of measured volume. Check **Setup in each Worker Group** in Diagnostics.

### Status "Age unknown"
* The Search jobs that find a Dataset's oldest event failed; the error is shown above the table. **Run Searches now** retries. The first load after installing or upgrading runs these Searches for every Dataset Stream writes to, so it takes longer.
* If **Output names in Stream metrics** fails, the metric's output names do not match the Destinations and bytes land under **Bytes not attributed to a Dataset**.

### The Overview Still Runs Searches After Setting Up A Schedule
* The Overview uses a scheduled run only after it completes. **Settings, Preferences** shows the last run of each saved search and any failure.
* If the schedule is marked out of date (for example after installing the Pack or adding Datasets, or after upgrading to a version with a new query), save it again.
* Before 1.2.9 the App never found the scheduled runs (Cribl Search rejected its jobs request without an `offset`) and hid that error, so the Overview kept the view from the last time the Searches ran. Errors from that lookup now show on the Overview and in **Settings, Preferences**.

### Saving The Schedule Fails With HTTP 404, "scheduledSearch_… ID Does Not Exist"
* Version 1.2.10 moved the saved searches into the Search Pack, and Cribl moved them without the scheduler job that runs them, so they cannot be updated and do not run. Install 1.2.11 or later and save the schedule in **Settings, Preferences**: the App moves each of them back out to its scheduler job, creates it again in the Pack, and then deletes the old one.

### Scheduled Runs Stop After Moving To The Search Pack
* Packs are a Preview feature in Cribl Search. If **Settings, Preferences** shows no completed run for a saved search in the Pack after its cron should have run, check the saved search under Cribl Search, Packs, `cc-lake-compression-searches`. The Overview keeps its saved view and says when the scheduled Searches have not completed recently; **Run Searches now** still works.

### The Files Search Fails With "Operations That Aren't Supported Across Multiple Datasets"
* Before 1.2.9 the files Search summarized events across all Datasets, which Cribl Search refuses when one of them is a Lakehouse Dataset. Save the schedule again in **Settings, Preferences** so the saved search uses the `.show objects` query.

### Setup Stops At "Wait for Workers"
* Deployment is eventually consistent. Check the group in Stream, then run Setup again; completed steps are skipped.

## Development

```bash
npm install
npm run dev       # Live Preview in your Cribl Workspace
npm test          # unit tests (node:test, no network)
npm run lint
npm run build
npm run smoke     # headless Chrome against a mocked API: pages render, reopening starts no Search
npm run package   # bumps the version, writes build/<name>-<version>.tgz
```

Cribl installs the App from the repository root, so `static/` and `default/` are committed build output. Never edit them by hand. To release:

1. `npm run package` bumps the version and builds the `.tgz`.
2. `npm run sync:package` copies `static/` and `default/` from that `.tgz` into the repository root.
3. Commit everything on `main`, tag it `v<version>`, and push. Attach the `.tgz` to a GitHub release for file import.

`npm test` fails if `default/*.yml` no longer matches `config/*.yml` or `static/index.html` is missing.

* The build never calls a live Workspace. API clients follow the OpenAPI spec that the Create App wizard downloads as `openapi.json`. That file is not committed; the fixtures in `src/__fixtures__/spec/` are extracted from its examples (`scripts/extract-spec-fixtures.mjs`), so tests and builds do not need it.
* Assumptions that only a live Workspace can confirm are checked at runtime on the Diagnostics page (see `SPIKES.md`).

## Project Layout

```text
src/
  App.tsx              shell: navigation and routes
  host-theme.ts        Cribl light and dark theme bridge
  config.ts            constants (Dataset, Pack, windows)
  api/                 typed clients for Lake, Stream, Search, and system APIs
  domain/              pure logic: mapping, coverage, ratio, CSV, query, table state
  data/                Overview loader, snapshot, scheduled runs, preferences
  pack/                Pack definition (Source, Pipeline, Destination, Route)
  setup/               install and uninstall flow
  diagnostics/         runtime checks
  pages/               Overview, Dataset, Documentation, Settings (Setup, Preferences, Diagnostics)
config/
  policies.yml         Cribl API access grants
  proxies.yml          external domains (none)
static/                generated: built UI that Cribl serves (npm run sync:package)
default/               generated: packaged copies of config/*.yml (npm run sync:package)
scripts/
  extract-spec-fixtures.mjs    test fixtures from the OpenAPI spec examples
  sync-packaged-app.mjs        packaged App into static/ and default/
  smoke.mjs                    browser smoke test with a mocked API (npm run smoke)
CHANGELOG.md           changes per version
SPIKES.md              runtime checks: assumptions and how Diagnostics verifies them
README.md
```

## Versioning And Releases

* Semantic versioning. The App version is in `package.json`; the Pack version is in `src/config.ts`.
* Setup refreshes the Pack configuration on every run, so upgrading the App and running Setup again updates the Pack. The installed Pack keeps the version it was first installed with: Cribl cannot overwrite an empty Pack, and Setup does not remove and reinstall it.

## Contributing

Open an issue or pull request in the repository. Run `npm test`, `npm run lint`, and `npm run build` before proposing changes.

## License

No license has been chosen yet.

## App Metadata

| Field | Value |
|---|---|
| App Name | Cribl Lake Compression Monitoring |
| App ID | cc-cribl-lake-compression-monitoring |
| Version | 1.2.11 |
| Author | Internal Team |
| Support Model | internal-only |
| Support Label | Internal Only |
| Support Contact | mdejong@cribl.io |
| License | Not specified |
| License File | Not specified |
| Product Tags | lake, stream, search |
| Category | Monitoring |
| Audience | admin, platform-owner |
| Availability | preview |
| Requires External Access | no |
| Repository | https://github.com/michel-de-jong/cc-cribl-lake-compression-monitoring |
| Documentation | In-app Documentation page |
| README Schema Version | 1.0 |
