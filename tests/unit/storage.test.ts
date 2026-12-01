import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Dexie from 'dexie';
import { OdosDatabase } from '../../extension/src/core/storage/db';
import { StorageRepository } from '../../extension/src/core/storage/repository';
import { DEFAULT_PROFILE } from '../../extension/src/core/models';
import { SUBMISSION_RETENTION_MS, SUBMISSION_REVISION_KEY } from '../../extension/src/core/submissionRetention';

describe('StorageRepository (IndexedDB via Dexie)', () => {
  let db: OdosDatabase;
  let repo: StorageRepository;

  beforeEach(async () => {
    db = new OdosDatabase(`TestDB_${Math.random()}`);
    repo = new StorageRepository(db);
  });
  afterEach(() => { vi.useRealTimers(); });

  it('saves and retrieves profile', async () => {
    const initial = await repo.getProfile();
    expect(initial.contact.fullName).toBe('');

    const updated = {
      ...DEFAULT_PROFILE,
      contact: {
        ...DEFAULT_PROFILE.contact,
        fullName: 'Benjamin Ching',
        firstName: 'Benjamin',
        lastName: 'Ching',
        email: 'ben@example.com'
      }
    };

    await repo.saveProfile(updated);
    const retrieved = await repo.getProfile();
    expect(retrieved.contact.fullName).toBe('Benjamin Ching');
    expect(retrieved.contact.email).toBe('ben@example.com');
  });

  it('stores and retrieves resume binary blobs with metadata', async () => {
    const resumeBlob = new Blob(['sample pdf content'], { type: 'application/pdf' });
    const resumeId = await repo.saveResume(resumeBlob, {
      label: 'Main Resume',
      fileName: 'resume.pdf'
    });

    expect(resumeId).toBeDefined();

    const profile = await repo.getProfile();
    expect(profile.resumes.length).toBe(1);
    expect(profile.resumes[0].isDefault).toBe(true);

    const blobRecord = await repo.getResumeBlob(resumeId);
    expect(blobRecord).toBeDefined();
    expect(blobRecord?.fileName).toBe('resume.pdf');
    expect(blobRecord?.blob.size).toBe(resumeBlob.size);
  });

  it('performs CRUD and pattern lookup on stored answers', async () => {
    await repo.upsertAnswer({
      id: 'ans-1',
      questionPatterns: ['how did you hear about us', 'referral source'],
      category: 'logistics',
      answer: 'LinkedIn Jobs',
      autoFill: true
    });

    const all = await repo.listAnswers();
    expect(all.length).toBe(1);

    const match = await repo.findMatchingAnswer('How did you hear about us?');
    expect(match).not.toBeNull();
    expect(match?.answer).toBe('LinkedIn Jobs');

    const noMatch = await repo.findMatchingAnswer('What are your salary expectations?');
    expect(noMatch).toBeNull();
  });

  it('manages jobs and prefilled applications', async () => {
    const jobId = await repo.upsertJob({
      id: 'job-1',
      company: 'Acme Labs',
      title: 'Full Stack Engineer',
      url: 'https://boards.greenhouse.io/acmelabs/jobs/123',
      firstSeenAt: new Date().toISOString(),
      dedupeKey: 'acmelabs::fullstackengineer::https://boards.greenhouse.io/acmelabs/jobs/123'
    });

    const existing = await repo.findJobByDedupeKey('acmelabs::fullstackengineer::https://boards.greenhouse.io/acmelabs/jobs/123');
    expect(existing).toBeDefined();
    expect(existing?.id).toBe(jobId);

    const app = await repo.createPrefilledApplication(jobId);
    expect(app.status).toBe('prefilled');
    expect(app.events.length).toBe(1);

    const submitted = await repo.markApplicationSubmitted(app.id, {
      first_name: 'Benjamin',
      email: 'ben@example.com'
    });

    expect(submitted.status).toBe('submitted');
    expect(submitted.submittedAnswers?.first_name).toBe('Benjamin');
    expect(submitted.submittedAt).toBeDefined();
  });

  it('clears all data on wipeAllData', async () => {
    await repo.upsertJob({
      id: 'job-wipe',
      company: 'Wipe Co',
      title: 'Engineer',
      url: 'https://wipe.example.com',
      firstSeenAt: new Date().toISOString(),
      dedupeKey: 'wipe::engineer::url'
    });

    await repo.wipeAllData();
    const jobs = await repo.listJobs();
    expect(jobs.length).toBe(0);
  });

  it('starts the clock at submission, expires on day 90, then preserves history and opens one fresh attempt', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2025-02-02T12:00:00Z'));
    const job = { company: 'Example', title: 'Engineer', url: 'https://jobs.lever.co/example/123' };
    const first = await repo.prepareApplication(job);
    if (first.alreadyApplied) throw new Error('Expected a fresh attempt');
    expect((await repo.checkDuplicateApplication(job)).isDuplicate).toBe(false);
    const submitted = Date.parse('2025-05-12T12:00:00Z');
    vi.setSystemTime(submitted);
    await repo.markApplicationSubmitted(first.application.id, { school: 'Example U' });
    vi.setSystemTime(submitted + SUBMISSION_RETENTION_MS - 1);
    await repo.markApplicationSubmitted(first.application.id, {});
    expect((await repo.checkDuplicateApplication({ url: job.url + '/apply' })).isDuplicate).toBe(true);
    expect((await repo.prepareApplication(job)).application?.id).toBe(first.application.id);
    vi.setSystemTime(submitted + SUBMISSION_RETENTION_MS);
    const archiveDate = new Date().toISOString();
    expect((await repo.checkDuplicateApplication(job)).isDuplicate).toBe(false);
    expect((await repo.listApplications())[0]).toMatchObject({
      id: first.application.id, archivedAt: archiveDate, status: 'submitted', submittedAnswers: { school: 'Example U' }
    });
    expect((await repo.listApplicationAudits())[0].archivedAt).toBe(archiveDate);
    const [second, concurrent] = await Promise.all([repo.prepareApplication(job), repo.prepareApplication(job)]);
    if (second.alreadyApplied || concurrent.alreadyApplied) throw new Error('Expected an editable new attempt');
    expect(second.application.id).not.toBe(first.application.id);
    expect(concurrent.application.id).toBe(second.application.id);
    await repo.updateApplicationStatus(second.application.id, 'submitted');
    expect((await repo.checkDuplicateApplication(job)).application?.id).toBe(second.application.id);
    expect((await repo.listApplicationAudits()).map(log => log.archivedAt)).toEqual([undefined, archiveDate]);
  });

  it('uses current tracker status for linked audits and expires manual applied links', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-14T13:00:00Z'));
    const job = { company: 'Example', title: 'Same title', url: 'https://jobs.lever.co/example/first' };
    const result = await repo.prepareApplication(job);
    if (result.alreadyApplied) throw new Error('Expected a fresh attempt');
    const app = result.application;
    await repo.updateApplicationStatus(app.id, 'submitted');
    expect((await repo.checkDuplicateApplication(job)).isDuplicate).toBe(true);
    const submittedAt = new Date().toISOString();
    vi.setSystemTime(Date.now() + 86400000);
    const repeated = await repo.recordApplicationAudit({ ...job, source: 'manual', appliedAt: new Date().toISOString() });
    expect(repeated).toMatchObject({ applicationId: app.id, appliedAt: submittedAt });
    const other = { ...job, url: 'https://jobs.lever.co/example/second' };
    expect((await repo.checkDuplicateApplication(other)).isDuplicate).toBe(false);
    await repo.updateApplicationStatus(app.id, 'prefilled');
    expect((await repo.checkDuplicateApplication(job)).isDuplicate).toBe(false);
    await repo.recordApplicationAudit({ ...other, source: 'manual' });
    expect((await repo.checkDuplicateApplication(other)).audit?.source).toBe('manual');
    const expires = Date.now() + SUBMISSION_RETENTION_MS;
    vi.setSystemTime(expires - 1);
    await repo.recordApplicationAudit({ ...other, source: 'manual', appliedAt: new Date().toISOString() });
    vi.setSystemTime(expires);
    expect((await repo.checkDuplicateApplication(other)).isDuplicate).toBe(false);
    expect(await repo.listApplicationAudits()).toHaveLength(2);
    expect(chrome.storage.local.set).toHaveBeenCalledWith({ [SUBMISSION_REVISION_KEY]: expect.any(String) });
  });

  it('blocks from a manual link without creating tracker rows and unlocks the corrected URL when deleted', async () => {
    const job = { company: 'Example', title: 'Engineer', url: 'https://jobs.lever.co/example/one' };
    const corrected = { ...job, url: job.url.replace('one', 'two') };
    const audit = await repo.recordApplicationAudit({ ...job, source: 'manual' });
    const blocked = await repo.prepareApplication(job);
    expect(blocked).toMatchObject({ alreadyApplied: true, priorAudit: { id: audit.id } });
    expect(await repo.listJobs()).toHaveLength(0);
    expect(await repo.listApplications()).toHaveLength(0);
    await repo.recordApplicationAudit({ ...corrected, id: audit.id, notes: 'Corrected link' });
    expect((await repo.checkDuplicateApplication(job)).isDuplicate).toBe(false);
    expect((await repo.checkDuplicateApplication(corrected)).audit).toMatchObject({ source: 'manual', appliedAt: audit.appliedAt });
    await repo.deleteApplicationAudit(audit.id);
    expect((await repo.prepareApplication(corrected)).alreadyApplied).toBe(false);
  });

  it('uses the latest submission across duplicate tracker rows and keeps its marker when its audit is removed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-01T12:00:00Z'));
    const url = 'https://example.com/job/42';
    for (const id of ['a', 'b']) {
      await repo.upsertJob({ id, company: 'Example', title: id, firstSeenAt: new Date().toISOString(), url, dedupeKey: id });
      const app = await repo.createPrefilledApplication(id);
      await repo.markApplicationSubmitted(app.id, {});
      vi.setSystemTime(Date.now() + 86400000);
    }
    const latest = await repo.checkDuplicateApplication({ url });
    expect(latest.job?.id).toBe('b');
    await repo.deleteApplicationAudit(latest.audit!.id);
    const afterDeletion = await repo.checkDuplicateApplication({ url });
    expect(afterDeletion.application?.id).toBe(latest.application?.id);
    expect(afterDeletion.audit).toBeUndefined();
  });

  it('keeps roles on a shared career form separate and requires a known role for a duplicate', async () => {
    const url = 'https://example.com/careers/apply?utm_source=jobs';
    const one = { url, company: 'Example', title: 'C++ Engineer' };
    const two = { ...one, title: 'C Engineer' };
    const first = await repo.prepareApplication(one);
    if (first.alreadyApplied) throw new Error('Expected a fresh attempt');
    await repo.markApplicationSubmitted(first.application.id, {});
    expect((await repo.checkDuplicateApplication({ url })).isDuplicate).toBe(false);
    expect((await repo.checkDuplicateApplication({ ...one, title: ' C++  ENGINEER ' })).isDuplicate).toBe(true);
    const fresh = await repo.prepareApplication(two);
    if (fresh.alreadyApplied) throw new Error('Expected the second role to be available');
    expect(fresh.job.id).not.toBe(first.job.id);
    expect(fresh.application.id).not.toBe(first.application.id);
    const audits = await Promise.all([one, two].map(role => repo.recordApplicationAudit({ ...role, source: 'manual' })));
    expect(audits[0].id).not.toBe(audits[1].id);
    expect((await repo.prepareApplication(two)).alreadyApplied).toBe(true);
    expect((await repo.checkDuplicateApplication({ ...two, company: 'Other' })).isDuplicate).toBe(false);
  });

  it.each(['/', '/jobs', '/careers', '/apply', '/jobs?location=Denver'])(
    'leaves the shared %s URL available without a posting identifier', async path => {
      const role = { url: 'https://example.com' + path, company: 'Example', title: 'Engineer' };
      await repo.recordApplicationAudit({ ...role, source: 'manual' });
      expect((await repo.checkDuplicateApplication({ url: role.url })).isDuplicate).toBe(false);
      const specific = { ...role, url: 'https://example.com/jobs?jobId=R100' };
      await repo.recordApplicationAudit({ ...specific, source: 'manual' });
      expect((await repo.checkDuplicateApplication({ url: specific.url })).isDuplicate).toBe(true);
    }
  );

  it('upgrades historical links using raw URLs and recovers missing submission times', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-15T00:00:00Z'));
    const name = 'LegacySubmission_' + crypto.randomUUID();
    const legacy = new Dexie(name);
    legacy.version(2).stores({
      jobs: 'id, dedupeKey, company, title, firstSeenAt',
      applications: 'id, jobId, status, prefilledAt, submittedAt',
      profile: 'key', answers: 'id, category, autoFill, *questionPatterns', resumeBlobs: 'id',
      applicationAudits: 'id, url, canonicalUrl, company, title, appliedAt, applicationId, jobId'
    });
    const url = 'https://example.wd1.myworkdayjobs.com/Careers/job/Denver/Engineer_R123/apply';
    const initial = '2024-01-01T00:00:00.000Z';
    await legacy.table('jobs').put({ id: 'j', url, company: 'Example', title: 'Engineer', firstSeenAt: initial, dedupeKey: 'old' });
    await legacy.table('applications').put({ id: 'a', jobId: 'j', status: 'submitted', prefilledAt: initial, events: [] });
    await legacy.table('applicationAudits').put({ id: 'au', jobId: 'j', applicationId: 'a', canonicalUrl: 'outdated', url, appliedAt: new Date().toISOString() });
    legacy.close();
    const current = new StorageRepository(new OdosDatabase(name));
    const result = await current.checkDuplicateApplication({ url });
    expect(result.application?.submittedAt).toBe(new Date().toISOString());
    expect(result.audit?.id).toBe('au');
    expect((await current.prepareApplication({ url, company: 'Example', title: 'Engineer' })).application?.id).toBe('a');
  });
});
