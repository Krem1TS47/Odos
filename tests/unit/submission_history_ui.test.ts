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
  expect(host.querySelector('[aria-label="Duplicate applications blocked"]')).toBeTruthy();
  const history = host.querySelector<HTMLSelectElement>('[aria-label="Application history"]')!;
  const selectHistory = (value: string) => act(() => {
    history.value = value;
    history.dispatchEvent(new Event('change', { bubbles: true }));
  });
  selectHistory('archived');
  expect(host.textContent).toContain('Older role');
  expect(host.textContent).not.toContain('Current role');
  expect(host.querySelector('[aria-label="Duplicate applications blocked"]')).toBeNull();
  act(() => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Audit Log'))!.click());
  expect(host.textContent).toContain('Older role');
  expect(host.textContent).not.toContain('Current role');
  selectHistory('active');
  expect(host.textContent).toContain('Current role');
  expect(host.textContent).not.toContain('Older role');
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

it.each([true, false])('only enables the popup action after a clear submission check (duplicate = %s)', async isDuplicate => {
  const url = 'https://example.com/jobs/engineering';
  vi.stubGlobal('chrome', {
    ...chrome,
    tabs: { ...chrome.tabs, query: (_query: unknown, callback: Function) => callback([{ id: 1, url }]) }
  });
  vi.spyOn(repository, 'listApplications').mockResolvedValue([]);
  let complete!: (result: { isDuplicate: boolean }) => void;
  const check = vi.spyOn(repository, 'checkDuplicateApplication').mockImplementation(() =>
    new Promise(resolve => { complete = resolve; }));
  await act(async () => root.render(createElement(Popup)));
  expect(check).toHaveBeenCalledWith({ url });
  const prefill = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Prefill Application'))!;
  expect(prefill.disabled).toBe(true);
  await act(async () => complete({ isDuplicate }));
  expect(prefill.disabled).toBe(isDuplicate);
  expect(host.querySelector('[role="status"]')?.textContent?.includes('Already submitted') ?? false).toBe(isDuplicate);
});
