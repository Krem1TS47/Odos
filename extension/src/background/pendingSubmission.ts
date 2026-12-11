import { repository } from '../core/storage/repository';
import type { SubmissionSnapshot } from '../content/run/messaging';

const ATTEMPT_TTL_MS = 120_000;
const keyFor = (tabId: number) => `odos_pending_submission_${tabId}`;

interface PendingSubmission {
  snapshot: SubmissionSnapshot;
  origin: string;
  frameId: number;
  documentId?: string;
  expiresAt: number;
  receiptSelector?: string;
}

async function read(tabId: number): Promise<PendingSubmission | undefined> {
  const key = keyFor(tabId);
  return (await chrome.storage.session.get(key))[key];
}

export async function rememberSubmissionAttempt(
  sender: chrome.runtime.MessageSender,
  snapshot: SubmissionSnapshot,
  receiptSelector?: string
): Promise<boolean> {
  if (sender.tab?.id === undefined || sender.frameId === undefined || !sender.url) return false;
  const pending: PendingSubmission = {
    snapshot, receiptSelector, origin: new URL(sender.url).origin, frameId: sender.frameId,
    documentId: sender.documentId, expiresAt: Date.now() + ATTEMPT_TTL_MS
  };
  await chrome.storage.session.set({ [keyFor(sender.tab.id)]: pending });
  return true;
}

async function redirectedSubmission(sender: chrome.runtime.MessageSender): Promise<PendingSubmission | undefined> {
  if (sender.tab?.id === undefined || !sender.url || !sender.documentId) return;
  const pending = await read(sender.tab.id);
  if (pending && Date.now() < pending.expiresAt && pending.frameId === sender.frameId &&
      pending.documentId !== sender.documentId && pending.origin === new URL(sender.url).origin) return pending;
}

export async function getRedirectedSubmission(sender: chrome.runtime.MessageSender) {
  const pending = await redirectedSubmission(sender);
  return pending && { applicationId: pending.snapshot.applicationId, expiresAt: pending.expiresAt, receiptSelector: pending.receiptSelector };
}

export async function finishRedirectedSubmission(sender: chrome.runtime.MessageSender, applicationId: string): Promise<boolean> {
  const pending = await redirectedSubmission(sender);
  if (!pending || pending.snapshot.applicationId !== applicationId) return false;
  const { submittedAnswers, resumeId } = pending.snapshot;
  await repository.markApplicationSubmitted(applicationId, submittedAnswers, resumeId);
  await clearSubmissionAttempt(sender.tab!.id!, applicationId);
  return true;
}

export async function clearSubmissionAttempt(tabId: number, applicationId?: string): Promise<void> {
  if (applicationId !== undefined && (await read(tabId))?.snapshot.applicationId !== applicationId) return;
  await chrome.storage.session.remove(keyFor(tabId));
}
