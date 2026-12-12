/**
 * Content script entry point: registers the message listener once per frame and hands work to
 * ApplicationRun. All logic lives in ./run/*.
 */

import { detectAts } from '../detect';
import { postingHeadings } from '../detect/postingHeadings';
import { hostsEmbeddedAtsForm } from './adapters';
import { BUILD_ID } from '../core/buildInfo';
import { installSubmittedJobGuard } from './submittedJobGuard';
import type * as ReviewModule from './ui/panel';
import type { ApplicationRun } from './run/applicationRun';
import { looksLikeApplicationForm, sameWorkdayApplication } from './run/frameGate';
import { waitForCondition } from '../core/dom';
import { RunContinuation } from './run/messaging';
import { hasApplicationConfirmation, watchApplicationConfirmation } from './adapters/confirmation';

const w = window as unknown as {
  __odosContentLoaded?: boolean;
  OdosApplication?: { ApplicationRun: typeof ApplicationRun };
  OdosReview?: typeof ReviewModule;
};
let activeRun: ApplicationRun | null = null;
let starting = false;

async function runOdos(continuation?: RunContinuation): Promise<string> {
  if (starting || activeRun?.isRunning) return 'Odos is already working on this page.';
  starting = true;
  try {
    if (!w.OdosApplication || !w.OdosReview) {
      const result = await chrome.runtime.sendMessage({ type: 'LOAD_APPLICATION_RUNTIME' });
      if (!result?.success || !w.OdosApplication || !w.OdosReview) {
        throw new Error(result?.error || 'Could not load Odos for this application.');
      }
    }
    activeRun?.cancel();
    activeRun = new w.OdosApplication.ApplicationRun(w.OdosReview.ReviewPanelController);
    return await activeRun.start(continuation);
  } finally {
    starting = false;
  }
}

function registerMessageListener(): void {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === 'RUN_ODOS') {
      // Frames without an application form stay silent so the frame that has one answers.
      const continuation = message.continuation as RunContinuation | undefined;
      const workdayReload = continuation?.adapterId === 'workday' && continuation.sourceUrl;
      if (workdayReload && !sameWorkdayApplication(continuation!, new URL(window.location.href))) return false;
      const ready = looksLikeApplicationForm(document);
      if (!ready && !(workdayReload && window.top === window)) return false;
      (async () => {
        if (!ready && !await waitForCondition(() => looksLikeApplicationForm(document), 12000, 150)) {
          throw new Error('The next Workday step has not loaded. Run Odos once the form appears.');
        }
        return runOdos(continuation);
      })()
        .then((status) => sendResponse({ success: true, status }))
        .catch((err) => sendResponse({ success: false, error: err?.message || String(err) }));
      return true;
    }

    if (message.type === 'GET_DETECTION') {
      const hasForm = looksLikeApplicationForm(document);
      if (!hasForm && (window.top !== window || hostsEmbeddedAtsForm(document))) return false;
      try {
        const postingUrl = window.location.href;
        const detection = detectAts(postingUrl, document);
        if (hasForm) detection.pageType = 'application';
        const labels = postingHeadings(document, detection.ats);
        if (labels.title || labels.company) {
          detection.jobPosting = {
            ...detection.jobPosting,
            title: detection.jobPosting?.title || labels.title || undefined,
            company: detection.jobPosting?.company || labels.company || undefined
          };
        }
        sendResponse({ success: true, detection, postingUrl });
      } catch (err: any) {
        sendResponse({ success: false, error: err.message });
      }
      return false;
    }
    return false;
  });
}

async function checkRedirectedSubmission(): Promise<void> {
  const result = await chrome.runtime.sendMessage({ type: 'GET_REDIRECTED_SUBMISSION' });
  const pending = result?.data as { applicationId: string; expiresAt: number; receiptSelector?: string } | undefined;
  if (!result?.success || !pending || pending.expiresAt <= Date.now()) return;

  let recording = false;
  const check = async () => {
    if (recording || !hasApplicationConfirmation(new URL(location.href), document, pending.receiptSelector)) return;
    recording = true;
    try {
      const response = await chrome.runtime.sendMessage({ type: 'FINISH_REDIRECTED_SUBMISSION', applicationId: pending.applicationId });
      if (response?.success) {
        stop();
        clearTimeout(timer);
      }
    } finally {
      recording = false;
    }
  };
  const runCheck = () => void check().catch(err => console.warn('[Odos] Could not record submission:', err));
  const stop = watchApplicationConfirmation(runCheck);
  const timer = setTimeout(stop, pending.expiresAt - Date.now());
  runCheck();
}

if (!w.__odosContentLoaded) {
  w.__odosContentLoaded = true;
  console.log(`[Odos] Content script active (build ${BUILD_ID}) on:`, window.location.href);
  installSubmittedJobGuard(undefined, () => activeRun?.blockSubmitted());
  registerMessageListener();
  const checkReceipt = () => void checkRedirectedSubmission().catch(err => console.warn('[Odos] Could not check for a pending submission:', err));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', checkReceipt, { once: true });
  else checkReceipt();
}
