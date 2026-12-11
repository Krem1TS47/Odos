import Dexie from 'dexie';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { executeAutofill } from '../../extension/src/content/autofillEngine';
import { WorkdayAdapter } from '../../extension/src/content/adapters/workday';
import { AnswerContext, scopeForQuestion } from '../../extension/src/core/answerPolicy';
import { workEligibilityValue } from '../../extension/src/core/workEligibility';
import { ProfileSchema, StoredAnswer } from '../../extension/src/core/models';
import { OdosDatabase } from '../../extension/src/core/storage/db';
import { StorageRepository } from '../../extension/src/core/storage/repository';

function ask(question: string, select = true) {
  const label = document.createElement('label');
  label.textContent = question;
  const input = document.createElement(select ? 'select' : 'input');
  if (input instanceof HTMLSelectElement) {
    input.append(new Option('Select one', ''), new Option('Yes'), new Option('No'));
  }
  label.append(input);
  document.body.replaceChildren(label);
  return new WorkdayAdapter().discoverFields(document)[0];
}

const profile = ProfileSchema.parse({ workAuthorization: { authorizedCountries: ['Canada'] } });
const makeAnswer = (question: string, answer: string, autoFill: boolean): StoredAnswer => ({
  id: 'saved', questionPatterns: [question], answer, autoFill, category: 'other'
});

describe('Permission to write an answer', () => {
  it.each([
    ['Are you legally authorized to work in the United States?', ''],
    ['Are you legally authorized to work in Canada?', 'Yes'],
    ['Are you authorized to work in Canada or France?', ''],
    ['Are you authorized to work in Canada without sponsorship?', ''],
    ['Have you been denied authorization to work in Canada?', ''],
    ['Are you eligible to work weekends in Canada?', ''],
    ['Will you require visa sponsorship?', '']
  ])('checks the actual fact for %s', async (question, expected) => {
    const field = ask(question);
    const semanticMatch = vi.fn(async () => ({ kind: 'option' as const, optionIndex: 0, confidence: 1 }));
    await executeAutofill([field], { profile, answers: [], semanticMatch });
    expect((field.element as HTMLSelectElement).value).toBe(expected);
    expect(semanticMatch).not.toHaveBeenCalled();
  });

  it('uses the job country only for an unqualified question and rejects a different country in the saved bank', async () => {
    const field = ask('Are you authorized to work in this country?');
    await executeAutofill([field], { profile, answers: [], answerContext: { jobCountry: 'Toronto, Ontario, Canada' } });
    expect((field.element as HTMLSelectElement).value).toBe('Yes');
    const next = ask('Are you authorized to work in the US?');
    const answers = [makeAnswer('Are you authorized to work in Canada?', 'Yes', true)];
    await executeAutofill([next], { profile, answers, answerContext: { jobCountry: 'Canada' } });
    expect((next.element as HTMLSelectElement).value).toBe('');
  });

  it.each([
    ['Atlanta, Georgia', 'Georgia', null],
    ['San Francisco, CA', 'Canada', null],
    ['Georgia, US', 'United States', 'Yes'],
    ['Mexico City', 'Mexico', null],
    ['Toronto, Ontario, Canada', 'CA', 'Yes'],
    ['Canada / US', 'Canada', null]
  ])('requires unambiguous country evidence for the job location %s', (location, authorized, expected) => {
    expect(workEligibilityValue('work_authorization', { authorizedCountries: [authorized!], requiresSponsorship: null },
      'Are you authorized to work in this country?', location!)).toBe(expected);
  });

  it('never derives nationality or citizenship from an address, work eligibility or a model guess', async () => {
    const question = 'What is your country of citizenship?';
    const field = ask(question, false);
    const candidate = ProfileSchema.parse({ contact: { address: { country: 'Canada' } } });
    const model = vi.fn(async () => ({ kind: 'answer' as const, answerId: 'saved', confidence: 1 }));
    await executeAutofill([field], { profile: candidate, answers: [makeAnswer('Country', 'Canada', true)], semanticMatch: model });
    expect((field.element as HTMLInputElement).value).toBe('');
    expect(field.suggestion).toBeUndefined();
    expect(model).not.toHaveBeenCalled();
    const next = ask(question, false);
    await executeAutofill([next], { profile: candidate, answers: [makeAnswer(question, 'France', true)] });
    expect((next.element as HTMLInputElement).value).toBe('France');
  });

  it('keeps a reusable authorization answer without a country out of unrelated jobs', async () => {
    const question = 'Are you legally authorized to work here?';
    const global = makeAnswer(question, 'Yes', true);
    const context = { applicationId: 'job', jobCountry: 'United States' };
    const field = ask(question);
    await executeAutofill([field], { profile, answers: [global], answerContext: context });
    expect((field.element as HTMLSelectElement).value).toBe('');
    const reviewed = ask(question);
    await executeAutofill([reviewed], { profile, answers: [{ ...global, scope: { kind: 'application', key: 'job' } }], answerContext: context });
    expect((reviewed.element as HTMLSelectElement).value).toBe('Yes');
  });

  it('distinguishes an overlapping country name from its shorter namesake', () => {
    const ask = (country: string) => workEligibilityValue('work_authorization',
      { authorizedCountries: [country], requiresSponsorship: null }, 'Are you authorized to work in South Sudan?');
    expect(ask('South Sudan')).toBe('Yes');
    expect(ask('Sudan')).toBeNull();
  });

  it('keeps explicit No and Yes distinct from unset sponsorship', async () => {
    for (const required of [null, false, true]) {
      const field = ask('Will you require visa sponsorship?');
      const candidate = ProfileSchema.parse({ workAuthorization: { requiresSponsorship: required } });
      await executeAutofill([field], { profile: candidate, answers: [] });
      expect((field.element as HTMLSelectElement).value).toBe(required === null ? '' : required ? 'Yes' : 'No');
    }
  });

  it('leaves a disabled exact answer and a disabled semantic result available only as suggestions', async () => {
    const answer = makeAnswer('What is your clearance code?', 'sample clearance', false);
    const semanticMatch = vi.fn(async () => ({ kind: 'answer' as const, answerId: answer.id, confidence: 1 }));
    for (const question of [answer.questionPatterns[0], 'Share your access designation']) {
      const field = ask(question, false);
      const result = await executeAutofill([field], { profile, answers: [answer], semanticMatch });
      expect(result.filledFields).toHaveLength(0);
      expect((field.element as HTMLInputElement).value).toBe('');
      expect(field.statusReason).toBe('answer_requires_review');
      expect(field.suggestion?.text).toBe(answer.answer);
    }
    expect(semanticMatch).toHaveBeenCalledTimes(1);
  });

  it('cannot apply a review-only answer through a keyword fallback or an unsupported option prediction', async () => {
    const answer = makeAnswer('race', 'Example', false);
    const field = ask('Which ethnicity applies to you?', false);
    await executeAutofill([field], { profile, answers: [answer] });
    expect((field.element as HTMLInputElement).value).toBe('');
    const other = ask('Do you have a local permit?');
    await executeAutofill([other], { profile, answers: [answer], semanticMatch: async () => ({ kind: 'option', optionIndex: 1, confidence: 1 }) });
    expect((other.element as HTMLSelectElement).value).toBe('');
  });
});

describe('Remembering a correction within its intended scope', () => {
  let repo: StorageRepository;
  beforeEach(() => { repo = new StorageRepository(new OdosDatabase(crypto.randomUUID())); });
  async function nextValue(question: string, context?: AnswerContext) {
    const field = ask(question, false);
    await executeAutofill([field], { profile, answers: await repo.listAnswers(), answerContext: context });
    return (field.element as HTMLInputElement).value;
  }

  it('keeps the edited value, preserving the former answer for its other question', async () => {
    const original = makeAnswer('Are you available weekends?', 'Yes', true);
    await repo.upsertAnswer(original);
    const question = 'Can you work Saturdays?';
    await repo.rememberAnswer({ question, answerId: original.id, answer: 'No' });
    expect(await nextValue(question)).toBe('No');
    expect(await nextValue(original.questionPatterns[0])).toBe('Yes');
    await Promise.all([1, 2].map(() => repo.rememberAnswer({ question, answer: 'No' })));
    expect(await repo.listAnswers()).toHaveLength(2);
  });

  it('isolates identical questions for two employers and two applications, including semantic matching', async () => {
    const q = 'Have you worked for this employer before?';
    const a = { employer: 'Acme', applicationId: 'a' };
    const b = { employer: 'Beta', applicationId: 'b' };
    const acmeAnswer = await repo.rememberAnswer({ question: q, answer: 'Yes', scope: scopeForQuestion(q, a) });
    expect(await nextValue(q, b)).toBe('');
    const probe = ask('Former team membership?', false);
    const model = vi.fn(async () => ({ kind: 'answer' as const, answerId: acmeAnswer.id, confidence: 1 }));
    await executeAutofill([probe], { profile, answers: await repo.listAnswers(), answerContext: b, semanticMatch: model });
    expect(model).not.toHaveBeenCalled();
    await repo.rememberAnswer({ question: q, answer: 'No', answerId: acmeAnswer.id, scope: scopeForQuestion(q, b) });
    expect(await nextValue(q, a)).toBe('Yes');
    expect(await nextValue(q, b)).toBe('No');
    const shift = 'Which shift can you take for this application?';
    await repo.rememberAnswer({ question: shift, answer: 'Morning', scope: scopeForQuestion(shift, a) });
    expect(await nextValue(shift, a)).toBe('Morning');
    expect(await nextValue(shift, { ...a, applicationId: 'different' })).toBe('');
  });
});

describe('Sponsorship in previously installed databases', () => {
  const question = 'Will you require visa sponsorship?';
  const updatedAt = '2025-11-01T12:00:00.000Z';

  async function openLegacy(sponsorship: boolean | undefined, answers: StoredAnswer[] = []) {
    const name = crypto.randomUUID();
    const old = new Dexie(name);
    old.version(3).stores({
      jobs: 'id, dedupeKey, canonicalUrl, company, title, firstSeenAt',
      applications: 'id, jobId, status, prefilledAt, submittedAt',
      profile: 'key', answers: 'id, category, autoFill, *questionPatterns', resumeBlobs: 'id',
      applicationAudits: 'id, url, canonicalUrl, company, title, appliedAt, applicationId, jobId'
    });
    const previous = {
      ...profile, workAuthorization: { authorizedCountries: ['Canada'], ...(sponsorship === undefined ? {} : { requiresSponsorship: sponsorship }) },
      skills: ['Python'], preferences: { ...profile.preferences, availability: 'June' }
    };
    await old.table('profile').put({ key: 'current', profile: previous, updatedAt });
    await old.table('answers').bulkPut(answers);
    old.close();
    const db = new OdosDatabase(name);
    return { db, previous, repo: new StorageRepository(db) };
  }

  async function answerInForm(repo: StorageRepository) {
    const field = ask(question);
    await executeAutofill([field], { profile: await repo.getProfile(), answers: await repo.listAnswers() });
    return (field.element as HTMLSelectElement).value;
  }

  it('clears only the historical default and keeps No after reconfirmation and reopen', async () => {
    const { previous, db, repo } = await openLegacy(false);
    const expected = { ...previous, workAuthorization: { ...previous.workAuthorization, requiresSponsorship: null } };
    expect(await db.profile.get('current')).toEqual({ key: 'current', profile: expected, updatedAt });
    expect(await answerInForm(repo)).toBe('');
    const edited = await repo.getProfile();
    edited.workAuthorization.requiresSponsorship = false;
    await repo.saveProfileDetails(edited);
    db.close();
    const reopened = new OdosDatabase(db.name);
    try { expect(await answerInForm(new StorageRepository(reopened))).toBe('No'); }
    finally { await reopened.delete(); }
  });

  it.each([true, undefined])('preserves an older affirmative or missing setting (%s)', async (value) => {
    const { previous, db, repo } = await openLegacy(value);
    try {
      expect((await db.profile.get('current'))?.profile).toEqual(previous);
      expect(await answerInForm(repo)).toBe(value ? 'Yes' : '');
    } finally { await db.delete(); }
  });

  it('honors an explicitly approved answer in the saved bank and a No saved in the profile', async () => {
    const accepted = makeAnswer(question, 'Yes', true);
    const { db, repo } = await openLegacy(false, [accepted]);
    try {
      expect((await repo.getProfile()).workAuthorization.requiresSponsorship).toBeNull();
      expect(await repo.listAnswers()).toEqual([accepted]);
      expect(await answerInForm(repo)).toBe('Yes');
      await repo.deleteAnswer(accepted.id);
      const edited = await repo.getProfile();
      edited.workAuthorization.requiresSponsorship = false;
      await repo.saveProfileDetails(edited);
      expect(await answerInForm(repo)).toBe('No');
    } finally { await db.delete(); }
  });
});

describe('default scope for a remembered answer', () => {
  const context: AnswerContext = { employer: 'Acme', applicationId: 'app-1' };

  it.each([
    'What is your gender identity?',
    'Are you a protected veteran?',
    'Do you have a disability?',
    'Are you at least 18 years of age?',
    'How did you hear about this job?',
    'LinkedIn Profile'
  ])('reuses a personal fact on every application: %s', (question) => {
    expect(scopeForQuestion(question, context)).toBeUndefined();
  });

  it.each([
    'Are you legally authorized to work in the United States?',
    'Will you require visa sponsorship?',
    'Why do you want to work here?',
    'What are your salary expectations?'
  ])('keeps a situational answer with its application: %s', (question) => {
    expect(scopeForQuestion(question, context)).toEqual({ kind: 'application', key: 'app-1' });
  });
});
