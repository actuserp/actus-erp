// Reporting math shared by the computed pages (Dec 12, 2026 sweep).
//
// Capacity: the percentage is booked hours over capacity hours.
// 27 of 40 hours is 68 percent, 32 of 40 is 80, 38 of 40 is 95, and
// 35 of 40 is 88. The sweep found those four values rotated onto the
// wrong rows, so the one formula lives here with tests.
//
// Multi-currency: a rate is units of the foreign currency per one
// unit of base currency, or the inverse when the stored row says so.
// A stored rate of exactly 1 for a currency that is not the base
// (JPY, AUD, CHF, SEK against USD) is a placeholder, not a real
// rate: converting with it would silently report foreign amounts as
// base amounts. Such rows convert to null and the caller shows the
// rate as missing instead of 1, and the USD total sums only the
// rows that really converted.

export function capacityPercent(bookedHours: number, capacityHours: number): number | null {
  if (!Number.isFinite(bookedHours) || !Number.isFinite(capacityHours) || capacityHours <= 0) return null;
  return Math.round((bookedHours / capacityHours) * 100);
}

export type CurrencyRate = {
  currency: string;
  /** Stored rate value. */
  rate: number;
  /** True when rate means base units per foreign unit. */
  inverted?: boolean;
};

export function isPlaceholderRate(currency: string, rate: number, baseCurrency: string): boolean {
  if (currency.trim().toUpperCase() === baseCurrency.trim().toUpperCase()) return false;
  return !Number.isFinite(rate) || rate <= 0 || rate === 1;
}

/** Convert an amount to the base currency, or null when no real rate exists. */
export function convertToBase(
  amount: number,
  currency: string,
  rate: number,
  baseCurrency: string,
  inverted = false
): number | null {
  if (!Number.isFinite(amount)) return null;
  if (currency.trim().toUpperCase() === baseCurrency.trim().toUpperCase()) {
    return Math.round(amount * 100) / 100;
  }
  if (isPlaceholderRate(currency, rate, baseCurrency)) return null;
  const converted = inverted ? amount * rate : amount / rate;
  return Math.round(converted * 100) / 100;
}

export type CurrencyLine = { amount: number; currency: string; rate: number; inverted?: boolean };

/** Base-currency total over the lines that really convert, plus how many did not. */
export function convertedTotal(
  lines: CurrencyLine[],
  baseCurrency: string
): { total: number; converted: number; unconverted: number } {
  let total = 0;
  let converted = 0;
  let unconverted = 0;
  for (const line of lines) {
    const value = convertToBase(line.amount, line.currency, line.rate, baseCurrency, line.inverted);
    if (value === null) {
      unconverted += 1;
    } else {
      total += value;
      converted += 1;
    }
  }
  return { total: Math.round(total * 100) / 100, converted, unconverted };
}
