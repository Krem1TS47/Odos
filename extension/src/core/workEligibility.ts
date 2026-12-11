import type { WorkAuthorization } from './models/profile';

const aliases: Record<string, string> = {
  'united states of america': 'US', usa: 'US', us: 'US', uk: 'GB', 'great britain': 'GB'
};
const countryNames = new Map<string, string>();
let countryPattern: RegExp;

function normalize(text: string): string {
  return text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/\bu\.s(?:\.a)?\.?(?=\W|$)/g, 'us').replace(/\bu\.k\.?(?=\W|$)/g, 'uk').replace(/[^a-z0-9]+/g, ' ').trim();
}

function countries(): Map<string, string> {
  if (!countryNames.size) {
    const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
    for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      const name = names.of(code);
      if (name) countryNames.set(normalize(name), code);
    }
    Object.entries(aliases).forEach(([name, code]) => countryNames.set(name, code));
    // Match the longest name at a position: “South Sudan” is one jurisdiction.
    countryPattern = new RegExp('\\b(?:' + [...countryNames.keys()].sort((a, b) => b.length - a.length).join('|') + ')\\b', 'g');
  }
  return countryNames;
}

function countryCode(country: string | undefined): string | undefined {
  if (!country) return undefined;
  const name = normalize(country);
  return countries().get(name) ?? (/^[a-z]{2}$/.test(name) ? name.toUpperCase() : undefined);
}

function namedCountries(question: string): Set<string> {
  const names = countries();
  const ids = new Set<string>();
  for (const match of normalize(question).matchAll(countryPattern)) {
    if (match[0] === 'us' && !/\bU\.?S\b/.test(question) && !/\b(?:in|within|the)\s+u\.?s\b/i.test(question)) continue;
    ids.add(names.get(match[0])!);
  }
  return ids;
}

/** The country a job location names as a complete component: "Toronto, Canada", "Remote - US". */
export function locationCountry(location: string | undefined): string | undefined {
  const found = new Set<string>();
  for (const part of (location || '').split(/[,;|/()]| - /)) {
    const component = normalize(part);
    const code = component !== 'georgia' && countries().get(component);
    if (code) found.add(code);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

export { countryCode };

export function eligibilityKind(question: string): 'work_authorization' | 'requires_sponsorship' | undefined {
  if (/sponsor(?:ship)?|require (?:a |an )?(?:visa|work permit)/i.test(question)) return 'requires_sponsorship';
  if (/authori[sz](?:ed|ation).*work|work authori[sz]ation|(?:eligible|eligibility|permitted|right) to work/i.test(question)) return 'work_authorization';
  return undefined;
}

export function immigrationQuestion(question: string): boolean {
  return /\b(?:citizen(?:s|ship)?|nationality|permanent residen(?:t|ce|cy)|immigration|visas?|work permits?|export control)\b/i.test(question);
}

/** A saved answer may cross wording variations; it may never cross a named jurisdiction or a materially different legal condition. */
export function compatibleEligibilityPattern(question: string, pattern: string, applicationOnly = false): boolean {
  // A reusable “Yes” to “Can you work here?” has no recorded country. An answer
  // approved for this specific application still has the question's original context.
  if (eligibilityKind(question) === 'work_authorization' && !applicationOnly && namedCountries(pattern).size === 0) return false;
  if (normalize(question) === normalize(pattern)) return true;
  if (eligibilityKind(pattern) !== eligibilityKind(question) || qualified(question) || qualified(pattern)) return false;
  const first = namedCountries(question);
  const second = namedCountries(pattern);
  return first.size === second.size && [...first].every(code => second.has(code));
}

function qualified(question: string): boolean {
  return /\b(without|not|never|unable|ineligible|denied|refused|revoked|expired|overtime|weekends?|shifts?|nights?|previously|unrestricted|permanent(?:ly)?|citizen(?:ship)?|resident|restrictions?|explain|describe|details|what|where|who|why|how|which|list|provide)\b|authori[sz].*sponsor|sponsor.*authori[sz]|(?:and|or) (?:able|willing|available|relocation)/i.test(question);
}

export function workEligibilityValue(
  field: 'work_authorization' | 'requires_sponsorship',
  auth: WorkAuthorization,
  question: string,
  jobCountry?: string
): string | null {
  if (qualified(question) || (question && eligibilityKind(question) !== field)) return null;
  const named = namedCountries(question);
  if (named.size > 1) return null;
  if (field === 'requires_sponsorship') {
    // A general preference cannot answer a visa-policy question for a specific country.
    if (named.size || auth.requiresSponsorship == null) return null;
    return auth.requiresSponsorship ? 'Yes' : 'No';
  }
  // ATS job locations can be city/state pairs. “San Francisco, CA” cannot establish Canada.
  const qualifier = question.match(/\b(?:work|employment) (?:in|within|throughout)\s+(.+)/i)?.[1];
  if (!named.size && qualifier && !/^(?:(?:this|the) country|the (?:job |role |position )?location)\b/i.test(qualifier)) return null;
  // Location strings often contain cities, states and regions with country names
  // (“Mexico City”, “Atlanta, Georgia”). A complete location component is needed.
  const locationCountries = new Set<string>();
  for (const part of (jobCountry || '').split(/[,;|/]/)) {
    const component = normalize(part);
    if (component === 'georgia') continue;
    const code = countries().get(component);
    if (code) locationCountries.add(code);
  }
  const target = [...named][0] ?? (locationCountries.size === 1 ? [...locationCountries][0] : undefined);
  if (!target || !auth.authorizedCountries.some(c => countryCode(c) === target)) return null;
  return 'Yes';
}
