import type { AnswerScope, StoredAnswer } from './models/answers';

export interface AnswerContext {
  employer?: string;
  applicationId?: string;
  /** Explicit country of employment, never the applicant's address. */
  jobCountry?: string;
}

export type AnswerScopeKind = 'personal' | AnswerScope['kind'];

export function scopeForKind(kind: AnswerScopeKind, context: AnswerContext): AnswerScope | undefined {
  if (kind === 'employer' && context.employer?.trim() && !/^unknown( company)?$/i.test(context.employer.trim())) {
    return { kind, key: context.employer.trim().toLowerCase() };
  }
  if (kind !== 'personal' && context.applicationId) return { kind: 'application', key: context.applicationId };
  return undefined;
}

/** Learning on a job page is local unless the question clearly identifies a personal fact. */
export function scopeForQuestion(question: string, context: AnswerContext): AnswerScope | undefined {
  if (/\b(employer|company|organization|organisation|relatives?|relat(?:ed|ionship)|previously (?:worked|employed)|worked (?:here|for)|employed (?:here|by))\b/i.test(question)) {
    return scopeForKind('employer', context);
  }
  if (/^(?:(?:what (?:is|are)|please (?:enter|provide)) your )?(?:(?:legal |first |middle |last |full |preferred )?name|e-?mail(?: address)?|phone(?: number)?|street address|postal code|pronouns|linkedin(?: url)?|github(?: url)?)[?*.:\s]*$/i.test(question.trim())) {
    return undefined;
  }
  return scopeForKind('application', context);
}

export function sameAnswerScope(a?: AnswerScope, b?: AnswerScope): boolean {
  if (a?.kind === 'employer' && b?.kind === 'employer') return a.key.trim().toLowerCase() === b.key.trim().toLowerCase();
  return a?.kind === b?.kind && a?.key === b?.key;
}

/** Narrower overrides win ties when a correction coexists with a reusable answer. */
export function answersForContext(answers: StoredAnswer[], context: AnswerContext = {}): StoredAnswer[] {
  const application = scopeForKind('application', context);
  const employer = scopeForKind('employer', context);
  return [
    ...answers.filter(a => a.scope?.kind === 'application' && sameAnswerScope(a.scope, application)),
    ...answers.filter(a => a.scope?.kind === 'employer' && sameAnswerScope(a.scope, employer)),
    ...answers.filter(a => !a.scope)
  ];
}
