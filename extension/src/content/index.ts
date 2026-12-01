/**
 * Content script entry point: registers the message listener once per frame and hands work to
 * ApplicationRun. All logic lives in ./run/*.
 */

import { detectAts } from '../detect';
import { BUILD_ID } from '../core/buildInfo';
import { installSubmittedJobGuard } from './submittedJobGuard';
import type * as ReviewModule from './ui/panel';
import { ApplicationRun } from './run/applicationRun';
import { looksLikeApplicationForm, sameWorkdayApplication } from './run/frameGate';
import { waitForCondition } from '../core/dom';
import { RunContinuation } from './run/messaging';

let activeRun: ApplicationRun | null = null;

async function runOdos(continuation?: RunContinuation): Promise<string> {
  if (activeRun?.isRunning) return 'Odos is already working on this page.';
  if (!w.OdosReview) {
    const result = await chrome.runtime.sendMessage({ type: 'LOAD_REVIEW_PANEL' });
    if (!result?.success || !w.OdosReview) throw new Error(result?.error || 'Could not load the Odos review panel.');
  }
  activeRun?.cancel();
  activeRun = new ApplicationRun(w.OdosReview.ReviewPanelController);
  return activeRun.start(continuation);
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
      if (window.top !== window && !looksLikeApplicationForm(document)) return false;
      try {
        sendResponse({ success: true, detection: detectAts(window.location.href, document) });
      } catch (err: any) {
        sendResponse({ success: false, error: err.message });
      }
      return false;
    }
    return false;
  });
}

const w = window as unknown as { __odosContentLoaded?: boolean; OdosReview?: typeof ReviewModule };
if (!w.__odosContentLoaded) {
  w.__odosContentLoaded = true;
  console.log(`[Odos] Content script active (build ${BUILD_ID}) on:`, window.location.href);
  installSubmittedJobGuard(undefined, () => activeRun?.blockSubmitted());
  registerMessageListener();
}
