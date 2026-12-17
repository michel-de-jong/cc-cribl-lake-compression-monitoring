# Changelog

## 1.2.11

- Fixed: saving the schedule after 1.2.10 moved the saved searches into the Search Pack failed with HTTP 404 ("Entity with "scheduledSearch_…" ID does not exist"). Cribl moves a saved search into a Pack without the scheduler job that runs it, so the moved saved searches could not be updated and would not run.
- The App no longer moves saved searches into the Pack. It creates each one in the Pack, updates it once to check that Cribl gave it a scheduler job, and deletes the old ones outside the Pack only after that.
- **Save the schedule in Settings → Preferences** to repair saved searches that 1.2.10 moved: each is moved back out of the Pack to its scheduler job, created again in the Pack, and then deleted outside it.
- If Cribl creates a saved search in the Pack without a scheduler job, the save says so instead of reporting success; for saved searches not yet in the Pack, they stay outside it.
- If Cribl refuses to delete an old saved search outside the Pack, the save still succeeds and names it.
- **Remove schedule** also removes saved searches that 1.2.10 moved.
- Policies: moving the App's saved searches out of its Search Pack replaces moving them in.

## 1.2.10

- The scheduled saved searches live in the App's own Cribl Search Pack, `cc-lake-compression-searches`, instead of among everyone's saved searches. **Save the schedule in Settings → Preferences** to move them: the App creates the Pack and moves its saved searches into it with the same IDs (`PUT /search/saved/{id}/move`), behind a confirmation. If Cribl refuses to create the Pack or to move the first saved search (Packs are a Preview feature in Cribl Search), the saved searches stay outside it and the App says why.
- **Remove schedule** deletes the saved searches and the Search Pack.
- Preferences shows where each saved search lives; saved searches still outside the Pack show as out of date until the next save.
- Scheduled runs match their saved search when the ID appears as a whole word in the job's `correlationId` or job ID, because how a Pack qualifies these IDs is not documented.
- When none of the App's saved searches is visible (Search Users see only their own), opening the App still reads one page of scheduled jobs instead of none.
- New policies for the Search Pack, its saved searches, and moving the App's three saved searches into it.

## 1.2.9

- Fix: the Overview never used the scheduled results. Cribl Search rejected the App's scheduled-jobs request with HTTP 400 ("'offset' is required when 'limit' is provided"), and opening the App hid that error, so it kept the view from the last time the Searches ran. The request now sends `offset`, and pages back through up to 1,000 scheduled jobs until it finds the latest run of each of the App's saved searches. A Workspace without the App's saved searches makes no jobs request.
- If the scheduled runs cannot be looked up, the Overview says why instead of silently keeping the saved view.
- Refresh is now **Run Searches now**. Opening the App uses the cached results of the scheduled saved searches. The header and a line above the table say so, and that running the Searches now can take several minutes.
- Fix: the files Search failed with "This query uses operations that aren't supported across multiple Datasets" when a Lakehouse Dataset was included. It now lists the stored files with `.show objects(...) | summarize files=count(), bytes=sum(size) by dataset`, which reads no events, so it is also much cheaper. **Save the schedule again in Settings → Preferences** to update the saved search; until then it shows as using an older query.
- Small files use the listed stored bytes per file instead of an estimate from the Dataset's size and the days it holds. Events per file is no longer shown.
- Diagnostics: **File sizes** runs one `.show objects` Search instead of one Search per Dataset.

## 1.2.8

- Fix: Setup and Uninstall skip a group whose routing table has uncommitted changes, as documented. The check looked for `routes.yml`, but Cribl keeps the routing table in `local/cribl/pipelines/route.yml`, so it never triggered and Setup's own Route change could stay uncommitted. The check now matches exactly the group's `local/cribl/pipelines/route.yml` and `local/cribl/outputs.yml`, so pending changes in another Pack's own files no longer block Setup.

## 1.2.7

- Setup no longer tries to change the installed Pack's version. It refreshes the Pack's configuration in place, as in 1.2.3, and never removes or reinstalls the Pack. The upgrade attempts from 1.2.4 to 1.2.6, the version check in Diagnostics, and the Pack version test are removed. The Pack version for new installs is back to 1.1.0.
- The Cribl Lake-only Route filter from 1.2.3 stays; running Setup applies it.

## 1.2.6

- Fix: the Pack upgrade from 1.2.5 failed, because Cribl does not remove a Pack that a Route references ("Cannot uninstall Pack since it is being referenced by the route"). Setup now takes the App's Route out first, the same order Uninstall uses, removes and creates the Pack, and the next steps put the Route back. It all stays uncommitted until the single commit and deploy at the end of the run.
- If the removal or the new Pack fails, Setup puts the Route back right away. If even that fails, it stops before committing and says which uncommitted changes to discard.

## 1.2.5

- Fix: the Pack upgrade from 1.2.4 failed, because Cribl does not overwrite an empty Pack (`force` only applies when installing from a source). Setup now removes the App's Pack and creates it again at the new version, then adds the Pipeline and route, all before the single commit and deploy, so Workers keep the old Pack until the new one is complete.
- If Cribl refuses the removal, Setup keeps the installed Pack and refreshes it as before. If creating the new Pack fails, Setup stops before committing, says so, and the next run creates it. A Pack whose version the App cannot read is never removed.
- The Setup confirmation says that a Pack with another version is removed and created again.

## 1.2.4

- Pack version 1.2.0, for the Cribl Lake-only Route filter from 1.2.3.
- Setup upgrades an installed Pack whose version differs from the App's: it replaces it with an empty Pack of the new version (`POST /packs` with `force`) and adds the Pipeline and route again before the commit. Until now an installed Pack kept the version it was first installed with. The run log shows the old and new version, or the version Cribl kept if it could not overwrite the Pack.
- Diagnostics: **Setup in each Worker Group** flags a group whose Pack version differs from the App's.
- A test fails when the Pack, its Route, or its Destination changes without a Pack version bump.

## 1.2.3

- The Pack's Route now copies `total.out_bytes` of Cribl Lake Destinations only. Other Destination types count bytes differently and never entered the ratio, but their rows were stored in `cc_lake_compression_metrics`. Run Setup again in each Worker Group to apply it; Diagnostics flags a Route from an earlier version.
- Diagnostics: **Pack bytes vs. Leader metrics** compares Cribl Lake Destinations only, and **Output names in Stream metrics** matches only `cribl_lake:` output names, the same ones the Searches use.
- The README and the Documentation page explain how Destinations count bytes and why only Cribl Lake Destinations are used.

## 1.2.2

- Fix: setting up the scheduled refresh failed with HTTP 400 because the saved search names contained a colon, which Cribl Search rejects. Names now use only letters, digits, spaces, and hyphens.
- Scheduled refresh: a **Custom cron per Search** option gives each saved search its own cron expression, checked as you type, with its runs per day and a warning for volume Searches that run more than hourly.
- The Dataset page has a **Back to Overview** button that returns to the Overview with its filter and sort.

## 1.2.1

- Strict mode is off by default (`appAuthMode: legacy`), so upgrading the App no longer turns it back on. Calls run with the signed-in user's permissions plus the paths in `policies.yml`.
- Removed an unused icon file from the package.

## 1.2.0

- Opening the App shows the last Overview right away, saved in the App's KV store. It runs Searches only on Refresh, or when there is neither a saved view nor a scheduled run.
- Scheduled refresh in **Settings, Preferences**: saved searches in Cribl Search measure the volume every hour, 4 hours, 12 hours, or day. The Overview reads their stored results instead of running Searches. Optional daily small-file detection.
- A page per Dataset: daily volume, feeds, warnings, file sizes, stored size at full retention, and estimated storage cost.
- Estimated Cribl Lake storage cost in credits per month, now and at full retention, at a configurable rate (list rates for Cribl-managed and self-managed storage, or a custom rate).
- Small files are flagged on the Overview and the Dataset page with the recommended Max file open time and Max file idle time. Counts come from the daily files Search or the last Diagnostics File sizes run, which is now saved.
- The missing-Pack warning and the Setup recommendation appear only when the Pack would change a number, that is when Stream's own metrics leave held days estimated.
- Measured and held days show tenths below 100 days, so a gap of a few hours is visible.
- New policies for the scheduled jobs list and the App's three saved searches.
- `npm run smoke`: headless Chrome against a mocked API checks that pages render and that reopening the Overview starts no Search.

## 1.1.4

- Explain ratios below 1:1 (small files and per-file overhead) and add the Diagnostics File sizes check.

## 1.1.3

- Drop the duplicate `data_insights` copy of every metric in `cribl_metrics`, which doubled the uncompressed size.
- Find each Dataset's oldest event with a few small Searches and save it, instead of guessing its age from the first metric.
- Diagnostics: Stream events vs. stored events.

## 1.1.2

- Compare like with like: the uncompressed size covers the data the Dataset holds, with unmeasured days estimated from the average daily volume and marked Estimated.
- Read up to about 30 days of volume history from Stream's `cribl_metrics`.

## 1.1.1

- Setup reuses the built-in Cribl Internal metrics Source through a Route in each Worker Group.

## 1.0.3 to 1.0.8

- Setup is re-runnable and finds the App's Pack. It updates existing Pack items and matches short deploy hashes.
- Policies use `*` for variable segments, and `/products/stream/groups/*` is declared.
- The metrics Dataset is renamed to `cc_lake_compression_metrics` (`lake_` is a reserved prefix).
- Fixed a Setup page crash and shortened the Documentation page.

## 1.0.2

- First installable release. The packaged App now ships from `main`.
