/**
 * Typed wrappers for every message the content script sends to the background worker.
 * Keeps chrome.runtime calls (and their failure modes) out of the run logic.
 */

import { Application, DocumentRole, Job, Profile, StoredAnswer, AnswerScope, ResumeMetadata, ApplicationAudit, PreparedApplication } from '../../core/models';
import { SemanticDecision, SemanticRequest } from '../../core/semantic/types';
import { OdosSettings, DEFAULT_SETTINGS } from '../../core/settings';

export interface PageData {
  profile: Profile;
  answers: StoredAnswer[];
  defaultResume?: ResumeMetadata;
  settings: OdosSettings;
}

export interface ResumeFile {
  id?: string;
  fileName: string;
  fileType: string;
  data: ArrayBuffer;
}

/** Carried across a full page load so a multi-page run resumes the same application. */
export interface RunContinuation {
  applicationId: string;
  jobId: string;
  pageIndex: number;
  adapterId: string;
  submittedSoFar: Record<string, string>;
  sourceUrl?: string;
}

async function send<T = any>(message: Record<string, unknown>): Promise<{ success: boolean; data?: T; error?: string }> {
  try {
    const resp = await chrome.runtime.sendMessage(message);
    return resp ?? { success: false, error: 'No response from Odos background' };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export async function getPageData(): Promise<PageData> {
  const resp = await send<PageData>({ type: 'GET_PAGE_DATA' });
  if (!resp.success || !resp.data) throw new Error(resp.error || 'Failed to fetch user data from Odos.');
  return { ...resp.data, settings: resp.data.settings ?? DEFAULT_SETTINGS };
}

export async function getResumeFile(resumeId: string): Promise<ResumeFile | null> {
  const resp = await send<{ fileName: string; fileType: string; base64Data?: string; data?: ArrayBuffer }>({ type: 'GET_RESUME_BINARY', resumeId });
  if (!resp.success || !resp.data) return null;
  if (resp.data.base64Data) {
    const binary = atob(resp.data.base64Data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { id: resumeId, fileName: resp.data.fileName, fileType: resp.data.fileType, data: bytes.buffer };
  }
  if (resp.data.data) return { id: resumeId, fileName: resp.data.fileName, fileType: resp.data.fileType, data: resp.data.data };
  return null;
}

export async function logPrefilledApplication(payload: { company?: string; title?: string; url: string; location?: string; descriptionText?: string; resumeId?: string }): Promise<PreparedApplication> {
  const resp = await send<PreparedApplication>({ type: 'LOG_PREFILLED_APPLICATION', payload });
  if (!resp.success || !resp.data) throw new Error(resp.error || 'Failed to log application in local database.');
  return resp.data;
}

export async function setApplicationDocument(applicationId: string, role: DocumentRole, documentId: string | null): Promise<Application> {
  const response = await send<{ application: Application }>({ type: 'SET_APPLICATION_DOCUMENT', applicationId, role, documentId });
  if (!response.success || !response.data) throw new Error(response.error || 'Could not save the document selection.');
  return response.data.application;
}

export async function setApplicationProfileSet(applicationId: string, profileSetId: string): Promise<Application> {
  const response = await send<{ application: Application }>({ type: 'SET_APPLICATION_PROFILE_SET', applicationId, profileSetId });
  if (!response.success || !response.data) throw new Error(response.error || 'Could not save which details to use.');
  return response.data.application;
}

export async function getSubmissionMarker(url: string, role?: Pick<Job, 'company' | 'title'>): Promise<string | null> {
  const result = await send<{ submittedAt: string | null }>({ type: 'GET_SUBMISSION_MARKER', url, company: role?.company, title: role?.title });
  if (!result.success) throw new Error(result.error || 'Could not check submission history.');
  return result.data?.submittedAt ?? null;
}

export async function checkDuplicateApplication(payload: { url: string; company?: string; title?: string }): Promise<{ isDuplicate: boolean; audit?: ApplicationAudit; application?: Application; job?: Job }> {
  const resp = await send<{ isDuplicate: boolean; audit?: ApplicationAudit; application?: Application; job?: Job }>({ type: 'CHECK_DUPLICATE_APPLICATION', payload });
  return resp.data ?? { isDuplicate: false };
}

export async function recordApplicationAudit(payload: Partial<ApplicationAudit> & { url: string; company: string; title: string }): Promise<ApplicationAudit | null> {
  const resp = await send<{ audit: ApplicationAudit }>({ type: 'RECORD_APPLICATION_AUDIT', payload });
  return resp.data?.audit ?? null;
}

export async function listApplicationAudits(): Promise<ApplicationAudit[]> {
  const resp = await send<{ audits: ApplicationAudit[] }>({ type: 'LIST_APPLICATION_AUDITS' });
  return resp.data?.audits ?? [];
}

export async function deleteApplicationAudit(id: string): Promise<boolean> {
  const resp = await send({ type: 'DELETE_APPLICATION_AUDIT', payload: { id } });
  return resp.success;
}

export async function getApplicationRecord(applicationId: string, jobId: string): Promise<{ job: Job; application: Application } | null> {
  const resp = await send<{ job: Job; application: Application }>({ type: 'GET_APPLICATION', applicationId, jobId });
  return resp.success && resp.data ? resp.data : null;
}

export interface SubmissionSnapshot {
  applicationId: string;
  submittedAnswers: Record<string, string>;
  resumeId?: string;
}

export async function logSubmission(payload: SubmissionSnapshot): Promise<boolean> {
  return (await send({ type: 'LOG_SUBMISSION', payload })).success;
}

export async function armSubmission(payload: SubmissionSnapshot, receiptSelector?: string): Promise<void> {
  const result = await send({ type: 'ARM_SUBMISSION', payload, receiptSelector });
  if (!result.success) console.warn('[Odos] Could not track the submission across navigation:', result.error);
}

export async function openSubmittedApplication(applicationId?: string): Promise<void> {
  const result = await send({ type: 'OPEN_SUBMITTED_APPLICATION', applicationId });
  if (!result.success) throw new Error(result.error || 'Could not open the application.');
}

export async function saveAnswer(input: { question: string; answer: string; scope?: AnswerScope; answerId?: string; autoFill?: boolean }): Promise<boolean> {
  const resp = await send({ type: 'SAVE_ANSWER', payload: input });
  if (!resp.success) console.warn('[Odos] Could not save answer:', resp.error);
  return resp.success;
}

/** Bridges the engine's semantic tier to the background worker's on-device provider. */
export async function semanticMatch(request: SemanticRequest): Promise<SemanticDecision | null> {
  const resp = await send<{ decision: SemanticDecision | null }>({ type: 'SEMANTIC_MATCH', payload: request });
  return resp.success ? (resp.data?.decision ?? null) : null;
}

/** Ask the background to resume this run on the next page load of this tab (60 s window). */
export async function armContinuation(continuation: RunContinuation): Promise<void> {
  await send({ type: 'ARM_CONTINUATION', continuation });
}

export function disarmContinuation(): void {
  void send({ type: 'DISARM_CONTINUATION' });
}
