import { Text } from '@capra/core';
import { formatUtcDay } from '../domain/dates';
import { formatBytes } from '../domain/format';

const HEIGHT = 120;
const GAP = 2;

/** Bars of bytes per UTC day; each bar's title gives the day and the exact size. */
export function DailyBars({ daily, label }: { daily: [number, number][]; label: string }) {
  if (daily.length === 0) {
    return (
      <Text variant="body-sm-normal" color="secondary" as="p">
        No daily volume measured yet.
      </Text>
    );
  }
  const max = Math.max(...daily.map(([, bytes]) => bytes), 1);
  const barWidth = 12;
  const width = daily.length * (barWidth + GAP);
  return (
    <div className="daily-bars">
      <svg viewBox={`0 0 ${width} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={label} className="daily-bars__chart">
        {daily.map(([dayMs, bytes], index) => {
          const height = Math.max(1, (bytes / max) * HEIGHT);
          return (
            <rect key={dayMs} className="daily-bars__bar" x={index * (barWidth + GAP)} y={HEIGHT - height} width={barWidth} height={height}>
              <title>{`${formatUtcDay(dayMs)}: ${formatBytes(bytes)}`}</title>
            </rect>
          );
        })}
      </svg>
      <div className="daily-bars__axis">
        <Text variant="body-sm-normal" color="secondary">
          {formatUtcDay(daily[0][0])}
        </Text>
        <Text variant="body-sm-normal" color="secondary">
          Peak {formatBytes(max)}
        </Text>
        <Text variant="body-sm-normal" color="secondary">
          {formatUtcDay(daily[daily.length - 1][0])}
        </Text>
      </div>
    </div>
  );
}
