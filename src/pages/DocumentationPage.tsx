import { Breadcrumb, Breadcrumbs, PageHeader, Prose } from '@capra/core';
import { HISTORY_DATASET_ID, METRICS_DATASET_ID, METRICS_WINDOW_DAYS } from '../config';

export function DocumentationPage() {
  return (
    <div className="page">
      <PageHeader
        breadcrumbs={
          <Breadcrumbs>
            <Breadcrumb>Documentation</Breadcrumb>
          </Breadcrumbs>
        }
      />
      <div className="page-body">
        <Prose>
          <h2>How it works</h2>
          <p>
            Ratio = bytes Stream sent for the data a Dataset holds ÷ size Cribl Lake stores. The bytes come from Stream&apos;s own metrics
            in <code>{HISTORY_DATASET_ID}</code> (about 30 days) and from <code>{METRICS_DATASET_ID}</code> (up to {METRICS_WINDOW_DAYS}{' '}
            days), which Setup fills with a Route, a Pack, and a Destination in each Worker Group.
          </p>
          <p>
            Each Destination type counts the bytes it sends its own way. Only Cribl Lake Destinations are used: they count the content
            before compression, which is the uncompressed size the ratio needs. Retries and failed deliveries are not counted.
          </p>

          <h2>Estimated ratios</h2>
          <p>
            Cribl Lake reports only the total stored size. For days of held data that were not measured, the App uses the average daily
            volume. This assumes a steady daily volume, so it can be off when volume swings. How many days a Dataset holds comes from
            its oldest event, found once with a few small Searches and saved by the App.
          </p>

          <h2>Ratio below 1:1</h2>
          <p>
            Cribl Lake stores more than Stream sent, usually because of many small files: each file&apos;s fixed overhead outweighs the
            compression. Raise Max file open time and Max file idle time on the Cribl Lake Destination. Settings → Diagnostics → File sizes
            shows the files per day.
          </p>

          <h2>Fast opening with a schedule</h2>
          <p>
            The App saves the last Overview and shows it right away on the next visit. With a scheduled refresh (Settings → Preferences),
            saved searches in the App&apos;s Cribl Search Pack measure the volume on a schedule and the App reads their cached results, so
            opening it runs no Search. The header says when the cached results are from. Run Searches now measures again and can take
            several minutes.
          </p>

          <h2>Growth and cost</h2>
          <p>
            At full retention = stored size ÷ days held × retention. Cost = stored GB × the rate in Settings → Preferences. Both assume
            the current daily volume continues and are estimates; FinOps Center shows actual usage.
          </p>

          <h2>Small files</h2>
          <p>
            A Dataset is flagged when its files hold under a megabyte on average, from the daily files Search or the last File sizes run in
            Diagnostics. Both list the stored files with the .show objects command, which reads no events and works for every Lake
            Dataset, including Lakehouse ones. Its page shows files per day, the data per file, and the recommended Max file open time and
            Max file idle time.
          </p>

          <h2>Not counted</h2>
          <ul>
            <li>Data not sent by a Stream Cribl Lake Destination (status: No Stream feed).</li>
            <li>Destinations that pick the Dataset per event.</li>
          </ul>

          <h2>Permissions</h2>
          <p>Everyone with access to this App can run Setup and Uninstall, which change and deploy Worker Groups.</p>

          <h2>Problems?</h2>
          <p>Run Settings → Diagnostics.</p>
        </Prose>
      </div>
    </div>
  );
}
