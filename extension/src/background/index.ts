import { repository } from '../core/storage/repository';
import bundledConfig from '../core/config/bundledConfig.json';
import { PromptApiProvider, SemanticMatcher, SemanticRequest } from '../core/semantic';
import { documentForRole } from '../core/applicationDocuments';
import { loadSettings } from '../core/settings';
import { dashboardPath, type DashboardRecord } from '../core/dashboardRoute';

// Semantic tier (eng review R6b): the on-device Prompt API is reachable from extension
// contexts, so the content script asks the worker over messaging. Unavailable => null.
const semanticMatcher = new SemanticMatcher(new PromptApiProvider(), { timeoutMs: 2500 });

// Keep the last seed (without file bytes) so an extension update can distinguish
// bundled defaults from an applicant's edited profile, opt-outs and deletions.
async function syncBundledConfig(force = false) {
  const config = bundledConfig as unknown as import('../core/storage/repository').YamlSeed & {
    bundledAt: string; defaultResume?: { fileName: string; fileType: string; dataBase64: string } | null
  };
  const meta = (await chrome.storage.local.get('odos_sync')).odos_sync;
  const result = await repository.syncFromYamlConfig(config, force, meta?.seed);
  await chrome.storage.local.set({
    odos_sync: { bundledAt: config.bundledAt, seed: { profile: config.profile, answers: config.answers, defaultResumeName: config.defaultResume?.fileName } }
  });
  return result;
}

chrome.runtime.onInstalled.addListener(() => {
  syncBundledConfig().catch((err) => console.warn('[Odos] YAML sync skipped or failed:', err));
});

// ---------------------------------------------------------------------------
// Multi-page continuation: when a step change reloads the page, the content script's run ends.
// The run arms a continuation before advancing; on the next completed load of that tab the
// background sends RUN_ODOS with it, so the same application record continues.
// ---------------------------------------------------------------------------
const CONTINUATION_TTL_MS = 60_000;
const continuationKey = (tabId: number) => `odos_continuation_${tabId}`;

async function armContinuation(tabId: number, continuation: unknown): Promise<void> {
  await chrome.storage.session.set({ [continuationKey(tabId)]: { continuation, expiresAt: Date.now() + CONTINUATION_TTL_MS } });
}

async function resumeContinuation(tabId: number): Promise<void> {
  const key = continuationKey(tabId);
  const stored = (await chrome.storage.session.get(key))[key] as { continuation: unknown; expiresAt: number } | undefined;
  if (!stored) return;
  await chrome.storage.session.remove(key);
  if (Date.now() > stored.expiresAt) return;
  const send = () => chrome.tabs.sendMessage(tabId, { type: 'RUN_ODOS', continuation: stored.continuation });
  try {
    await send();
  } catch {
    // Content script not declared for this host: inject (works while the tab keeps the
    // activeTab grant or the host is in optional permissions), then retry once.
    try {
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] });
      await new Promise((r) => setTimeout(r, 300));
      await send();
    } catch (err) {
      console.warn('[Odos] Could not resume the run on the new page:', err);
    }
  }
}

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'complete') {
    // Give document_idle content scripts a moment to register their listener.
    setTimeout(() => void resumeContinuation(tabId), 800);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.session.remove(continuationKey(tabId));
});

// Handle extension keyboard shortcut (e.g. Alt+Shift+O)
chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'run_odos') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      try {
        await chrome.tabs.sendMessage(tab.id, { type: 'RUN_ODOS' });
      } catch {
        // Fallback for custom domains via activeTab: inject content script on demand
        if (chrome.scripting) {
          try {
            await chrome.scripting.executeScript({
              target: { tabId: tab.id, allFrames: true },
              files: ['content.js']
            });
            setTimeout(() => {
              if (tab.id) chrome.tabs.sendMessage(tab.id, { type: 'RUN_ODOS' });
            }, 250);
          } catch (injectErr) {
            console.warn('[Odos] On-demand script injection failed:', injectErr);
          }
        }
      }
    }
  }
});

// Handle messages from content script and popup
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      switch (message.type) {
        case 'GET_PAGE_DATA': {
          const profile = await repository.getProfile();
          const answers = await repository.listAnswers();
          const defaultResumeMeta = documentForRole(profile, undefined, 'resume');

          let defaultResumeBlob = null;
          if (defaultResumeMeta) {
            defaultResumeBlob = await repository.getResumeBlob(defaultResumeMeta.id);
          }

          sendResponse({
            success: true,
            data: {
              profile,
              answers,
              defaultResume: defaultResumeMeta,
              hasResumeBlob: Boolean(defaultResumeBlob),
              settings: await loadSettings()
            }
          });
          break;
        }

        case 'SET_APPLICATION_DOCUMENT': {
          const application = await repository.setApplicationDocument(message.applicationId, message.role, message.documentId);
          sendResponse({ success: true, data: { application } });
          break;
        }

        case 'GET_RESUME_BINARY': {
          const resumeId = message.resumeId;
          const bufferRecord = await repository.getResumeBuffer(resumeId);
          if (!bufferRecord) {
            sendResponse({ success: false, error: 'Resume not found' });
            return;
          }

          // Convert ArrayBuffer to Base64 string for safe Chrome MV3 IPC messaging
          const bytes = new Uint8Array(bufferRecord.data);
          let binary = '';
          const len = bytes.byteLength;
          for (let i = 0; i < len; i++) {
            binary += String.fromCharCode(bytes[i]);
          }
          const base64 = btoa(binary);

          sendResponse({
            success: true,
            data: {
              id: bufferRecord.id,
              fileName: bufferRecord.fileName,
              fileType: bufferRecord.fileType,
              base64Data: base64
            }
          });
          break;
        }

        case 'LOG_PREFILLED_APPLICATION': {
          sendResponse({ success: true, data: await repository.prepareApplication(message.payload) });
          break;
        }

        case 'CHECK_DUPLICATE_APPLICATION': {
          const { url, company, title } = message.payload || {};
          const result = await repository.checkDuplicateApplication({ url, company, title });
          sendResponse({ success: true, data: result });
          break;
        }

        case 'GET_SUBMISSION_MARKER': {
          const result = await repository.checkDuplicateApplication({ url: message.url, company: message.company, title: message.title });
          const submittedAt = result.application?.submittedAt || result.audit?.appliedAt || null;
          sendResponse({ success: true, data: { submittedAt } });
          break;
        }

        case 'OPEN_SUBMITTED_APPLICATION': {
          if (!_sender.tab || !_sender.url) throw new Error('The application tab is unavailable.');
          let record: DashboardRecord | undefined;
          if (message.applicationId) {
            // A receipt belongs to one saved attempt, even on a separate thank-you URL.
            const application = await repository.getApplication(message.applicationId);
            if (application) record = { applicationId: application.id };
          } else {
            // A marker can stay open across a status edit. Look up the job again on click.
            const match = await repository.checkDuplicateApplication({ url: _sender.url });
            if (match.application) record = { applicationId: match.application.id };
            else if (match.audit) record = { auditId: match.audit.id };
          }
          if (!record) throw new Error('This application record is no longer available.');
          await chrome.tabs.create({ url: chrome.runtime.getURL(dashboardPath('applications', record)) });
          sendResponse({ success: true });
          break;
        }

        case 'RECORD_APPLICATION_AUDIT': {
          const audit = await repository.recordApplicationAudit(message.payload);
          sendResponse({ success: true, data: { audit } });
          break;
        }

        case 'LIST_APPLICATION_AUDITS': {
          const audits = await repository.listApplicationAudits();
          sendResponse({ success: true, data: { audits } });
          break;
        }

        case 'DELETE_APPLICATION_AUDIT': {
          await repository.deleteApplicationAudit(message.payload.id);
          sendResponse({ success: true });
          break;
        }

        case 'LOG_SUBMISSION': {
          const { applicationId, submittedAnswers, resumeId } = message.payload;
          const updated = await repository.markApplicationSubmitted(applicationId, submittedAnswers, resumeId);
          sendResponse({ success: true, data: { application: updated } });
          break;
        }

        case 'GET_APPLICATION': {
          const application = await repository.getApplication(message.applicationId);
          const job = await repository.getJob(message.jobId);
          sendResponse(application && job && application.jobId === job.id ? { success: true, data: { application, job } } : { success: false, error: 'Application not found' });
          break;
        }

        case 'ARM_CONTINUATION': {
          const tabId = _sender.tab?.id;
          if (tabId !== undefined) await armContinuation(tabId, message.continuation);
          sendResponse({ success: tabId !== undefined });
          break;
        }

        case 'DISARM_CONTINUATION': {
          const tabId = _sender.tab?.id;
          if (tabId !== undefined) await chrome.storage.session.remove(continuationKey(tabId));
          sendResponse({ success: true });
          break;
        }

        case 'SAVE_ANSWER': {
          const { question, answer, answerId, category, autoFill, scope } = message.payload || {};
          const saved = await repository.rememberAnswer({ question, answer, answerId, category, autoFill, scope });
          sendResponse({ success: true, data: { answer: saved } });
          break;
        }

        case 'SEMANTIC_MATCH': {
          const request = message.payload as SemanticRequest;
          const decision = await semanticMatcher.match(request);
          sendResponse({ success: true, data: { decision, provider: semanticMatcher.providerId } });
          break;
        }

        case 'SEMANTIC_STATUS': {
          const available = await semanticMatcher.isAvailable();
          sendResponse({ success: true, data: { available, provider: semanticMatcher.providerId } });
          break;
        }

        case 'SYNC_FROM_REPO_CONFIG': {
          const result = await syncBundledConfig(true);
          const updatedProfile = await repository.getProfile();
          const updatedAnswers = await repository.listAnswers();
          sendResponse({
            success: true,
            data: {
              profile: updatedProfile,
              answers: updatedAnswers,
              syncedAnswersCount: result.answersCount,
              hasResume: result.hasResume,
              bundledAt: (bundledConfig as any).bundledAt
            }
          });
          break;
        }

        case 'LOAD_REVIEW_PANEL': // Content scripts still open across an extension update.
        case 'LOAD_APPLICATION_RUNTIME': {
          const tabId = _sender.tab?.id;
          if (tabId === undefined) throw new Error('The application tab is unavailable.');
          const target = _sender.documentId ? { tabId, documentIds: [_sender.documentId] } : { tabId, frameIds: [_sender.frameId ?? 0] };
          const files = message.type === 'LOAD_REVIEW_PANEL' ? ['review-panel.js'] : ['application-run.js', 'review-panel.js'];
          await chrome.scripting.executeScript({ target, files });
          sendResponse({ success: true });
          break;
        }
        case 'INJECT_CONTENT_SCRIPT': {
          const tabId = message.tabId;
          if (chrome.scripting && tabId) {
            await chrome.scripting.executeScript({
              target: { tabId, allFrames: true },
              files: ['content.js']
            });
            sendResponse({ success: true });
          } else {
            sendResponse({ success: false, error: 'Scripting API not available or tabId missing' });
          }
          break;
        }

        default:
          sendResponse({ success: false, error: `Unknown message type: ${message.type}` });
      }
    } catch (err: any) {
      console.error('[Odos Background Error]', err);
      sendResponse({ success: false, error: err.message });
    }
  })();

  return true; // Keep message port open for async response
});
