/** Human-readable numbers for the plot readouts. */

const metreFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1,
  minimumFractionDigits: 0,
});

const wahFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1,
  minimumFractionDigits: 0,
});

/** `1,234.5 m²` */
export function formatSquareMetres(areaM2: number): string {
  return `${metreFormatter.format(areaM2)} m²`;
}

const numberFormatters = new Map<number, Intl.NumberFormat>();

/** `1,234.5`: grouped digits with exactly `digits` decimals. */
export function formatNumber(value: number, digits = 0): string {
  let formatter = numberFormatters.get(digits);
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
    numberFormatters.set(digits, formatter);
  }
  return formatter.format(value);
}

/**
 * Thai land units: 1 rai = 1,600 m², 1 ngan = 400 m², 1 sq wah = 4 m².
 *
 * Rounds the square-wah remainder to one decimal and carries into ngan/rai so the result never
 * reads `3 ngan 100 sq wah` (e.g. `2 rai 1 ngan 37.5 sq wah`).
 */
export function formatRaiNganWah(areaM2: number): string {
  if (!Number.isFinite(areaM2) || areaM2 <= 0) return '0 sq wah';

  let wah = areaM2 / 4;
  let rai = Math.floor(wah / 400);
  wah -= rai * 400;
  let ngan = Math.floor(wah / 100);
  let sqWah = Math.round((wah - ngan * 100) * 10) / 10;

  if (sqWah >= 100) {
    sqWah = 0;
    ngan += 1;
  }
  if (ngan >= 4) {
    ngan -= 4;
    rai += 1;
  }

  const parts: string[] = [];
  if (rai > 0) parts.push(`${rai} rai`);
  if (ngan > 0) parts.push(`${ngan} ngan`);
  if (sqWah > 0 || parts.length === 0) parts.push(`${wahFormatter.format(sqWah)} sq wah`);
  return parts.join(' ');
}
