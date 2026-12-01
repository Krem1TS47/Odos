import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { ApplicationSchema, ApplicationAuditSchema, JobSchema } from '../../extension/src/core/models';
import { repository } from '../../extension/src/core/storage/repository';
import { SUBMISSION_RETENTION_MS } from '../../extension/src/core/submissionRetention';
import { ApplicationsView } from '../../extension/src/dashboard/components/ApplicationsView';
import { App as Popup } from '../../extension/src/popup/App';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('switches both the tracker and applied links between active records and archived history', async () => {
  const jobs = ['Current role', 'Older role'].map(title => JobSchema.parse({
    company: 'Example', title, url: `https://example.com/${encodeURIComponent(title)}`, dedupeKey: title
  }));
  const applications = jobs.map((job, i) => ApplicationSchema.parse({
    jobId: job.id, status: 'submitted', archivedAt: i ? '2026-01-01T00:00:00Z' : undefined
  }));
  vi.spyOn(repository, 'listApplicationAudits').mockResolvedValue(jobs.map((job, i) =>
    ApplicationAuditSchema.parse({ ...job, canonicalUrl: job.url, archivedAt: applications[i].archivedAt })
  ));
  await act(async () => root.render(createElement(ApplicationsView, { jobs, applications, onUpdate: vi.fn() })));
  expect(host.textContent).toContain('Current role');
  expect(host.textContent).not.toContain('Older role');
  expect(host.textContent).toContain('Duplicate applications blocked');
  const switchList = (label: string) => act(() =>
    Array.from(host.querySelectorAll('button')).find(button => button.textContent === label)!.click());
  switchList('Archive');
  expect(host.textContent).toContain('Older role');
  expect(host.textContent).not.toContain('Current role');
  expect(host.textContent).not.toContain('Duplicate applications blocked');
  switchList('Applied links');
  expect(host.textContent).toContain('Older role');
  expect(host.textContent).not.toContain('Current role');
  const history = host.querySelector<HTMLSelectElement>('[aria-label="Applied link history"]')!;
  act(() => {
    history.value = 'active';
    history.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(host.textContent).toContain('Current role');
  expect(host.textContent).not.toContain('Older role');
});

it('reveals and focuses the exact linked attempt among identical roles, including archived and deleted records', async () => {
  const job = JobSchema.parse({ company: 'Example', title: 'Designer', url: 'https://example.test/role', dedupeKey: 'role' });
  const apps = ['earlier/attempt', 'active-attempt'].map((id, index) => ApplicationSchema.parse({
    id, jobId: job.id, status: 'submitted', archivedAt: index ? undefined : '2026-08-01'
  }));
  vi.spyOn(repository, 'listApplicationAudits').mockResolvedValue([]);
  const renderRecord = (applicationId: string, applications = apps) => act(async () =>
    root.render(createElement(ApplicationsView, { jobs: [job], applications, onUpdate: vi.fn(), record: { applicationId } })));
  await renderRecord('earlier/attempt');
  expect(document.activeElement?.id).toBe('open-application-earlier/attempt');
  expect(host.querySelector('[data-application-id="active-attempt"]')).toBeNull();
  expect(document.getElementById('detail-application-earlier/attempt')?.hidden).toBe(false);

  await renderRecord('active-attempt');
  const disclosure = document.getElementById('open-application-active-attempt')!;
  expect(disclosure.getAttribute('aria-expanded')).toBe('true');
  act(() => disclosure.click());
  await renderRecord('active-attempt', [...apps]);
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  await renderRecord('deleted-attempt');
  expect(host.textContent).toContain('This record is no longer available');
  expect(host.querySelector('.record-name[aria-expanded="true"]')).toBeNull();
});

it('loads a linked manual audit by its own ID before displaying the archived link details', async () => {
  const audit = ApplicationAuditSchema.parse({
    id: 'applied/details', company: 'Example', title: 'Designer', source: 'manual',
    url: 'https://example.test/role', canonicalUrl: 'https://example.test/role', archivedAt: '2026-08-01'
  });
  let finish!: (records: typeof audit[]) => void;
  vi.spyOn(repository, 'listApplicationAudits').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => root.render(createElement(ApplicationsView, {
    jobs: [], applications: [], onUpdate: vi.fn(), record: { auditId: audit.id }
  })));
  expect(host.textContent).toContain('Loading applied links');
  expect(host.textContent).not.toContain('no longer available');
  await act(async () => finish([audit, { ...audit, id: 'same-title', archivedAt: undefined }]));
  expect(document.activeElement?.id).toBe('open-audit-applied/details');
  expect(host.querySelector<HTMLSelectElement>('[aria-label="Applied link history"]')?.value).toBe('archive');
  expect(host.querySelector('[data-audit-id="same-title"]')).toBeNull();
  expect(document.getElementById('detail-audit-applied/details')?.textContent).toContain('example.test');
});

it.each(['tracker', 'manual link'])('refreshes an open dashboard when a %s submission reaches 90 days', async source => {
  vi.useFakeTimers();
  const now = Date.parse('2026-11-30T12:00:00Z');
  vi.setSystemTime(now);
  const submittedAt = new Date(now - SUBMISSION_RETENTION_MS + 1000).toISOString();
  const app = ApplicationSchema.parse({ jobId: 'fixture', status: 'submitted', submittedAt });
  const audit = ApplicationAuditSchema.parse({
    company: 'Example', title: 'Support', url: 'https://example.com/job/1', canonicalUrl: 'https://example.com/job/1',
    source: 'manual', appliedAt: submittedAt
  });
  vi.spyOn(repository, 'listApplicationAudits').mockResolvedValue(source === 'manual link' ? [audit] : []);
  const refresh = vi.fn();
  await act(async () => root.render(createElement(ApplicationsView, {
    jobs: [], applications: source === 'tracker' ? [app] : [], onUpdate: refresh
  })));
  act(() => vi.advanceTimersByTime(999));
  expect(refresh).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it.each([true, false])('only offers autofill after checking the job and links a duplicate to its exact record (duplicate = %s)', async isDuplicate => {
  const url = 'https://example.com/jobs/engineering';
  vi.spyOn(chrome.tabs, 'query').mockResolvedValue([{ id: 1, url } as chrome.tabs.Tab]);
  vi.spyOn(chrome.tabs, 'sendMessage').mockResolvedValue({ success: true, detection: { pageType: 'application' } });
  const application = ApplicationSchema.parse({ jobId: 'job-id', id: 'submission-042', status: 'submitted', submittedAt: new Date().toISOString() });
  let complete!: (result: { isDuplicate: boolean; application?: typeof application }) => void;
  const check = vi.spyOn(repository, 'checkDuplicateApplication').mockImplementation(() =>
    new Promise(resolve => { complete = resolve; }));
  await act(async () => root.render(createElement(Popup)));
  expect(check).toHaveBeenCalledWith(expect.objectContaining({ url }));
  expect(host.querySelector<HTMLButtonElement>('button.popup-primary')?.disabled).toBe(true);
  await act(async () => complete({ isDuplicate, application: isDuplicate ? application : undefined }));
  const prefill = host.querySelector<HTMLButtonElement>('button.popup-primary');
  if (isDuplicate) {
    expect(prefill).toBeNull();
    const link = host.querySelector<HTMLAnchorElement>('a.popup-primary')!;
    expect(link.textContent?.trim()).toBe('View application');
    expect(new URL(link.href).searchParams.get('applicationId')).toBe(application.id);
  } else {
    expect(prefill?.textContent?.trim()).toBe('Fill application');
    expect(prefill?.disabled).toBe(false);
  }
  expect(host.querySelector('[role="status"]')?.textContent?.includes('Already submitted') ?? false).toBe(isDuplicate);
});
