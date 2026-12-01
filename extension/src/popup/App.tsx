import { useEffect, useState } from 'react';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import { dashboardPath, type DashboardRecord } from '../core/dashboardRoute';
import { repository } from '../core/storage/repository';
import { SUBMISSION_RETENTION_MS, SUBMISSION_REVISION_KEY } from '../core/submissionRetention';
import { ATS_FINGERPRINTS } from '../detect/fingerprints';
import type { DetectionResult } from '../detect/types';
import { ProfileCopy } from './ProfileCopy';

type SubmissionMatch = Awaited<ReturnType<typeof repository.checkDuplicateApplication>>;
type Page = {
  revision: number;
  tabId: number;
  url: URL;
  tabTitle?: string;
  detection?: DetectionResult;
  postingUrl?: string;
};
type RunStatus = { kind: 'working' | 'error' | 'complete'; message: string };

function dashboardUrl(tab: string, record?: DashboardRecord): string {
  const path = dashboardPath(tab, record);
  return globalThis.chrome?.runtime?.getURL(path) ?? path;
}

function canFill(url: URL): boolean {
  return ['http:', 'https:', 'file:'].includes(url.protocol) &&
    url.hostname !== 'chromewebstore.google.com' &&
    !(url.hostname === 'chrome.google.com' && url.pathname.startsWith('/webstore'));
}

async function findSubmission(page: Page): Promise<SubmissionMatch> {
  const job = page.detection?.jobPosting;
  const role = { company: job?.company, title: job?.title };
  if (page.postingUrl && page.postingUrl !== page.url.href) {
    const embedded = await repository.checkDuplicateApplication({ ...role, url: page.postingUrl });
    if (embedded.isDuplicate) return embedded;
  }
  return repository.checkDuplicateApplication({ ...role, url: page.url.href });
}

async function runAutofill(tabId: number): Promise<string> {
  let response: { success?: boolean; status?: string; error?: string } | undefined;
  try {
    response = await chrome.tabs.sendMessage(tabId, { type: 'RUN_ODOS' });
  } catch {
    // A custom careers page or a pre-existing tab can require injection on the first run.
    const injection = await chrome.runtime.sendMessage({ type: 'INJECT_CONTENT_SCRIPT', tabId }).catch(() => undefined);
    if (!injection?.success) throw new Error('Use Copy from profile to enter your details on this page.');
    response = await chrome.tabs.sendMessage(tabId, { type: 'RUN_ODOS' }).catch(() => undefined);
  }
  if (!response?.success) throw new Error(response?.error || 'Open the employer’s application form and try again.');
  return response.status || 'Review your answers on the employer’s form.';
}

export function App() {
  const [page, setPage] = useState<Page | null | undefined>(undefined);

  useEffect(() => {
    const tabs = globalThis.chrome?.tabs;
    if (!tabs) {
      setPage(null);
      return;
    }
    let version = 0;
    let activeId: number | undefined;
    const refresh = async () => {
      const requested = ++version;
      setPage(undefined);
      try {
        const [tab] = (await tabs.query({ active: true, currentWindow: true })) || [];
        if (requested !== version) return;
        activeId = tab?.id;
        if (!tab?.url || tab.id === undefined) { setPage(null); return; }
        const current: Page = { revision: requested, tabId: tab.id, url: new URL(tab.url), tabTitle: tab.title };
        if (canFill(current.url)) {
          // Undetected/custom hosts still support on-demand injection after the user clicks.
          const reply = await tabs.sendMessage(tab.id, { type: 'GET_DETECTION' }).catch(() => undefined);
          if (reply?.success) {
            current.detection = reply.detection;
            current.postingUrl = reply.postingUrl;
          }
        }
        if (requested === version) setPage(current);
      } catch {
        if (requested === version) setPage(null);
      }
    };
    const onUpdated = (tabId: number, changes: chrome.tabs.TabChangeInfo) => {
      if (tabId === activeId && (changes.url || changes.title || changes.status === 'complete')) void refresh();
    };
    void refresh();
    tabs.onActivated?.addListener(refresh);
    tabs.onUpdated?.addListener(onUpdated);
    return () => {
      version++;
      tabs.onActivated?.removeListener(refresh);
      tabs.onUpdated?.removeListener(onUpdated);
    };
  }, []);

  // Reset pending checks and feedback together when another job becomes active.
  return <ApplicationPopup key={page?.revision ?? 'no-page'} page={page} />;
}

function ApplicationPopup({ page }: { page: Page | null | undefined }) {
  const [match, setMatch] = useState<SubmissionMatch | null>(null);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [run, setRun] = useState<RunStatus | null>(null);
  const available = Boolean(page && canFill(page.url));

  useEffect(() => {
    if (!page || !available) return;
    let revision = 0;
    let expiryTimer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const requested = ++revision;
      clearTimeout(expiryTimer);
      setMatch(null);
      setHistoryFailed(false);
      try {
        const result = await findSubmission(page);
        if (requested !== revision) return;
        setMatch(result);
        const date = result.application?.submittedAt || result.audit?.appliedAt;
        if (result.isDuplicate && date) {
          const remaining = Date.parse(date) + SUBMISSION_RETENTION_MS - Date.now();
          if (Number.isFinite(remaining)) expiryTimer = setTimeout(refresh, Math.min(Math.max(0, remaining), 2_147_000_000));
        }
      } catch {
        if (requested === revision) setHistoryFailed(true);
      }
    };
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && SUBMISSION_REVISION_KEY in changes) void refresh();
    };
    void refresh();
    chrome.storage?.onChanged?.addListener(onChanged);
    return () => {
      ++revision;
      clearTimeout(expiryTimer);
      chrome.storage?.onChanged?.removeListener(onChanged);
    };
  }, [page, available, retry]);

  async function fill() {
    if (!page || !match || match.isDuplicate || run?.kind === 'working') return;
    setRun({ kind: 'working', message: '' });
    try {
      const message = await runAutofill(page.tabId);
      setRun({ kind: 'complete', message });
    } catch (err) {
      setRun({ kind: 'error', message: err instanceof Error ? err.message : 'Open the application form and try again.' });
    }
  }

  const detection = page?.detection;
  const employer = match?.job?.company || match?.audit?.company || detection?.jobPosting?.company;
  const platform = ATS_FINGERPRINTS.find(entry => entry.id === detection?.ats)?.name;
  const title = match?.job?.title || match?.audit?.title || detection?.jobPosting?.title ||
    page?.tabTitle || (page === null ? 'No active page' : 'Current page');
  const subtitle = [employer || page?.url.hostname, platform].filter(Boolean).join(' · ');
  const submittedAt = match?.application?.submittedAt || match?.audit?.appliedAt;
  const record = match?.application ? { applicationId: match.application.id } :
    match?.audit ? { auditId: match.audit.id } : undefined;

  let label = 'Form not detected';
  let tone = 'neutral';
  let note = 'Try autofill, or copy a saved detail into the form.';
  let action = 'Try autofill';
  if (match?.isDuplicate) {
    label = 'Already submitted';
    tone = 'success';
    note = submittedAt ? 'Submitted ' + new Date(submittedAt).toLocaleDateString(undefined, { dateStyle: 'long' }) + '.' : '';
  } else if (page === undefined || (available && !match && !historyFailed)) {
    label = page === undefined ? 'Checking current page…' : 'Checking submission history…';
    note = '';
    action = 'Checking…';
  } else if (!available) {
    label = 'Autofill unavailable';
    note = 'Open a job application, or use Copy from profile below.';
  } else if (historyFailed) {
    label = 'History unavailable';
    tone = 'attention';
    note = 'Odos couldn’t check whether you already submitted this application.';
    action = 'Retry history check';
  } else if (run) {
    note = run.message;
    if (run.kind === 'error') {
      label = 'Fill interrupted';
      tone = 'attention';
      action = 'Try again';
    } else if (run.kind === 'working') {
      label = 'Filling application';
      action = 'Filling…';
    } else {
      label = 'Application checked';
      tone = 'success';
      action = 'Run again';
    }
  } else if (detection?.pageType === 'application') {
    label = 'Application form found';
    tone = 'success';
    note = '';
    action = 'Fill application';
  } else if (detection?.pageType === 'listing') {
    label = 'Job posting found';
    note = 'Open the application form to fill your answers.';
  }

  return <div className="popup">
    <header className="popup-header"><span className="wordmark">Odos</span></header>
    <main className="popup-body">
      <p className="popup-state" data-tone={tone} role="status">{label}</p>
      <h1>{title}</h1>
      {subtitle && <p className="popup-subtitle">{subtitle}</p>}
      <p className="popup-note" id={match?.isDuplicate ? 'submission-marker' : undefined} aria-live="polite">{note}</p>

      {match?.isDuplicate && record ?
        <a className="popup-primary" href={dashboardUrl('applications', record)} target="_blank" rel="noopener">
          View application <ArrowRight aria-hidden="true" />
        </a> :
        (available || page === undefined) && <button type="button" className="popup-primary"
          disabled={(!match && !historyFailed) || match?.isDuplicate || run?.kind === 'working'}
          onClick={historyFailed ? () => setRetry(n => n + 1) : fill}>
          {action} <ArrowRight aria-hidden="true" />
        </button>}
      <ProfileCopy editProfile={() => window.open(dashboardUrl('profile'), '_blank', 'noopener')} />
    </main>
    <footer>
      <a className="popup-dashboard" href={dashboardUrl('applications')} target="_blank" rel="noopener">
        Open dashboard <ArrowUpRight aria-hidden="true" />
      </a>
    </footer>
  </div>;
}
