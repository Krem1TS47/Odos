import { documentForRole } from '../applicationDocuments';
import { AnswerContext, answersForContext, sameAnswerScope } from '../answerPolicy';
import { findBestStoredAnswer, normalizeQuestion, STORED_ANSWER_FLOOR } from '../answerMatcher';
import { OdosDatabase, db as defaultDb } from './db';
import {
  Profile,
  DocumentRole,
  DocumentRoleSchema,
  ProfileSchema,
  DEFAULT_PROFILE,
  StoredAnswer,
  StoredAnswerSchema,
  AnswerScope,
  AnswerScopeSchema,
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

export interface YamlSeed {
  defaultResumeName?: string;
  profile: Profile;
  answers: StoredAnswer[];
}

interface BundledYamlSeed extends YamlSeed {
  defaultResume?: { fileName: string; fileType: string; dataBase64: string } | null;
}

function sameProfileContent(left: Profile, right: Profile): boolean {
  return JSON.stringify({ ...ProfileSchema.parse(left), resumes: [] }) === JSON.stringify({ ...ProfileSchema.parse(right), resumes: [] });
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
      return ProfileSchema.parse(DEFAULT_PROFILE);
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
    return ProfileSchema.parse(DEFAULT_PROFILE);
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

  /** YAML carries document metadata. Only restore references backed by local file bytes. */
  private async mergeYamlDocuments(current: Profile, incoming: Profile) {
    const documents = new Map(current.resumes.map(doc => [doc.id, doc]));
    const missingDocuments: string[] = [];
    for (const doc of incoming.resumes) {
      if (await this.db.resumeBlobs.where('id').equals(doc.id).count()) {
        documents.set(doc.id, doc);
      } else {
        missingDocuments.push(doc.fileName);
      }
    }
    const resumes = [...documents.values()];
    const preferred = incoming.resumes.find(doc => documents.has(doc.id) && doc.isDefault && (doc.role ?? 'resume') === 'resume');
    if (preferred) resumes.forEach(doc => { doc.isDefault = doc.id === preferred.id; });
    return { resumes, missingDocuments };
  }

  async importYamlConfig(profile: Profile | undefined, answers: StoredAnswer[]): Promise<string[]> {
    return this.db.transaction('rw', [this.db.profile, this.db.answers, this.db.resumeBlobs], async () => {
      let missingDocuments: string[] = [];
      if (profile) {
        const documents = await this.mergeYamlDocuments(await this.getProfile(), profile);
        missingDocuments = documents.missingDocuments;
        await this.saveProfile({ ...profile, resumes: documents.resumes });
      }
      await this.db.answers.bulkPut(answers.map(answer => StoredAnswerSchema.parse(answer)));
      return missingDocuments;
    });
  }

  /** Dashboard contact/history edits are independent of document uploads in another tab. */
  async saveProfileDetails(profile: Profile): Promise<void> {
    await this.db.transaction('rw', this.db.profile, async () => {
      await this.saveProfile({ ...profile, resumes: (await this.getProfile()).resumes });
    });
  }

  async syncFromYamlConfig(config: BundledYamlSeed, force = false, previousSeed?: YamlSeed):
    Promise<{ updated: boolean; answersCount: number; hasResume: boolean }> {
    return this.db.transaction('rw', [this.db.profile, this.db.answers, this.db.resumeBlobs], async () => {
      const current = await this.getProfile();
      const previous = new Map(previousSeed?.answers.map(answer => [answer.id, StoredAnswerSchema.parse(answer)]));
      let answersCount = 0;
      for (const answer of config.answers) {
        const stored = await this.db.answers.get(answer.id);
        const oldSeed = previous.get(answer.id);
        // A missing formerly seeded answer was deleted. An existing answer with
        // different preferences, text or scope belongs to the applicant.
        if (force || (!stored && !oldSeed) || (stored && oldSeed && JSON.stringify(StoredAnswerSchema.parse(stored)) === JSON.stringify(oldSeed))) {
          await this.upsertAnswer(StoredAnswerSchema.parse(answer));
          answersCount++;
        }
      }

      const updated = force || !(await this.getProfileUpdatedAt()) ||
        Boolean(previousSeed && this.profileLoadStatus.ok && sameProfileContent(current, previousSeed.profile));
      const profile = ProfileSchema.parse(config.profile);
      const resumes = updated && (force || !previousSeed) ? (await this.mergeYamlDocuments(current, profile)).resumes : current.resumes;
      const attachment = config.defaultResume;
      let hasResume = !!attachment && resumes.some(doc => (doc.role ?? 'resume') === 'resume' && doc.fileName === attachment.fileName);
      if (updated && attachment && !hasResume && attachment.dataBase64 && (force || attachment.fileName !== previousSeed?.defaultResumeName)) {
        const saved = profile.resumes.find(doc => (doc.role ?? 'resume') === 'resume' && doc.fileName === attachment.fileName);
        const data = Uint8Array.from(atob(attachment.dataBase64), ch => ch.charCodeAt(0)).buffer;
        const id = saved?.id ?? crypto.randomUUID();
        const isDefault = !resumes.some(doc => (doc.role ?? 'resume') === 'resume' && doc.isDefault);
        const doc = {
          id, label: saved?.label ?? attachment.fileName.replace(/\.[^/.]+$/, ''), role: 'resume' as const,
          fileName: attachment.fileName, fileType: attachment.fileType || 'application/pdf',
          fileSize: data.byteLength, uploadedAt: saved?.uploadedAt ?? new Date().toISOString(), isDefault
        };
        resumes.push(doc);
        await this.db.resumeBlobs.put({ id, data, fileName: doc.fileName, fileType: doc.fileType });
        hasResume = true;
      }
      if (updated) await this.saveProfile({ ...profile, resumes });
      return { updated, answersCount, hasResume };
    });
  }

  async saveResume(
    blob: Blob,
    metadata: { label: string; fileName: string; fileType?: string; isDefault?: boolean; role?: DocumentRole }
  ): Promise<string> {
    const id = crypto.randomUUID();
    const role = DocumentRoleSchema.parse(metadata.role ?? 'resume');
    const arrayBuffer = await blobToArrayBuffer(blob);
    await this.db.transaction('rw', [this.db.profile, this.db.resumeBlobs], async () => {
      const currentProfile = await this.getProfile();
      const resumeMetadata = {
        id, role, label: metadata.label, fileName: metadata.fileName,
        fileType: metadata.fileType || blob.type || 'application/pdf',
        fileSize: blob.size,
        isDefault: role === 'resume' && (metadata.isDefault ?? !documentForRole(currentProfile, undefined, 'resume')),
        uploadedAt: new Date().toISOString()
      };
      if (resumeMetadata.isDefault) currentProfile.resumes.forEach(doc => { doc.isDefault = false; });
      currentProfile.resumes.push(resumeMetadata);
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
    await this.db.transaction('rw', [this.db.profile, this.db.resumeBlobs], async () => {
      const profile = await this.getProfile();
      profile.resumes = profile.resumes.filter(doc => doc.id !== id);
      const next = documentForRole(profile, undefined, 'resume');
      if (next) next.isDefault = true;
      await this.saveProfile(profile);
      await this.db.resumeBlobs.delete(id);
    });
  }

  async setDefaultResume(id: string): Promise<void> {
    await this.db.transaction('rw', this.db.profile, async () => {
      const profile = await this.getProfile();
      if (!documentForRole(profile, { resume: id }, 'resume')) throw new Error('Choose a saved résumé.');
      profile.resumes.forEach(doc => { doc.isDefault = doc.id === id; });
      await this.saveProfile(profile);
    });
  }

  async setApplicationDocument(applicationId: string, role: DocumentRole, documentId: string | null): Promise<Application> {
    DocumentRoleSchema.parse(role);
    return this.db.transaction('rw', [this.db.profile, this.db.applications, this.db.resumeBlobs], async () => {
      const application = await this.db.applications.get(applicationId);
      if (application?.status !== 'prefilled') throw new Error('This application is no longer open for autofill.');
      const selections = { ...application.documentSelections, [role]: documentId };
      if (documentId !== null && (!documentForRole(await this.getProfile(), selections, role) || !await this.db.resumeBlobs.where(':id').equals(documentId).count())) {
        throw new Error('Choose a saved file for this document type.');
      }
      application.documentSelections = selections;
      if (role === 'resume') application.resumeId = documentId ?? undefined;
      await this.db.applications.put(application);
      return application;
    });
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

  /** Store a correction for this question and scope. Other meanings of “Yes” keep their own records. */
  async rememberAnswer(input: {
    question: string;
    answer: string;
    answerId?: string;
    category?: StoredAnswerCategory;
    autoFill?: boolean;
    scope?: AnswerScope;
  }): Promise<StoredAnswer> {
    const scope = AnswerScopeSchema.optional().parse(input.scope);
    const question = input.question.trim();
    const answer = input.answer.trim();
    if (!question || !answer) throw new Error('Question and answer are required');
    const isQuestion = (pattern: string) => normalizeQuestion(pattern) === normalizeQuestion(question);
    return this.db.transaction('rw', this.db.answers, async () => {
      const records = await this.db.answers.toArray();
      const scoped = records.filter(record => sameAnswerScope(record.scope, scope));
      const original = records.find(record => record.id === input.answerId);
      const exact = scoped.filter(record => record.questionPatterns.some(isQuestion));
      // Reuse an existing row when the value still applies to all of its aliases.
      const target = scoped.find(record => record.id === input.answerId && record.answer === answer)
        ?? exact.find(record => record.answer === answer || record.questionPatterns.every(isQuestion));

      // A changed answer to one phrasing must not replace unrelated aliases or broader scopes.
      for (const record of exact) {
        if (record.id === target?.id) continue;
        const remaining = record.questionPatterns.filter(pattern => !isQuestion(pattern));
        if (remaining.length) await this.db.answers.put({ ...record, questionPatterns: remaining });
        else await this.db.answers.delete(record.id);
      }
      const patterns = target?.questionPatterns || [];
      const saved: StoredAnswer = {
        id: target?.id || crypto.randomUUID(),
        questionPatterns: patterns.some(isQuestion) ? patterns : [...patterns, question],
        category: input.category || target?.category || original?.category || guessAnswerCategory(question),
        answer,
        autoFill: input.autoFill ?? target?.autoFill ?? original?.autoFill ?? true,
        scope
      };
      await this.db.answers.put(saved);
      return saved;
    });
  }

  async findMatchingAnswer(questionText: string, context?: AnswerContext): Promise<StoredAnswer | null> {
    const candidates = answersForContext(await this.db.answers.toArray(), context);
    const match = findBestStoredAnswer(questionText, candidates);
    return match && match.score >= STORED_ANSWER_FLOOR ? match.answer : null;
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

  async prepareApplication(input: { company: string; title: string; url: string; location?: string; descriptionText?: string; resumeId?: string }): Promise<PreparedApplication> {
    const { company, title, url, location, descriptionText, resumeId } = input;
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
        job = JobSchema.parse({ company, title, url, location, descriptionText, canonicalUrl, dedupeKey: generateDedupeKey(company, title, url) });
        await this.db.jobs.add(job);
      } else if (location && !job.location) {
        await this.db.jobs.update(job.id, { location });
        job.location = location;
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
  const original = ProfileSchema.parse(stored);
  const seed = ProfileSchema.parse(bundled.profile);
  const differences: string[] = [];
  for (const key of Object.keys(seed.contact) as Array<keyof Profile['contact']>) {
    if (JSON.stringify(original.contact[key]) !== JSON.stringify(seed.contact[key])) differences.push(`contact.${key}`);
  }
  for (const key of ['workAuthorization', 'preferences', 'education', 'experience', 'skills'] as const) {
    if (JSON.stringify(original[key]) !== JSON.stringify(seed[key])) differences.push(key === 'workAuthorization' ? 'work authorization' : key);
  }
  const storedById = new Map(storedAnswers.map(a => [a.id, StoredAnswerSchema.parse(a)]));
  const missing = bundled.answers.filter(a => JSON.stringify(storedById.get(a.id)) !== JSON.stringify(StoredAnswerSchema.parse(a)));
  if (missing.length > 0) differences.push(`${missing.length} stored answer(s)`);
  if (bundled.defaultResume && !stored.resumes.some(r => (r.role ?? 'resume') === 'resume' && r.fileName === bundled.defaultResume!.fileName)) {
    differences.push('resume');
  }
  return { drifted: differences.length > 0, differences };
}

export const repository = new StorageRepository();
