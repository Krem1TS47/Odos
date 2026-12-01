import YAML from 'yaml';
import { Profile, ProfileSchema, StoredAnswer, StoredAnswerCategorySchema, StoredAnswerSchema } from '../models';

export interface ParsedYamlConfig {
  profile: Profile;
  answers: StoredAnswer[];
  defaultResumePath?: string;
  warnings: string[];
}

function parseDocument(text: string): Record<string, any> {
  const obj = YAML.parse(text);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('Expected a YAML mapping.');
  }
  return obj;
}

// Both dashboard exports and hand-written, snake_case configuration use the
// versioned model validators below. Normalize keys, not applicant-supplied text.
function camelKeys(record: Record<string, any> = {}): Record<string, any> {
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Expected a mapping of named fields.');
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [
    key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()), value
  ]));
}

function rows(items: unknown, name: string): Record<string, any>[] {
  if (items === undefined) return [];
  if (!Array.isArray(items) || items.some(x => !x || typeof x !== 'object' || Array.isArray(x))) {
    throw new Error(`Expected a list of ${name} records.`);
  }
  return items.map(camelKeys);
}

function booleanValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (/^(true|yes)$/i.test(value.trim())) return true;
  if (/^(false|no)$/i.test(value.trim())) return false;
  return value; // Let schema validation report unrecognized input.
}

function rowId(prefix: string, identity: unknown[]): string {
  // A repeat import or a reordered file should refer to the same record.
  // Explicit IDs (including the shipped legacy IDs) take precedence.
  const key = JSON.stringify(identity).normalize('NFC').toLowerCase();
  let hash = 14695981039346656037n;
  for (const char of key) {
    hash ^= BigInt(char.codePointAt(0)!);
    hash = BigInt.asUintN(64, hash * 1099511628211n);
  }
  return `${prefix}_${hash.toString(16)}`;
}

function uniqueIds<T extends { id: string }>(items: T[], name: string): T[] {
  if (new Set(items.map(x => x.id)).size !== items.length) {
    throw new Error(`Duplicate ${name} identity. Give each record a unique id.`);
  }
  return items;
}

export function parseProfileYaml(text: string): { profile: Profile; defaultResumePath?: string } {
  const raw = camelKeys(parseDocument(text));
  if (!['contact', 'personal', 'workAuthorization', 'preferences', 'education', 'experience', 'skills', 'resumes'].some(key => key in raw)) {
    throw new Error('Expected profile fields such as contact, education, or preferences.');
  }
  const contact = camelKeys(raw.contact ?? raw.personal);
  const location = contact.location;
  if (location && typeof location === 'object') {
    contact.location = [location.city, location.state, location.country].filter(Boolean).join(', ');
    contact.address ??= location;
  }
  if (contact.address) {
    contact.address = camelKeys(contact.address);
    if (contact.address.postalCode != null) contact.address.postalCode = String(contact.address.postalCode);
  }
  contact.fullName ??= [contact.firstName, contact.lastName].filter(Boolean).join(' ');
  if (contact.phone != null) contact.phone = `${contact.area ?? ''}${contact.phone}`.trim();
  contact.website ??= contact.portfolio;

  const auth = camelKeys(raw.workAuthorization);
  const preferences = camelKeys(raw.preferences);
  if (preferences.yearsExperience != null) preferences.yearsExperience = String(preferences.yearsExperience);
  if (preferences.salaryExpectation != null) preferences.salaryExpectation = String(preferences.salaryExpectation);
  if (typeof preferences.willingToRelocate === 'boolean') preferences.willingToRelocate = preferences.willingToRelocate ? 'yes' : 'no';

  const education = rows(raw.education, 'education').map(edu => ({
    ...edu,
    id: edu.id || rowId('edu', [edu.school, edu.degree, edu.field, edu.startDate ?? edu.start]),
    startDate: edu.startDate ?? edu.start,
    endDate: edu.endDate ?? edu.end,
    gpa: edu.gpa == null ? undefined : String(edu.gpa)
  }));
  const experience = rows(raw.experience, 'experience').map(exp => ({
    ...exp,
    id: exp.id || rowId('exp', [exp.company, exp.title, exp.startDate ?? exp.start]),
    startDate: exp.startDate ?? exp.start,
    endDate: exp.endDate ?? exp.end,
    isCurrent: booleanValue(exp.isCurrent ?? exp.currentRole)
  }));

  if (raw.resumes != null && typeof raw.resumes !== 'object') throw new Error('Expected a resumes mapping or list.');
  const resumes = rows(Array.isArray(raw.resumes) ? raw.resumes : raw.resumes?.files, 'document').map(doc => ({
    ...doc, id: doc.id || rowId('doc', [doc.fileName, doc.role ?? 'resume', doc.label])
  }));
  const profile = ProfileSchema.parse({
    schemaVersion: raw.schemaVersion,
    contact,
    preferences,
    workAuthorization: {
      authorizedCountries: auth.authorizedCountries ?? auth.authorizedToWorkIn,
      requiresSponsorship: booleanValue(auth.requiresSponsorship)
    },
    education: uniqueIds(education, 'education'),
    experience: uniqueIds(experience, 'experience'),
    skills: raw.skills,
    resumes: uniqueIds(resumes, 'document')
  });
  const defaultResumePath = raw.resumes?.default;
  if (defaultResumePath !== undefined && typeof defaultResumePath !== 'string') {
    throw new Error('Expected resumes.default to be a file path.');
  }
  return { profile, defaultResumePath };
}

export function parseAnswersYaml(text: string): StoredAnswer[] {
  const raw = parseDocument(text);
  const legacy = [
    ['how_did_you_hear', ['How did you hear about this role?', 'How did you hear about us?'], 'logistics', true],
    ['why_interested_template', ['Why are you interested in this position?'], 'motivation', false],
    ['strengths', ['What are your greatest strengths?'], 'motivation', false],
    ['biggest_achievement', ['What is your greatest accomplishment?'], 'motivation', false]
  ] as const;
  if (!('answers' in raw) && !legacy.some(([key]) => key in raw)) throw new Error('Expected a list named answers.');
  const items = 'answers' in raw ? rows(raw.answers, 'answer') : legacy.flatMap(([key, patterns, category, autofill]) =>
    typeof raw[key] === 'string' && raw[key].trim() ? [{ patterns, category, answer: raw[key].trim(), autofill }] : []
  );
  const answers = items.map((item: Record<string, any>) => {
    const patterns = item.patterns ?? item.questionPatterns ?? (item.pattern ? [item.pattern] : []);
    const category = StoredAnswerCategorySchema.safeParse(item.category);
    if (!Array.isArray(patterns) || !patterns.length || patterns.some(p => typeof p !== 'string' || !p.trim())) {
      throw new Error('Each answer needs at least one nonempty question pattern.');
    }
    return StoredAnswerSchema.parse({
      id: item.id || rowId('ans', [[...patterns].map(p => p.trim().toLowerCase()).sort(), item.scope?.kind, item.scope?.key]),
      questionPatterns: patterns,
      category: category.success ? category.data : 'other',
      answer: String(item.answer ?? ''),
      autoFill: booleanValue(item.autofill ?? item.autoFill),
      scope: item.scope
    });
  });
  return uniqueIds(answers, 'answer');
}

export function parseFullYamlConfig(profileText?: string, answersText?: string): ParsedYamlConfig {
  const result: ParsedYamlConfig = { profile: ProfileSchema.parse({}), answers: [], warnings: [] };
  if (profileText !== undefined) {
    try {
      Object.assign(result, parseProfileYaml(profileText));
    } catch (error) {
      result.warnings.push(`Profile YAML error: ${error instanceof Error ? error.message : error}`);
    }
  }
  if (answersText !== undefined) {
    try {
      result.answers = parseAnswersYaml(answersText);
    } catch (error) {
      result.warnings.push(`Answers YAML error: ${error instanceof Error ? error.message : error}`);
    }
  }
  return result;
}
