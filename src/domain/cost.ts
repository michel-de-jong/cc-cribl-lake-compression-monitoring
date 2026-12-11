const BYTES_PER_GB = 1e9;

/** Credits a month for keeping `bytes` in Cribl Lake at `creditsPerGbMonth`. */
export function monthlyCredits(bytes: number, creditsPerGbMonth: number): number {
  return (bytes / BYTES_PER_GB) * creditsPerGbMonth;
}

export function formatCredits(credits: number): string {
  const digits = credits !== 0 && credits < 10 ? 2 : credits < 100 ? 1 : 0;
  return `${credits.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })} credits`;
}

export function isValidRate(rate: number): boolean {
  return Number.isFinite(rate) && rate >= 0 && rate <= 100;
}
