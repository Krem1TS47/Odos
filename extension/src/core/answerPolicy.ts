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

/** Facts about the applicant that read the same on every employer's form. An answer to one of
 * these is worth reusing everywhere; everything else stays with the application it was given on. */
const PERSONAL_FACT = /\b(gender|pronouns?|race|ethnicit(?:y|ies)|hispanic|latin[oax]|veteran|military (?:status|service)|disabilit(?:y|ies)|transgender|sexual orientation|lgbtq?|(?:at least|over|under) (?:16|18|21)\b|(?:16|18|21) years|linkedin|github|portfolio|personal website|how did you (?:hear|find|learn)|where did you (?:hear|find|learn))\b/i;
/** Legal questions keep the jurisdiction they were asked in. */
const JURISDICTION = /\b(authori[sz]|sponsor|visa|citizen|eligib|work permit|right to work)/i;

/** Learning on a job page is local unless the question clearly identifies a personal fact. */
export function scopeForQuestion(question: string, context: AnswerContext): AnswerScope | undefined {
  if (/\b(employer|company|organization|organisation|relatives?|relat(?:ed|ionship)|previously (?:worked|employed)|worked (?:here|for)|employed (?:here|by))\b/i.test(question)) {
    return scopeForKind('employer', context);
  }
  if (/^(?:(?:what (?:is|are)|please (?:enter|provide)) your )?(?:(?:legal |first |middle |last |full |preferred )?name|e-?mail(?: address)?|phone(?: number)?|street address|postal code|pronouns|linkedin(?: url)?|github(?: url)?)[?*.:\s]*$/i.test(question.trim())) {
    return undefined;
  }
  if (PERSONAL_FACT.test(question) && !JURISDICTION.test(question)) return undefined;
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
