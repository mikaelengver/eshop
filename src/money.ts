/** All amounts are integers in öre (1/100 SEK) to avoid floating point errors. */

const formatter = new Intl.NumberFormat('sv-SE', { style: 'currency', currency: 'SEK' });

export function formatSek(ore: number): string {
  return formatter.format(ore / 100);
}

/** Parses "199", "199,50", "199.50" or "1 299" into öre. Returns null for invalid input. */
export function parseSek(input: string): number | null {
  const cleaned = input.replace(/[\s ]/g, '').replace(/kr$/i, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

/** VAT contained in a VAT-inclusive amount, e.g. 125 kr at 25% contains 25 kr. */
export function vatFromGross(gross: number, ratePercent: number): number {
  return Math.round((gross * ratePercent) / (100 + ratePercent));
}
