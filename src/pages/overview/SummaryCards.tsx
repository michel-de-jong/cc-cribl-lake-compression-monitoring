import { Card, EMPTY_CELL_PLACEHOLDER, Text } from '@capra/core';
import { formatCredits, monthlyCredits } from '../../domain/cost';
import type { Summary } from '../../domain/coverage';
import { formatBytes, formatPercent, formatRatio } from '../../domain/format';

type MetricCardProps = {
  title: string;
  value: string;
  description: string;
};

export function MetricCard({ title, value, description }: MetricCardProps) {
  return (
    <Card>
      <Card.Header>
        <Card.Title>{title}</Card.Title>
      </Card.Header>
      <Card.Content>
        <div className="metric-body">
          <Text variant="metric-md" as="p">
            {value}
          </Text>
          <Text variant="body-sm-normal" color="secondary" as="p">
            {description}
          </Text>
        </div>
      </Card.Content>
    </Card>
  );
}

type SummaryCardsProps = { summary: Summary; datasetCount: number; creditsPerGbMonth: number };

export function SummaryCards({ summary, datasetCount, creditsPerGbMonth }: SummaryCardsProps) {
  const ratio = summary.ratio !== undefined ? formatRatio(summary.ratio) : EMPTY_CELL_PLACEHOLDER;
  const saved = summary.percentSaved !== undefined ? `${formatPercent(summary.percentSaved)} smaller than raw. ` : '';
  const grows = summary.projectedStoredBytes > summary.storedBytes * 1.01;
  const projected = grows ? ` About ${formatBytes(summary.projectedStoredBytes)} once every Dataset holds its full retention.` : '';
  const projectedCost = grows ? ` About ${formatCredits(monthlyCredits(summary.projectedStoredBytes, creditsPerGbMonth))} at full retention.` : '';

  return (
    <div className="metric-grid">
      <MetricCard
        title="Stored size"
        value={formatBytes(summary.storedBytes)}
        description={`All ${datasetCount} Datasets, as last calculated by Cribl Lake.${projected}`}
      />
      <MetricCard
        title="Uncompressed size"
        value={summary.datasetsWithRatio > 0 ? formatBytes(summary.uncompressedBytes) : EMPTY_CELL_PLACEHOLDER}
        description={`Bytes Stream sent for the data held by Datasets that have a ratio${summary.isEstimate ? ', partly estimated' : ''}.`}
      />
      <MetricCard
        title="Compression ratio"
        value={summary.isEstimate && summary.ratio !== undefined ? `≈ ${ratio}` : ratio}
        description={`${saved}${summary.isEstimate ? 'Estimated: assumes a steady daily volume.' : 'Measured over all held data.'} ${summary.datasetsWithRatio} of ${datasetCount} Datasets have a ratio.`}
      />
      <MetricCard
        title="Storage cost per month"
        value={`≈ ${formatCredits(monthlyCredits(summary.storedBytes, creditsPerGbMonth))}`}
        description={`Estimate at ${creditsPerGbMonth} credits per GB.${projectedCost} Actual usage is in FinOps Center.`}
      />
    </div>
  );
}
