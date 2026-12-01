import type { FormField } from '../content/adapters/types';
import type { CanonicalField } from './fieldSchema';

/**
 * Inside a repeatable education/experience/website row, generic labels ("Start date",
 * "Company") map to the row's canonical fields rather than the global ones.
 */
export function sectionCanonical(field: FormField): CanonicalField | undefined {
  if (!field.repeatSection) return undefined;
  const l = field.label.toLowerCase();
  if (field.repeatSection === 'education') {
    if (/school|university|college|institution/.test(l)) return 'education_school';
    if (/degree|qualification/.test(l)) return 'education_degree';
    if (/field of study|major|discipline|area of study|concentration/.test(l)) return 'education_field';
    if (/gpa|grade/.test(l)) return 'education_gpa';
    if (/start|from|begin/.test(l)) return 'education_start_date';
    if (/end|to\b|graduat|completion|complete/.test(l)) return 'education_end_date';
  }
  if (field.repeatSection === 'experience') {
    if (/company|employer|organization|organisation/.test(l)) return 'experience_company';
    if (/description|responsibilit|summary|duties|accomplish/.test(l)) return 'experience_summary';
    if (/currently work|current (job|position)/.test(l) && field.type === 'checkbox') return 'experience_current';
    if (/title|role|position/.test(l)) return 'experience_title';
    if (/start|from|begin/.test(l)) return 'experience_start_date';
    if (/end|to\b|until|through/.test(l)) return 'experience_end_date';
  }
  if (field.repeatSection === 'website') {
    if (/type|kind/.test(l)) return 'website_type';
    if (/url|link|website|address/.test(l)) return 'website';
  }
  return undefined;
}
