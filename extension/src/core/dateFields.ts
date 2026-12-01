import type { FormField } from '../content/adapters/types';

type DateParts = NonNullable<FormField['dateParts']>;
type DateValues = Partial<Record<keyof DateParts, string>>;

// Parse calendar components directly. A month or a day missing from the profile stays unknown.
export function parseDate(value: string): DateValues | null {
  const text = value.trim();
  const iso = /^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?$/.exec(text);
  const monthYear = /^(\d{1,2})\/(\d{4})$/.exec(text);
  const namedMonth = /^([a-z]+)\.?\s+(\d{4})$/i.exec(text);
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const year = iso?.[1] || monthYear?.[2] || namedMonth?.[2];
  if (!year || +year === 0) return null;
  let month = iso?.[2] || monthYear?.[1];
  if (namedMonth) {
    const name = namedMonth[1].toLowerCase();
    const index = months.findIndex(m => [m.toLowerCase(), m.slice(0, 3).toLowerCase()].includes(name));
    if (index < 0) return null;
    month = String(index + 1);
  }
  const day = iso?.[3];
  if (month && (+month < 1 || +month > 12)) return null;
  if (day && (+day < 1 || +day > new Date(Date.UTC(+year, Number(month), 0)).getUTCDate())) return null;
  return { year, month: month?.padStart(2, '0'), day: day?.padStart(2, '0') };
}

export function dateValuesFor(field: FormField, value: string): DateValues | null {
  const parts = parseDate(value);
  if (!parts) return null;
  const requiredParts = field.dateParts ? Object.keys(field.dateParts) :
    (field.element as HTMLInputElement).type === 'month' ? ['year', 'month'] : ['year', 'month', 'day'];
  if (!requiredParts.every(key => parts[key as keyof DateParts])) return null;
  return Object.fromEntries(requiredParts.map(key => [key, parts[key as keyof DateParts]]));
}

export function dateText(parts: DateValues): string {
  return [parts.year, parts.month, parts.day].filter(Boolean).join('-');
}

export function readSegmentedDate(parts: DateParts): string {
  const values: DateValues = {};
  for (const key of ['year', 'month', 'day'] as const) {
    const input = parts[key];
    if (!input) continue;
    if (!/^\d+$/.test(input.value) || (key === 'year' && input.value.length !== 4)) return '';
    values[key] = key === 'year' ? input.value : input.value.padStart(2, '0');
  }
  const value = dateText(values);
  return parseDate(value) ? value : '';
}
