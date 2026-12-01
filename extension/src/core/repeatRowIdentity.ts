import type { FormField } from '../content/adapters/types';
import { hasAnswer, readFieldValue } from '../content/run/fieldValues';
import { dateText, parseDate } from './dateFields';
import { resolveCanonicalValue, type CanonicalField } from './fieldSchema';
import type { Profile } from './models';
import { sectionCanonical } from './repeatRowFields';

type Section = NonNullable<FormField['repeatSection']>;
type Reason = 'ambiguous_repeat_row' | 'unmatched_repeat_row';
const IDENTITY = new Set<CanonicalField>(['education_school', 'education_degree', 'education_field', 'education_start_date', 'education_end_date',
  'experience_company', 'experience_title', 'experience_start_date', 'experience_end_date', 'website', 'website_type']);

function normalize(value: string, canonical: CanonicalField): string {
  const date = canonical.endsWith('_date') && parseDate(value);
  return date ? dateText(date) : value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function bindSection(rows: FormField[][], section: Section, profile: Profile): void {
  const websites = [
    { type: 'LinkedIn', url: profile.contact.linkedin }, { type: 'GitHub', url: profile.contact.github },
    { type: 'Portfolio', url: profile.contact.website }
  ].filter(w => w.url);
  const ids = section === 'website' ? websites.map(w => w.type) : profile[section].map(r => r.id);
  const candidates = ids.map((_, i) => i);
  const analyses = rows.map(fields => {
    const filled = fields.filter(field => hasAnswer(field) ||
      Object.values(field.dateParts || {}).some(part => part.value.trim()));
    const evidence = new Map<CanonicalField, string>();
    const canonical = fields.map(sectionCanonical).filter((c): c is CanonicalField => Boolean(c));
    // A section with two employer controls but no identifiable row boundaries cannot be bound.
    const duplicate = new Set(canonical).size !== canonical.length;
    for (const field of filled) {
      const key = sectionCanonical(field);
      const value = readFieldValue(field);
      if (key && value && IDENTITY.has(key)) evidence.set(key, normalize(value, key));
    }
    const choices = !duplicate && evidence.size ? candidates.filter(i => {
      for (const [key, actual] of evidence) {
        const expected = section === 'website' ? (key === 'website_type' ? websites[i].type : websites[i].url) :
          resolveCanonicalValue(key, profile, [], { rowIndex: i });
        if (!expected) return false;
        const saved = normalize(expected, key);
        if (saved !== actual && !(key.endsWith('_date') && /^\d{4}(-\d{2})?$/.test(actual) && saved.startsWith(actual + '-'))) return false;
      }
      return true;
    }) : [];
    return { fields, filled: filled.length > 0, duplicate, evidence, choices };
  });

  // Resolve all populated rows before assigning blank rows. Reserve ambiguous candidates as
  // well so a blank row cannot take a record that might already be represented on this page.
  const reserved = new Set(analyses.flatMap(row => row.choices));
  const remaining = candidates.filter(i => !reserved.has(i));
  const occurrences = new Map<string, number>();
  for (const row of analyses) {
    let index: number | undefined;
    let reason: Reason | undefined;
    if (row.duplicate) reason = 'ambiguous_repeat_row';
    else if (!row.filled) index = remaining.shift();
    else if (row.choices.length === 1) {
      const i = row.choices[0];
      const competing = analyses.some(other => other !== row && other.choices.length === 1 && other.choices[0] === i);
      if (competing) reason = 'ambiguous_repeat_row';
      else index = i;
    } else if (row.choices.length > 1) reason = 'ambiguous_repeat_row';
    let key: string;
    if (index === undefined) {
      reason ??= 'unmatched_repeat_row';
      const evidence = Array.from(row.evidence).sort(([a], [b]) => a.localeCompare(b));
      const identity = `unmatched:${JSON.stringify(evidence)}`;
      const occurrence = occurrences.get(identity) || 0;
      occurrences.set(identity, occurrence + 1);
      key = `${identity}:${occurrence}`;
    } else {
      key = `profile:${ids[index] || index}`;
    }
    for (const field of row.fields) {
      field.repeatRowKey = `${section}:${key}`;
      field.profileRowIndex = index;
      field.manualOnlyReason = field.type === 'manual' ? 'unsupported_control' : reason;
    }
  }
}

/** Bind complete repeat sections, including prefilled rows, before deciding which fields to write. */
export function bindRepeatRows(fields: FormField[], profile: Profile): void {
  const sections = new Map<Section, Map<Element | number, FormField[]>>();
  for (const field of fields) {
    if (!field.repeatSection) continue;
    const rows = sections.get(field.repeatSection) || new Map<Element | number, FormField[]>();
    const key = field.repeatRowElement ?? field.rowIndex ?? 0;
    const row = rows.get(key) || [];
    row.push(field);
    rows.set(key, row);
    sections.set(field.repeatSection, rows);
  }
  for (const [section, rows] of sections) bindSection([...rows.values()], section, profile);
}
