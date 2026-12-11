import type { FormField } from '../content/adapters/types';

/**
 * Interactive fill asks about one thing at a time. Most things are one question; a job, a school
 * or an address block is several lines that only make sense together, so it is asked as one card.
 */
export interface ProposalUnit {
  fields: FormField[];
  /** Heading for a group's card. Absent for a single question. */
  title?: string;
}

const ADDRESS_LINES = new Set(['address_line1', 'address_line2', 'city', 'state', 'postal_code', 'country']);
const SECTION_TITLES = { education: 'Education', experience: 'Work experience', website: 'Website' } as const;

/**
 * Partitions one pass's fields, keeping form order.
 *  - Repeat group: the lines sharing a `repeatRowKey`, placed where the row's first line is.
 *  - Address group: consecutive lines outside a repeat section whose canonical key is an address
 *    line, city, state or province, postal code or country. `FormField` has no address-block
 *    identifier, so adjacency is the rule.
 * Uploads and questions Odos cannot answer stay single: they never share a card.
 * `canonicalOf` lets the caller supply the key for adapters that do not set one at discovery.
 */
export function proposalUnits(fields: FormField[], canonicalOf: (field: FormField) => string | undefined = f => f.canonical): ProposalUnit[] {
  const units: ProposalUnit[] = [];
  const rows = new Map<string, ProposalUnit>();
  let address: ProposalUnit | null = null;
  for (const field of fields) {
    const groupable = field.type !== 'file' && field.type !== 'manual' && !field.manualOnlyReason;
    if (groupable && field.repeatRowKey) {
      address = null;
      let row = rows.get(field.repeatRowKey);
      if (!row) {
        const section = field.repeatSection ? SECTION_TITLES[field.repeatSection] : 'Entry';
        row = { fields: [], title: field.rowIndex === undefined ? section : `${section} ${field.rowIndex + 1}` };
        rows.set(field.repeatRowKey, row);
        units.push(row);
      }
      row.fields.push(field);
    } else if (groupable && !field.repeatSection && ADDRESS_LINES.has(canonicalOf(field) ?? '')) {
      if (!address) units.push(address = { fields: [], title: 'Address' });
      address.fields.push(field);
    } else {
      address = null;
      units.push({ fields: [field] });
    }
  }
  for (const unit of units) if (unit.fields.length === 1) delete unit.title;
  return units;
}
