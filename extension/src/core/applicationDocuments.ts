import type { Application, DocumentRole, Profile, ResumeMetadata } from './models';
import type { FormField } from '../content/adapters/types';

export function documentRoleLabel(role: DocumentRole): string {
  return { resume: 'Résumé', cover_letter: 'Cover letter', other: 'Supporting document' }[role];
}

/** Prefer the visible question over generic or misleading input identifiers. */
export function roleForUpload(field: Pick<FormField, 'label' | 'name' | 'id'>): DocumentRole {
  function identify(text: string): DocumentRole | undefined {
    const label = text.replace(/([a-z])([A-Z])/g, '$1 $2').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]+/g, ' ');
    const resume = /\b(?:resume|cv|curriculum vitae)\b/.test(label);
    const letter = /\b(?:cover ?letter|letter of (?:interest|application|motivation))\b/.test(label);
    if (resume && letter || /\b(?:transcript|certificate|recommendation|reference|portfolio|sample|license|passport|additional documents?)\b/.test(label)) return 'other';
    if (letter) return 'cover_letter';
    if (resume) return 'resume';
  }
  return identify(field.label) ?? identify(field.name + ' ' + field.id) ?? 'other';
}

export function documentForRole(profile: Pick<Profile, 'resumes'>, selections: Application['documentSelections'], role: DocumentRole): ResumeMetadata | undefined {
  const eligible = profile.resumes.filter(doc => (doc.role ?? 'resume') === role);
  if (selections && Object.prototype.hasOwnProperty.call(selections, role)) return eligible.find(doc => doc.id === selections[role]);
  return role === 'resume' ? eligible.find(doc => doc.isDefault) ?? eligible[0] : undefined;
}
