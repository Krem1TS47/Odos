import Dexie, { type Table } from 'dexie';
import type { Job, Application, Profile, StoredAnswer, ApplicationAudit } from '../models';
import { submissionDate } from '../models/jobs';
import { canonicalizeJobUrl, generateDedupeKey } from '../dedupe';

export interface ResumeBlobRecord {
  id: string; // matches ResumeMetadata.id
  data: ArrayBuffer;
  fileName: string;
  fileType: string;
}

export interface ProfileRecord {
  key: 'current';
  profile: Profile;
  updatedAt: string;
}

export class OdosDatabase extends Dexie {
  jobs!: Table<Job, string>;
  applications!: Table<Application, string>;
  profile!: Table<ProfileRecord, string>;
  answers!: Table<StoredAnswer, string>;
  resumeBlobs!: Table<ResumeBlobRecord, string>;
  applicationAudits!: Table<ApplicationAudit, string>;

  constructor(dbName = 'OdosDB') {
    super(dbName);
    this.version(1).stores({
      jobs: 'id, dedupeKey, company, title, firstSeenAt',
      applications: 'id, jobId, status, prefilledAt, submittedAt',
      profile: 'key',
      answers: 'id, category, autoFill, *questionPatterns',
      resumeBlobs: 'id'
    });
    this.version(2).stores({
      applicationAudits: 'id, url, canonicalUrl, company, title, appliedAt, applicationId, jobId'
    });
    this.version(3).stores({
      jobs: 'id, dedupeKey, canonicalUrl, company, title, firstSeenAt'
    }).upgrade(async tx => {
      await tx.table<Job>('jobs').toCollection().modify(job => {
        job.canonicalUrl = canonicalizeJobUrl(job.url);
        job.dedupeKey = generateDedupeKey(job.company, job.title, job.url);
      });
      await tx.table<ApplicationAudit>('applicationAudits').toCollection().modify(audit => {
        audit.canonicalUrl = canonicalizeJobUrl(audit.url);
      });
      const applications = tx.table<Application>('applications');
      const legacy = await applications.where('status').equals('submitted')
        .filter(app => !Number.isFinite(Date.parse(app.submittedAt || ''))).toArray();
      for (const app of legacy) {
        const audit = await tx.table<ApplicationAudit>('applicationAudits').where('applicationId').equals(app.id).first();
        await applications.update(app.id, { submittedAt: submissionDate(app, audit?.appliedAt) });
      }
    });
    this.version(4).upgrade(async tx => {
      // Previous releases persisted false even when the applicant never selected No.
      // This upgrade only runs against existing databases, before their first read.
      const profiles = tx.table<ProfileRecord, string>('profile');
      const stored = await profiles.get('current');
      if (stored?.profile?.workAuthorization?.requiresSponsorship === false) {
        await profiles.update('current', { 'profile.workAuthorization.requiresSponsorship': null });
      }
    });
  }
}

export const db = new OdosDatabase();
