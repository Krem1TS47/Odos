import { OdosDatabase, db as defaultDb } from './db';
import {
  Profile,
  ProfileSchema,
  DEFAULT_PROFILE,
  StoredAnswer,
  StoredAnswerCategory,
  Job,
  JobSchema,
  Application,
  ApplicationSchema,
  ApplicationStatus,
  PreparedApplication,
  submissionDate,
  ApplicationEvent,
  ApplicationAudit,
  ApplicationAuditSchema
} from '../models';
import { canonicalizeJobUrl, generateDedupeKey } from '../dedupe';
import { SUBMISSION_RETENTION_MS, SUBMISSION_REVISION_KEY } from '../submissionRetention';

// The archive is a time-based view of the original records. It also works after
// a long browser shutdown, without depending on a worker or a scheduled write.
function archiveDate(date: string | undefined, now = Date.now()): string | undefined {
  const expires = Date.parse(date || '') + SUBMISSION_RETENTION_MS;
  return expires <= now ? new Date(expires).toISOString() : undefined;
}

function withArchiveDate(app: Application, now = Date.now()): Application {
  if (app.status !== 'submitted') return app;
  const submittedAt = submissionDate(app);
  return { ...app, submittedAt, archivedAt: archiveDate(submittedAt, now) };
}

type PostingRole = { company?: string; title?: string };

// A shared careers or application form can serve many roles at the same address.
// Use a URL alone only when it identifies a particular posting.
function isSharedJobUrl(canonicalUrl: string): boolean {
  try {
    const url = new URL(canonicalUrl);
    const sharedPath = /^(?:\/(?:jobs?|careers?|openings|vacancies|apply|application|app))*\/?$/i.test(url.pathname);
    const board = /^(?:(?:job-)?boards(?:\.eu)?\.greenhouse\.io|jobs\.(?:eu\.)?lever\.co|jobs\.ashbyhq\.com)$/i.test(url.hostname);
    const workday = /\.(?:myworkdayjobs|myworkdaysite)\.com$/i.test(url.hostname);
    if (!sharedPath && !(board && /^\/[^/]+$/.test(url.pathname)) && !(workday && !/\/(?:job|details)\//i.test(url.pathname))) return false;
    const hash = url.hash.slice(1);
    const query = new URLSearchParams(url.search);
    new URLSearchParams(hash.split('?')[1]).forEach((value, key) => query.append(key, value));
    const hasPostingId = [...query].some(([key, value]) => value && /^(?:id|token|gh_jid|(?:job|posting|req(?:uisition)?|vacancy|position)(?:[_-]?(?:id|number|code|no))?)$/i.test(key));
    return !hasPostingId && !/\/(?:jobs?|details|openings|vacancies|positions?)\/[^/?#]+/i.test(hash);
  } catch {
    return true;
  }
}

function samePostingRole(left: PostingRole, right: PostingRole): boolean {
  const normalize = (label?: string) => label?.trim().toLowerCase().replace(/\s+/g, ' ') || '';
  const company = normalize(left.company);
  const title = normalize(left.title);
  return Boolean(company && title && company !== 'unknown company' && title !== 'job application'
    && company === normalize(right.company) && title === normalize(right.title));
}

async function notifySubmissionChange(): Promise<void> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [SUBMISSION_REVISION_KEY]: crypto.randomUUID() });
    }
  } catch (err) {
    console.warn('[Odos] Could not refresh submission markers:', err);
  }
}

async function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

export interface ProfileLoadStatus {
  ok: boolean;
  /** Human-readable reason when the stored profile could not be parsed. */
  issue: string | null;
  /** Schema version found in storage (undefined when nothing stored). */
  storedVersion?: number;
}

export class StorageRepository {
  private db: OdosDatabase;
  private profileLoadStatus: ProfileLoadStatus = { ok: true, issue: null };

  constructor(customDb?: OdosDatabase) {
    this.db = customDb || defaultDb;
  }

  /**
   * Result of the most recent getProfile() parse. A failed parse never overwrites storage;
   * the dashboard shows a banner instead of silently presenting an empty profile.
   */
  getProfileLoadStatus(): ProfileLoadStatus {
    return this.profileLoadStatus;
  }

  // ==========================================
  // PROFILE OPERATIONS
  // ==========================================

  async getProfile(): Promise<Profile> {
    const record = await this.db.profile.get('current');
    if (!record) {
      this.profileLoadStatus = { ok: true, issue: null };
      return DEFAULT_PROFILE;
    }
    const validated = ProfileSchema.safeParse(record.profile);
    const storedVersion = (record.profile as any)?.schemaVersion;
    if (validated.success) {
      this.profileLoadStatus = { ok: true, issue: null, storedVersion };
      return validated.data;
    }
    const firstIssue = validated.error.issues[0];
    this.profileLoadStatus = {
      ok: false,
      storedVersion,
      issue: `Stored profile (schema v${storedVersion ?? '?'}) could not be read: ${firstIssue ? `${firstIssue.path.join('.')} ${firstIssue.message}` : 'invalid shape'}. It was left untouched; saving will overwrite it.`
    };
    console.warn('[Odos] Stored profile failed validation; using defaults without overwriting storage.', validated.error);
    return DEFAULT_PROFILE;
  }

  /** When the stored profile was last written (dashboard save or YAML sync). */
  async getProfileUpdatedAt(): Promise<string | null> {
    const record = await this.db.profile.get('current');
    return record?.updatedAt ?? null;
  }

  async saveProfile(profile: Profile): Promise<void> {
    const validated = ProfileSchema.parse(profile);
    await this.db.profile.put({
      key: 'current',
      profile: validated,
      updatedAt: new Date().toISOString()
    });
  }

  async syncFromYamlConfig(
    config: {
      profile: Profile;
      answers: StoredAnswer[];
      defaultResume?: { fileName: string; fileType: string; dataBase64: string };
    },
    force = false
  ): Promise<{ updated: boolean; answersCount: number; hasResume: boolean }> {
    const current = await this.getProfile();
    const hasData = current.contact.fullName !== '' || current.contact.email !== '';

    if (hasData && !force) {
      return { updated: false, answersCount: 0, hasResume: false };
    }

    // 1. Save Profile (keep resumes already uploaded through the dashboard)
    const keepResumes = current.resumes;
    await this.saveProfile({ ...ProfileSchema.parse(config.profile), resumes: keepResumes });

    // 2. Save Stored Answers
    for (const ans of config.answers) {
      await this.upsertAnswer(ans);
    }

    // 3. Save Resume if provided (skip when a resume with the same file name already exists,
    //    so repeated syncs do not pile up copies)
    let hasResume = false;
    const existingResumes = (await this.getProfile()).resumes;
    if (config.defaultResume && existingResumes.some((r) => r.fileName === config.defaultResume!.fileName)) {
      hasResume = true;
    } else if (config.defaultResume && config.defaultResume.dataBase64) {
      try {
        const binaryStr = atob(config.defaultResume.dataBase64);
        const bytes = new Uint8Array(binaryStr.length);
        for (let i = 0; i < binaryStr.length; i++) {
          bytes[i] = binaryStr.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: config.defaultResume.fileType || 'application/pdf' });
        await this.saveResume(blob, {
          label: config.defaultResume.fileName.replace(/\.[^/.]+$/, ''),
          fileName: config.defaultResume.fileName,
          fileType: config.defaultResume.fileType,
          isDefault: true
        });
        hasResume = true;
      } catch (err) {
        console.warn('[Odos] Could not decode bundled resume binary:', err);
      }
    }

    return { updated: true, answersCount: config.answers.length, hasResume };
  }

  async saveResume(
    blob: Blob,
    metadata: { label: string; fileName: string; fileType?: string; isDefault?: boolean }
  ): Promise<string> {
    const id = crypto.randomUUID();
    const currentProfile = await this.getProfile();

    const resumeMetadata = {
      id,
      label: metadata.label,
      fileName: metadata.fileName,
      fileType: metadata.fileType || blob.type || 'application/pdf',
      fileSize: blob.size,
      isDefault: metadata.isDefault ?? currentProfile.resumes.length === 0,
      uploadedAt: new Date().toISOString()
    };

    if (resumeMetadata.isDefault) {
      currentProfile.resumes.forEach((r) => (r.isDefault = false));
    }

    currentProfile.resumes.push(resumeMetadata);

    const arrayBuffer = await blobToArrayBuffer(blob);

    await this.db.transaction('rw', [this.db.profile, this.db.resumeBlobs], async () => {
      await this.saveProfile(currentProfile);
      await this.db.resumeBlobs.put({
        id,
        data: arrayBuffer,
        fileName: resumeMetadata.fileName,
        fileType: resumeMetadata.fileType
      });
    });

    return id;
  }

  async getResumeBlob(id: string): Promise<{ id: string; blob: Blob; fileName: string; fileType: string } | undefined> {
    const record = await this.db.resumeBlobs.get(id);
    if (!record) return undefined;
    const blob = new Blob([record.data], { type: record.fileType });
    return {
      id: record.id,
      blob,
      fileName: record.fileName,
      fileType: record.fileType
    };
  }

  async getResumeBuffer(id: string): Promise<{ id: string; data: ArrayBuffer; fileName: string; fileType: string } | undefined> {
    const record = await this.db.resumeBlobs.get(id);
    if (!record) return undefined;
    return {
      id: record.id,
      data: record.data,
      fileName: record.fileName,
      fileType: record.fileType
    };
  }

  async deleteResume(id: string): Promise<void> {
    const profile = await this.getProfile();
    profile.resumes = profile.resumes.filter((r) => r.id !== id);

    if (profile.resumes.length > 0 && !profile.resumes.some((r) => r.isDefault)) {
      profile.resumes[0].isDefault = true;
    }

    await this.db.transaction('rw', [this.db.profile, this.db.resumeBlobs], async () => {
      await this.saveProfile(profile);
      await this.db.resumeBlobs.delete(id);
    });
  }

  async setDefaultResume(id: string): Promise<void> {
    const profile = await this.getProfile();
    profile.resumes.forEach((r) => {
      r.isDefault = r.id === id;
    });
    await this.saveProfile(profile);
  }

  // ==========================================
  // STORED ANSWERS OPERATIONS
  // ==========================================

  async listAnswers(category?: StoredAnswerCategory): Promise<StoredAnswer[]> {
    if (category) {
      return this.db.answers.where('category').equals(category).toArray();
    }
    return this.db.answers.toArray();
  }

  async getAnswer(id: string): Promise<StoredAnswer | undefined> {
    return this.db.answers.get(id);
  }

  async upsertAnswer(answer: StoredAnswer): Promise<string> {
    await this.db.answers.put(answer);
    return answer.id;
  }

  async deleteAnswer(id: string): Promise<void> {
    await this.db.answers.delete(id);
  }

  /**
   * Adds a question pattern to an existing answer (deduplicated, case-insensitive).
   */
  async addPatternToAnswer(id: string, pattern: string): Promise<StoredAnswer | undefined> {
    const existing = await this.db.answers.get(id);
    if (!existing) return undefined;
    const norm = pattern.trim().toLowerCase();
    if (!norm) return existing;
    if (!existing.questionPatterns.some((p) => p.trim().toLowerCase() === norm)) {
      existing.questionPatterns = [...existing.questionPatterns, pattern.trim()];
      await this.db.answers.put(existing);
    }
    return existing;
  }

  /**
   * Learning loop entry point: remembers an answer for a question seen on a form.
   * With `answerId`, the question becomes another pattern of that answer; otherwise a new
   * stored answer is created (or an identical existing answer gains the pattern).
   */
  async rememberAnswer(input: {
    question: string;
    answer: string;
    answerId?: string;
    category?: StoredAnswerCategory;
    autoFill?: boolean;
  }): Promise<StoredAnswer> {
    const question = input.question.trim();
    const answerText = input.answer.trim();
    if (!question || !answerText) throw new Error('Question and answer are required');

    if (input.answerId) {
      const updated = await this.addPatternToAnswer(input.answerId, question);
      if (updated) return updated;
    }

    const all = await this.db.answers.toArray();
    const same = all.find((a) => a.answer.trim().toLowerCase() === answerText.toLowerCase() && (!input.category || a.category === input.category));
    if (same) {
      const updated = await this.addPatternToAnswer(same.id, question);
      if (updated) return updated;
    }

    const created: StoredAnswer = {
      id: crypto.randomUUID(),
      questionPatterns: [question],
      category: input.category || guessAnswerCategory(question),
      answer: answerText,
      autoFill: input.autoFill ?? true
    };
    await this.db.answers.put(created);
    return created;
  }

  /**
   * Find matching stored answer by checking pattern inclusion or equality.
   */
  async findMatchingAnswer(questionText: string): Promise<StoredAnswer | null> {
    const normQ = questionText.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim();
    const answers = await this.db.answers.toArray();

    for (const ans of answers) {
      for (const pattern of ans.questionPatterns) {
        const normPattern = pattern.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim();
        if (normQ === normPattern || normQ.includes(normPattern) || normPattern.includes(normQ)) {
          return ans;
        }
      }
    }
    return null;
  }

  // ==========================================
  // JOBS & APPLICATIONS OPERATIONS
  // ==========================================

  async getJob(id: string): Promise<Job | undefined> {
    return this.db.jobs.get(id);
  }

  async findJobByDedupeKey(dedupeKey: string): Promise<Job | undefined> {
    return this.db.jobs.where('dedupeKey').equals(dedupeKey).first();
  }

  async upsertJob(job: Job): Promise<string> {
    const validated = JobSchema.parse({ ...job, canonicalUrl: canonicalizeJobUrl(job.url) });
    await this.db.jobs.put(validated);
    return validated.id;
  }

  async listJobs(): Promise<Job[]> {
    return this.db.jobs.orderBy('firstSeenAt').reverse().toArray();
  }

  async getApplication(id: string): Promise<Application | undefined> {
    const app = await this.db.applications.get(id);
    return app && withArchiveDate(app);
  }

  async getApplicationByJobId(jobId: string): Promise<Application | undefined> {
    const attempts = await this.db.applications.where('jobId').equals(jobId).sortBy('prefilledAt');
    const newest = attempts.at(-1);
    const latest = attempts.find(a => a.status === 'prefilled' && a.prefilledAt === newest?.prefilledAt) ?? newest;
    return latest && withArchiveDate(latest);
  }

  async prepareApplication(input: { company: string; title: string; url: string; descriptionText?: string; resumeId?: string }): Promise<PreparedApplication> {
    const { company, title, url, descriptionText, resumeId } = input;
    return this.db.transaction('rw', this.db.jobs, this.db.applications, this.db.applicationAudits, async () => {
      const duplicate = await this.checkDuplicateApplication(input);
      if (duplicate.isDuplicate) {
        return { job: duplicate.job, application: duplicate.application, alreadyApplied: true, isDuplicate: true, priorAudit: duplicate.audit };
      }
      const canonicalUrl = canonicalizeJobUrl(url);
      const jobs = this.db.jobs.where('canonicalUrl').equals(canonicalUrl);
      let job = await (isSharedJobUrl(canonicalUrl) ? jobs.filter(j => samePostingRole(input, j)) : jobs).first();
      const isDuplicate = Boolean(job);
      if (!job) {
        job = JobSchema.parse({ company, title, url, descriptionText, canonicalUrl, dedupeKey: generateDedupeKey(company, title, url) });
        await this.db.jobs.add(job);
      }
      const existing = await this.getApplicationByJobId(job.id);
      const application = existing?.status === 'prefilled' ? existing : await this.createPrefilledApplication(job.id, resumeId);
      return { job, application, isDuplicate, alreadyApplied: false };
    });
  }

  async createPrefilledApplication(jobId: string, resumeId?: string): Promise<Application> {
    const app: Application = {
      id: crypto.randomUUID(),
      jobId,
      status: 'prefilled',
      resumeId,
      prefilledAt: new Date().toISOString(),
      submittedAnswers: {},
      notes: '',
      events: [
        {
          id: crypto.randomUUID(),
          at: new Date().toISOString(),
          type: 'status_change',
          data: { from: null, to: 'prefilled' }
        }
      ]
    };

    const validated = ApplicationSchema.parse(app);
    await this.db.applications.put(validated);
    return validated;
  }

  async updateApplicationStatus(
    id: string,
    newStatus: ApplicationStatus,
    note?: string
  ): Promise<Application> {
    const updated = await this.db.transaction('rw', this.db.applications, this.db.jobs, this.db.applicationAudits, async () => {
      const app = await this.db.applications.get(id);
      if (!app) throw new Error(`Application ${id} not found`);
      const previousStatus = app.status;
      const now = new Date().toISOString();
      app.status = newStatus;
      if (newStatus === 'prefilled' && previousStatus !== 'prefilled') delete app.submittedAt;
      if (newStatus === 'submitted' && !app.submittedAt) app.submittedAt = previousStatus === 'submitted' ? submissionDate(app) : now;

      const event: ApplicationEvent = {
        id: crypto.randomUUID(), at: now, type: 'status_change',
        data: { from: previousStatus, to: newStatus, note }
      };
      app.events.push(event);
      if (note) app.notes = app.notes ? `${app.notes}\n${note}` : note;
      await this.db.applications.put(ApplicationSchema.parse(app));
      if (newStatus === 'submitted') await this.writeSubmissionAudit(app, 'manual');
      return withArchiveDate(app);
    });
    await notifySubmissionChange();
    return updated;
  }

  async markApplicationSubmitted(
    id: string,
    submittedAnswers: Record<string, string>,
    resumeId?: string
  ): Promise<Application> {
    const updated = await this.db.transaction('rw', this.db.applications, this.db.jobs, this.db.applicationAudits, async () => {
      const app = await this.db.applications.get(id);
      if (!app) throw new Error(`Application ${id} not found`);
      if (app.status === 'submitted') return withArchiveDate(app);

      const now = new Date().toISOString();
      app.events.push({
        id: crypto.randomUUID(), at: now, type: 'status_change',
        data: { from: app.status, to: 'submitted', snapshotCount: Object.keys(submittedAnswers).length }
      });
      app.status = 'submitted';
      app.submittedAt = app.submittedAt || now;
      app.submittedAnswers = submittedAnswers;
      if (resumeId) app.resumeId = resumeId;
      await this.db.applications.put(ApplicationSchema.parse(app));
      await this.writeSubmissionAudit(app, 'extension');
      return withArchiveDate(app);
    });
    await notifySubmissionChange();
    return updated;
  }

  private async writeSubmissionAudit(app: Application, source: ApplicationAudit['source']): Promise<void> {
    const job = await this.db.jobs.get(app.jobId);
    if (job) await this.putAudit({
      url: job.url, company: job.company, title: job.title, appliedAt: submissionDate(app),
      applicationId: app.id, jobId: job.id, source
    });
  }

  async addApplicationNote(id: string, noteText: string): Promise<Application> {
    return this.db.transaction('rw', this.db.applications, async () => {
      const app = await this.db.applications.get(id);
      if (!app) throw new Error(`Application ${id} not found`);
      app.notes = app.notes ? `${app.notes}\n${noteText}` : noteText;
      app.events.push({
        id: crypto.randomUUID(), at: new Date().toISOString(), type: 'note', data: { note: noteText }
      });
      const validated = ApplicationSchema.parse(app);
      await this.db.applications.put(validated);
      return withArchiveDate(validated);
    });
  }

  async listApplications(): Promise<Application[]> {
    const apps = await this.db.applications.orderBy('prefilledAt').reverse().toArray();
    const now = Date.now();
    return apps.map(app => withArchiveDate(app, now));
  }

  // ==========================================
  // AUDIT OPERATIONS (Applied Links / Duplicates)
  // ==========================================

  async recordApplicationAudit(
    audit: Partial<ApplicationAudit> & { url: string; company: string; title: string }
  ): Promise<ApplicationAudit> {
    const record = await this.db.transaction('rw', this.db.jobs, this.db.applications, this.db.applicationAudits, async () => {
      if (audit.source === 'manual' && !audit.id && !audit.applicationId) {
        const match = await this.checkDuplicateApplication(audit);
        if (match.application) return this.putAudit({
          ...audit, applicationId: match.application.id, jobId: match.application.jobId,
          appliedAt: match.application.submittedAt, source: match.audit?.source || audit.source
        });
      }
      return this.putAudit(audit);
    });
    await notifySubmissionChange();
    return record;
  }

  private async putAudit(
    audit: Partial<ApplicationAudit> & { url: string; company: string; title: string }
  ): Promise<ApplicationAudit> {
    const canonicalUrl = canonicalizeJobUrl(audit.url);
    // A new attempt or a new manual report after expiry gets a separate history entry.
    let existing: ApplicationAudit | undefined;
    if (audit.id) {
      existing = await this.db.applicationAudits.get(audit.id);
    } else if (audit.applicationId) {
      existing = await this.db.applicationAudits.where('applicationId').equals(audit.applicationId).first();
    } else {
      const shared = isSharedJobUrl(canonicalUrl);
      existing = await this.db.applicationAudits.where('canonicalUrl').equals(canonicalUrl)
        .filter(a => !a.applicationId && a.source === (audit.source || 'extension') && !archiveDate(a.appliedAt)
          && (!shared || samePostingRole(audit, a))).first();
    }
    const appliedAt = audit.applicationId && !audit.id ? audit.appliedAt : existing?.appliedAt ?? audit.appliedAt;

    const record: ApplicationAudit = {
      id: existing?.id || audit.id || crypto.randomUUID(),
      url: audit.url,
      canonicalUrl,
      company: audit.company.trim(),
      title: audit.title.trim(),
      appliedAt: appliedAt || existing?.appliedAt || new Date().toISOString(),
      applicationId: audit.applicationId || existing?.applicationId,
      jobId: audit.jobId || existing?.jobId,
      source: audit.source || existing?.source || 'extension',
      notes: audit.notes ?? existing?.notes ?? ''
    };

    const validated = ApplicationAuditSchema.parse(record);
    await this.db.applicationAudits.put(validated);
    return validated;
  }

  async findAuditByUrl(url: string): Promise<ApplicationAudit | undefined> {
    if (!url) return undefined;
    const canonical = canonicalizeJobUrl(url);
    if (isSharedJobUrl(canonical)) return undefined;
    const audits = await this.db.applicationAudits.where('canonicalUrl').equals(canonical).sortBy('appliedAt');
    return audits.reverse().find(a => !archiveDate(a.appliedAt));
  }

  async checkDuplicateApplication(params: {
    url: string;
    company?: string;
    title?: string;
  }): Promise<{ isDuplicate: boolean; audit?: ApplicationAudit; application?: Application; job?: Job }> {
    if (!params.url) return { isDuplicate: false };
    const key = canonicalizeJobUrl(params.url);
    if (!key) return { isDuplicate: false };
    const shared = isSharedJobUrl(key);
    if (shared && (!params.company || !params.title)) return { isDuplicate: false };
    return this.db.transaction('r', this.db.jobs, this.db.applications, this.db.applicationAudits, async () => {
      const jobRows = this.db.jobs.where('canonicalUrl').equals(key);
      const auditRows = this.db.applicationAudits.where('canonicalUrl').equals(key);
      const jobs = await (shared ? jobRows.filter(j => samePostingRole(params, j)) : jobRows).toArray();
      const audits = await (shared ? auditRows.filter(a => samePostingRole(params, a)) : auditRows).toArray();
      const now = Date.now();
      const attempts = await this.db.applications.where('jobId').anyOf(jobs.map(j => j.id))
        .filter(a => a.status === 'submitted').toArray();
      const active = attempts.map(a => withArchiveDate(a, now))
        .filter(a => !a.archivedAt && Number.isFinite(Date.parse(a.submittedAt || '')))
        .sort((a, b) => Date.parse(b.submittedAt!) - Date.parse(a.submittedAt!));
      const application = active[0];
      if (application) {
        const job = jobs.find(j => j.id === application.jobId);
        const audit = audits.find(a => a.applicationId === application.id);
        return { isDuplicate: true, job, application, audit };
      }
      // A manually logged applied link can predate the tracker. Linked audits are
      // history only: the application’s current status decides whether it blocks.
      const manual = audits.filter(a => !a.applicationId && a.source === 'manual' && Date.parse(a.appliedAt) + SUBMISSION_RETENTION_MS > now)
        .sort((a, b) => Date.parse(b.appliedAt) - Date.parse(a.appliedAt))[0];
      return manual ? { isDuplicate: true, audit: manual } : { isDuplicate: false };
    });
  }

  async listApplicationAudits(): Promise<ApplicationAudit[]> {
    const records = await this.db.applicationAudits.orderBy('appliedAt').reverse().toArray();
    const now = Date.now();
    return records.map(audit => ({ ...audit, archivedAt: archiveDate(audit.appliedAt, now) }));
  }

  async deleteApplicationAudit(id: string): Promise<void> {
    await this.db.applicationAudits.delete(id);
    await notifySubmissionChange();
  }

  async clearApplicationAudits(): Promise<void> {
    await this.db.applicationAudits.clear();
    await notifySubmissionChange();
  }

  // ==========================================
  // WIPE ALL DATA
  // ==========================================

  async wipeAllData(): Promise<void> {
    await this.db.transaction(
      'rw',
      [this.db.jobs, this.db.applications, this.db.profile, this.db.answers, this.db.resumeBlobs, this.db.applicationAudits],
      async () => {
        await this.db.jobs.clear();
        await this.db.applications.clear();
        await this.db.profile.clear();
        await this.db.answers.clear();
        await this.db.resumeBlobs.clear();
        await this.db.applicationAudits.clear();
      }
    );
    await notifySubmissionChange();
  }
}

/**
 * Guesses a stored-answer category from the question text.
 */
export function guessAnswerCategory(question: string): StoredAnswerCategory {
  const q = question.toLowerCase();
  if (/authori[sz]|sponsor|visa|eligib|legally|work permit|citizen/.test(q)) return 'eligibility';
  if (/gender|race|ethnic|veteran|disabilit|pronoun|sexual orientation/.test(q)) return 'demographic';
  if (/why|motivat|interest|tell us|describe|what excites|cover letter/.test(q)) return 'motivation';
  if (/hear about|start date|availability|notice|salary|relocat|remote|location|travel|hours|schedule|phone type/.test(q)) return 'logistics';
  return 'other';
}

export interface YamlDriftReport {
  drifted: boolean;
  differences: string[];
}

/**
 * Compares stored data with the bundled config/*.yaml so the dashboard can say when the
 * extension is filling from older data than the files on disk.
 */
export function compareWithBundled(
  stored: Profile,
  storedAnswers: StoredAnswer[],
  bundled: { profile: Profile; answers: StoredAnswer[]; defaultResume?: { fileName: string } | null }
): YamlDriftReport {
  const b = ProfileSchema.parse(bundled.profile);
  const differences: string[] = [];
  const c1 = stored.contact;
  const c2 = b.contact;
  for (const k of ['firstName', 'lastName', 'email', 'phone', 'location', 'linkedin', 'github', 'website'] as const) {
    if ((c1[k] || '') !== (c2[k] || '')) differences.push(`contact.${k}`);
  }
  if (JSON.stringify(stored.workAuthorization) !== JSON.stringify(b.workAuthorization)) differences.push('work authorization');
  const schools = (p: Profile) => p.education.map((e) => `${e.school}|${e.degree}|${e.field}`).join(';');
  if (schools(stored) !== schools(b)) differences.push('education');
  const jobs = (p: Profile) => p.experience.map((e) => `${e.company}|${e.title}`).join(';');
  if (jobs(stored) !== jobs(b)) differences.push('experience');
  const storedById = new Map(storedAnswers.map((a) => [a.id, a]));
  const missing = bundled.answers.filter((a) => {
    const s = storedById.get(a.id);
    return !s || s.answer !== a.answer || s.questionPatterns.join('|') !== a.questionPatterns.join('|');
  });
  if (missing.length > 0) differences.push(`${missing.length} stored answer(s)`);
  if (bundled.defaultResume && !stored.resumes.some((r) => r.fileName === bundled.defaultResume!.fileName)) {
    differences.push('resume');
  }
  return { drifted: differences.length > 0, differences };
}

export const repository = new StorageRepository();
