import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  parseProfileYaml,
  parseAnswersYaml,
  parseFullYamlConfig,
  exportProfileToYaml,
  exportAnswersToYaml
} from '../../extension/src/core/config';
import { OdosDatabase } from '../../extension/src/core/storage/db';
import { StorageRepository } from '../../extension/src/core/storage/repository';

describe('Repo YAML Configuration (config/profile.yaml & config/answers.yaml)', () => {
  const profileYamlPath = path.resolve(__dirname, '../../config/profile.yaml');
  const answersYamlPath = path.resolve(__dirname, '../../config/answers.yaml');

  it('builds the same complete profile and answers as the dashboard import', () => {
    const seed = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../extension/src/core/config/bundledConfig.json'), 'utf8'));
    const config = parseFullYamlConfig(fs.readFileSync(profileYamlPath, 'utf8'), fs.readFileSync(answersYamlPath, 'utf8'));
    expect(config.warnings).toEqual([]);
    expect(seed.profile).toEqual(config.profile);
    expect(seed.answers).toEqual(config.answers);
  });

  it('parses config/profile.yaml accurately', () => {
    const rawYaml = fs.readFileSync(profileYamlPath, 'utf-8');
    const { profile, defaultResumePath } = parseProfileYaml(rawYaml);

    expect(profile.contact.firstName).toBe('Benjamin');
    expect(profile.contact.lastName).toBe('Ching');
    expect(profile.contact.fullName).toBe('Benjamin Ching');
    expect(profile.contact.email).toBe('benbenching@gmail.com');
    expect(profile.contact.phone).toBe('+14088299844');
    expect(profile.contact.location).toBe('San Jose, California, United States');

    expect(profile.workAuthorization.authorizedCountries).toContain('United States');
    expect(profile.workAuthorization.authorizedCountries).toContain('Canada');
    expect(profile.workAuthorization.requiresSponsorship).toBe(false);

    expect(profile.education.length).toBeGreaterThan(0);
    expect(profile.education[0].school).toBe('University of British Columbia');
    expect(profile.education[0].degree).toBe('Bachelor of Science');

    expect(profile.experience.length).toBeGreaterThan(0);
    expect(profile.experience[0].company).toBe('Samsung');

    expect(profile.skills).toContain('TypeScript');
    expect(profile.skills).toContain('React');

    expect(defaultResumePath).toBe('resumes/Benjamin_Ching_Resume.pdf');
  });

  it('parses config/answers.yaml accurately with categories and autofill flags', () => {
    const rawYaml = fs.readFileSync(answersYamlPath, 'utf-8');
    const answers = parseAnswersYaml(rawYaml);

    expect(answers.length).toBeGreaterThanOrEqual(6);

    const hearJob = answers.find((a) => a.category === 'logistics');
    expect(hearJob).toBeDefined();
    expect(hearJob?.answer).toBe('Company website');
    expect(hearJob?.autoFill).toBe(true);

    const eligibility = answers.filter((a) => a.category === 'eligibility');
    expect(eligibility.length).toBeGreaterThanOrEqual(2);
    expect(eligibility.every((a) => a.autoFill === false)).toBe(true);

    const demographics = answers.filter((a) => a.category === 'demographic');
    expect(demographics.length).toBeGreaterThanOrEqual(3);

    const relocate = answers.find((a) => a.questionPatterns.some((p) => p.toLowerCase().includes('relocate')));
    expect(relocate).toBeDefined();
    expect(relocate?.answer).toBe('Yes');
    expect(relocate?.autoFill).toBe(true);

    const internship = answers.find((a) => a.questionPatterns.some((p) => p.toLowerCase().includes('12-week') || p.toLowerCase().includes('12 week')));
    expect(internship).toBeDefined();
    expect(internship?.answer).toBe('Yes');
    expect(internship?.autoFill).toBe(true);

    const hourlyRate = answers.find((a) => a.questionPatterns.some((p) => p.toLowerCase().includes('hourly rate')));
    expect(hourlyRate).toBeDefined();
    expect(hourlyRate?.answer).toBe('Open to discussion / Negotiable');
    expect(hourlyRate?.autoFill).toBe(true);

    const clearance = answers.find((a) => a.questionPatterns.some((p) => p.toLowerCase().includes('clearance')));
    expect(clearance).toBeDefined();
    expect(clearance?.answer).toBe('No');
    expect(clearance?.category).toBe('eligibility');
    expect(clearance?.autoFill).toBe(false);
  });

  it('roundtrips profile and answers between YAML and objects', () => {
    const rawProfile = fs.readFileSync(profileYamlPath, 'utf-8');
    const { profile } = parseProfileYaml(rawProfile);

    const exportedProfileYaml = exportProfileToYaml(profile, 'resumes/Benjamin_Ching_Resume.pdf');
    const reimportedProfile = parseProfileYaml(exportedProfileYaml);

    expect(reimportedProfile.profile.contact.fullName).toBe(profile.contact.fullName);
    expect(reimportedProfile.profile.contact.email).toBe(profile.contact.email);
    expect(reimportedProfile.profile.education[0].school).toBe(profile.education[0].school);

    const rawAnswers = fs.readFileSync(answersYamlPath, 'utf-8');
    const answers = parseAnswersYaml(rawAnswers);

    const exportedAnswersYaml = exportAnswersToYaml(answers);
    const reimportedAnswers = parseAnswersYaml(exportedAnswersYaml);

    expect(reimportedAnswers.length).toBe(answers.length);
    expect(reimportedAnswers[0].answer).toBe(answers[0].answer);
  });

  it('syncs YAML configuration into StorageRepository and Dexie IndexedDB', async () => {
    const db = new OdosDatabase(`TestSyncDB_${Math.random()}`);
    const repo = new StorageRepository(db);

    const rawProfile = fs.readFileSync(profileYamlPath, 'utf-8');
    const rawAnswers = fs.readFileSync(answersYamlPath, 'utf-8');
    const fullConfig = parseFullYamlConfig(rawProfile, rawAnswers);

    const base64Resume = btoa('%PDF-1.4 mock resume content');

    const result = await repo.syncFromYamlConfig({
      profile: fullConfig.profile,
      answers: fullConfig.answers,
      defaultResume: {
        fileName: 'Benjamin_Ching_Resume.pdf',
        fileType: 'application/pdf',
        dataBase64: base64Resume
      }
    }, true);

    expect(result.updated).toBe(true);
    expect(result.answersCount).toBeGreaterThan(0);
    expect(result.hasResume).toBe(true);

    const storedProfile = await repo.getProfile();
    expect(storedProfile.contact.fullName).toBe('Benjamin Ching');
    expect(storedProfile.resumes.length).toBe(1);
    expect(storedProfile.resumes[0].isDefault).toBe(true);

    const storedAnswers = await repo.listAnswers();
    expect(storedAnswers.length).toBeGreaterThanOrEqual(6);
  });
});

describe('Versioned application data in YAML', () => {
  it('retains every profile field, document role, answer permission and scope', () => {
    const parsed = parseProfileYaml(`
schema_version: 2
contact:
  full_name: A. Example
  first_name: Alex
  last_name: Example
  pronouns: they/them
  twitter: "@example"
  location: Vancouver
  address: { line1: 123 Example St, line2: Unit 2, city: Vancouver, state: BC, postal_code: V6A 1A1, country: Canada }
preferences: { availability: Immediately, years_experience: 4, notice_period: Two weeks, salary_expectation: Negotiable, willing_to_relocate: no, cover_letter_template: My letter }
work_authorization: { authorized_countries: [Canada], requires_sponsorship: null }
experience:
  - { id: current, title: Engineer, company: Example, start_date: '2025-01', is_current: true }
education:
  - { id: degree, school: University, gpa: 0 }
resumes:
  default: resumes/example.pdf
  files:
    - { id: example, role: resume, file_name: example.pdf, file_size: 128, is_default: true, uploaded_at: '2026-01-05' }
    - { id: letter, role: cover_letter, file_name: letter.pdf, file_size: 99, uploaded_at: '2026-01-05' }
`);
    expect(parsed.profile.contact.address.postalCode).toBe('V6A 1A1');
    expect(parsed.profile.workAuthorization.requiresSponsorship).toBeNull();
    expect(parsed.profile.experience[0].isCurrent).toBe(true);
    expect(parsed.profile.education[0].gpa).toBe('0');
    expect(parsed.profile.preferences.willingToRelocate).toBe('no');
    expect(parsed.profile.resumes[1].role).toBe('cover_letter');
    expect(parseProfileYaml(exportProfileToYaml(parsed.profile))).toEqual(parsed);

    const answers = parseAnswersYaml(`answers:
  - { id: custom, category: eligibility, pattern: Can you work here?, answer: false, autofill: 'false', scope: { kind: employer, key: Example } }
  - { id: custom2, pattern: Can you work here?, answer: 0, autofill: true, scope: { kind: application, key: R123 } }`);
    expect(answers[0]).toMatchObject({ id: 'custom', answer: 'false', autoFill: false, scope: { kind: 'employer', key: 'Example' } });
    expect(answers[1].answer).toBe('0');
    expect(parseAnswersYaml(exportAnswersToYaml(answers))).toEqual(answers);
  });

  it('migrates unknown sponsorship and legacy current roles and keeps generated IDs stable across reorders', () => {
    const a = '  - { pattern: Are you available?, answer: Yes }';
    const b = '  - { pattern: Languages?, answer: English }';
    const first = parseAnswersYaml(['answers:', a, b].join('\n'));
    expect(parseAnswersYaml(['answers:', b, a].join('\n'))).toEqual([...first].reverse());
    expect(parseFullYamlConfig(undefined, ['answers:', a, a].join('\n')).warnings).toHaveLength(1);
    expect(parseFullYamlConfig('contact: wrong-type').warnings).toHaveLength(1);
    expect(parseFullYamlConfig(undefined, 'answers: [{pattern: Test?, answer: Yes, scope: { kind: employer }}]').warnings).toHaveLength(1);
    const legacy = parseProfileYaml('personal: { location: {city: NYC, country: US} }\nexperience: [{company: One, current_role: true}]');
    expect(legacy.profile.experience[0].isCurrent).toBe(true);
    expect(legacy.profile.contact.address.city).toBe('NYC');
    expect(legacy.profile.workAuthorization.requiresSponsorship).toBeNull();
  });

  it('updates untouched seeds and preserves edits, deletions and partial profiles', async () => {
    const db = new OdosDatabase('yaml_merge_' + crypto.randomUUID());
    const repo = new StorageRepository(db);
    const seed = parseFullYamlConfig('preferences: { availability: Now }', `answers:
  - { id: a, pattern: First question?, answer: Yes, autofill: true }
  - { id: b, pattern: Second question?, answer: Yes, autofill: true }
  - { id: c, pattern: Third question?, answer: Yes, autofill: true }`);
    await repo.syncFromYamlConfig(seed);
    const local = await repo.getProfile();
    local.preferences.availability = '2027-01';
    await repo.saveProfile(local);
    await repo.upsertAnswer({ ...seed.answers[0], answer: 'Edited', autoFill: false });
    await repo.deleteAnswer('c');
    const update = { ...seed, answers: seed.answers.map(a => ({ ...a, answer: 'Changed upstream' })) };
    await repo.syncFromYamlConfig(update, false, seed);
    expect((await repo.getProfile()).preferences.availability).toBe('2027-01');
    expect(await repo.getAnswer('a')).toMatchObject({ answer: 'Edited', autoFill: false });
    expect(await repo.getAnswer('b')).toMatchObject({ answer: 'Changed upstream' });
    expect(await repo.getAnswer('c')).toBeUndefined();
    await repo.syncFromYamlConfig(update, true);
    expect((await repo.getProfile()).preferences.availability).toBe('Now');
    expect(await repo.getAnswer('c')).toMatchObject({ answer: 'Changed upstream' });
    await db.delete();
  });

  it('imports metadata only for files that are available and keeps local uploads', async () => {
    const db = new OdosDatabase('yaml_docs_' + crypto.randomUUID());
    const repo = new StorageRepository(db);
    const id = await repo.saveResume(new Blob(['data']), { label: 'Local', fileName: 'local.pdf' });
    const profile = await repo.getProfile();
    const doc = { ...profile.resumes[0], role: 'cover_letter' as const, label: 'Updated', isDefault: false };
    const missing = { ...doc, id: 'absent', fileName: 'other.pdf' };
    expect(await repo.importYamlConfig({ ...profile, resumes: [doc, missing] }, [])).toEqual(['other.pdf']);
    expect((await repo.getProfile()).resumes).toEqual([doc]);
    await repo.importYamlConfig({ ...profile, resumes: [] }, []);
    expect((await repo.getProfile()).resumes[0]).toMatchObject({ id, label: 'Updated' });
    expect((await repo.getResumeBlob(id))?.blob.size).toBe(4);
    await db.delete();
  });
});
