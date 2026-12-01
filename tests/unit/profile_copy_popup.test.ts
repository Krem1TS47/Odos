import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProfileSchema } from '../../extension/src/core/models';
import { repository } from '../../extension/src/core/storage/repository';
import { App } from '../../extension/src/popup/App';

let root: Root;
let host: HTMLElement;
const profile = ProfileSchema.parse({ contact: { email: 'ada@example.test' },
  experience: [{ company: 'Local Company', title: 'Analyst' }] });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  vi.spyOn(repository, 'getProfile').mockResolvedValue(profile);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const click = (text: string) => act(async () => {
  const button = Array.from(host.querySelectorAll('button, summary')).find(el => el.textContent?.trim() === text);
  expect(button).toBeTruthy();
  (button as HTMLElement).click();
});

it('copies just the chosen saved detail when detection and autofill are unavailable', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  await act(async () => root.render(createElement(App)));
  expect(host.textContent).toContain('No active page');
  expect(repository.getProfile).not.toHaveBeenCalled();
  await click('Copy from profile');
  expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  await click('Browse all profile details');
  const select = host.querySelector('select')!;
  const title = Array.from(select.options).find(option => option.text === 'Job title')!;
  expect(title.parentElement?.getAttribute('label')).toContain('Local Company');
  await act(async () => { select.value = title.value; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(host.querySelector('textarea')?.value).toBe('Analyst');
  expect(writeText).not.toHaveBeenCalled();
  await click('Copy value');
  expect(writeText.mock.calls).toEqual([['Analyst']]);
  expect(host.textContent).toContain('Copied Job title.');
});

it('selects the text for keyboard copying if browser clipboard access is denied', async () => {
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: {
    writeText: vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError'))
  } }));
  await act(async () => root.render(createElement(App)));
  await click('Copy from profile');
  await click('Browse all profile details');
  await click('Copy value');
  const box = host.querySelector('textarea')!;
  expect(document.activeElement).toBe(box);
  expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe('ada@example.test');
  expect(host.textContent).toContain('keyboard’s copy shortcut');
});

it('copies a common contact detail in one click from the disclosure', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  await act(async () => root.render(createElement(App)));
  await click('Copy from profile');
  expect(host.querySelector('details')?.open).toBe(false);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copy Email"]')!.click());
  expect(writeText.mock.calls).toEqual([['ada@example.test']]);
});

it('uses the posting frame, employer, and role to find a submitted record on a shared URL', async () => {
  const embedUrl = 'https://jobs.example.test/apply', tabUrl = 'https://careers.example.test/openings';
  const check = vi.spyOn(repository, 'checkDuplicateApplication').mockResolvedValue({
    isDuplicate: true,
    audit: { id: 'manual/role 2', title: 'Designer', company: 'Northline', appliedAt: new Date().toISOString(),
      source: 'manual', url: embedUrl, canonicalUrl: embedUrl, notes: '' }
  });
  vi.spyOn(chrome.tabs, 'query').mockResolvedValue([{ id: 12, url: tabUrl } as chrome.tabs.Tab]);
  vi.spyOn(chrome.tabs, 'sendMessage').mockResolvedValue({
    success: true, postingUrl: embedUrl, detection: { ats: 'greenhouse', pageType: 'application',
      jobPosting: { title: 'Designer', company: 'Northline' } }
  });
  await act(async () => root.render(createElement(App)));
  expect(check).toHaveBeenCalledWith({ url: embedUrl, title: 'Designer', company: 'Northline' });
  const link = host.querySelector<HTMLAnchorElement>('.popup-primary')!;
  expect(link.textContent?.trim()).toBe('View application');
  expect(new URL(link.href).searchParams.get('auditId')).toBe('manual/role 2');
  expect(new URL(link.href).hash).toBe('#applications');
});

it('recovers from a missing content script on a custom careers page', async () => {
  vi.spyOn(repository, 'checkDuplicateApplication').mockResolvedValue({ isDuplicate: false });
  vi.spyOn(chrome.tabs, 'query').mockResolvedValue([{ id: 21, url: 'https://careers.example.test/opening' } as chrome.tabs.Tab]);
  const send = vi.spyOn(chrome.tabs, 'sendMessage')
    .mockRejectedValueOnce(new Error('No detection listener'))
    .mockRejectedValueOnce(new Error('No fill listener'))
    .mockResolvedValueOnce({ success: true, status: 'Review your answers on the form.' });
  const inject = vi.spyOn(chrome.runtime, 'sendMessage').mockResolvedValue({ success: true });
  await act(async () => root.render(createElement(App)));
  await click('Try autofill');
  expect(inject).toHaveBeenCalledWith({ type: 'INJECT_CONTENT_SCRIPT', tabId: 21 });
  expect(send).toHaveBeenNthCalledWith(2, 21, { type: 'RUN_ODOS' });
  expect(send).toHaveBeenNthCalledWith(3, 21, { type: 'RUN_ODOS' });
  expect(host.textContent).toContain('Review your answers on the form.');
});

it('keeps the newer submission when an older history check finishes last', async () => {
  const url = 'https://careers.example.test/jobs/1';
  let changed!: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
  vi.stubGlobal('chrome', { ...chrome, storage: { ...chrome.storage, onChanged: {
    addListener: (listener: typeof changed) => { changed = listener; }, removeListener: vi.fn()
  } } });
  vi.spyOn(chrome.tabs, 'query').mockResolvedValue([{ id: 7, url } as chrome.tabs.Tab]);
  vi.spyOn(chrome.tabs, 'sendMessage').mockResolvedValue({ success: true, detection: { pageType: 'application' } });
  let finishFirst!: (result: { isDuplicate: boolean }) => void;
  vi.spyOn(repository, 'checkDuplicateApplication').mockImplementationOnce(() =>
    new Promise(resolve => { finishFirst = resolve; })).mockResolvedValue({
      isDuplicate: true,
      audit: { id: 'latest-link', company: 'Acme', title: 'Analyst', source: 'manual', notes: '',
        appliedAt: new Date().toISOString(), url, canonicalUrl: url }
    });
  await act(async () => root.render(createElement(App)));
  await act(async () => changed({ odos_submission_revision: { newValue: 'updated' } }, 'local'));
  await act(async () => finishFirst({ isDuplicate: false }));
  expect(host.querySelector('button.popup-primary')).toBeNull();
  expect(new URL(host.querySelector<HTMLAnchorElement>('a.popup-primary')!.href).searchParams.get('auditId')).toBe('latest-link');
});
