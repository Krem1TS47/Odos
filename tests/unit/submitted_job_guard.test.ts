import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installSubmittedJobGuard } from '../../extension/src/content/submittedJobGuard';
import { SUBMISSION_RETENTION_MS, SUBMISSION_REVISION_KEY } from '../../extension/src/core/submissionRetention';

const marker = () => document.querySelector('#odos-submitted-marker');
const byId = (id: string) => document.getElementById(id)!;
const eventOptions = { bubbles: true, cancelable: true };
const today = () => new Date().toISOString();

describe('submitted job guard', () => {
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    history.replaceState(null, '', '/jobs/100');
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    document.body.replaceChildren();
    history.replaceState(null, '', '/');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows one accessible marker and stops clicks, keyboard activation and native application submits', async () => {
    document.body.innerHTML = `
      <a href="/jobs/100/apply"><span id="start">Apply now</span></a>
      <form id="application"><button id="finish">Submit application</button></form>`;
    const onBlocked = vi.fn();
    dispose = installSubmittedJobGuard(async () => today(), onBlocked);
    await vi.waitFor(() => expect(marker()?.textContent).toMatch(/already submitted/i));
    expect(marker()?.getAttribute('role')).toBe('status');
    expect(onBlocked).toHaveBeenCalled();
    expect(byId('start').parentElement?.getAttribute('aria-disabled')).toBe('true');
    expect(byId('finish').getAttribute('aria-disabled')).toBe('true');

    const applicationHandler = vi.fn();
    const button = byId('finish');
    button.addEventListener('keydown', applicationHandler);
    for (const key of ['Enter', ' ']) {
      expect(button.dispatchEvent(new KeyboardEvent('keydown', { ...eventOptions, key }))).toBe(false);
    }
    expect(applicationHandler).not.toHaveBeenCalled();
    expect(button.dispatchEvent(new KeyboardEvent('keydown', { ...eventOptions, key: 'Tab' }))).toBe(true);
    expect(applicationHandler).toHaveBeenCalledOnce();
    for (const type of ['click', 'auxclick']) {
      expect(byId('start').dispatchEvent(new MouseEvent(type, eventOptions))).toBe(false);
    }
    byId('application').addEventListener('submit', applicationHandler);
    expect(byId('application').dispatchEvent(new Event('submit', eventOptions))).toBe(false);
    expect(applicationHandler).toHaveBeenCalledOnce();
    expect(document.querySelectorAll('#odos-submitted-marker')).toHaveLength(1);
  });

  it('leaves unrelated forms and links to other postings available, including query and external links', async () => {
    history.replaceState(null, '', '/jobs?jobId=100');
    document.body.innerHTML = `
      <form id="newsletter"><input type="email"><button id="subscribe">Submit</button></form>
      <a id="otherPath" href="/jobs/200/apply">Apply now</a>
      <a id="otherQuery" href="/jobs?jobId=200">Apply now</a>
      <a id="otherEmployer" href="https://elsewhere.example/jobs/100/apply">Apply now</a>
      <a id="otherFragment" href="/#/jobs/200/apply">Apply now</a>`;
    dispose = installSubmittedJobGuard(async () => today());
    await vi.waitFor(() => expect(marker()).not.toBeNull());
    expect(byId('newsletter').dispatchEvent(new Event('submit', eventOptions))).toBe(true);
    for (const id of ['subscribe', 'otherPath', 'otherQuery', 'otherEmployer', 'otherFragment']) {
      expect(byId(id).getAttribute('aria-disabled'), id).toBeNull();
      expect(byId(id).dispatchEvent(new KeyboardEvent('keydown', { ...eventOptions, key: 'Enter' })), id).toBe(true);
    }
  });

  it('allows an application with no submitted record', async () => {
    document.body.innerHTML = '<form id="application"><button id="start" type="button">Apply now</button></form>';
    const lookup = vi.fn(async () => null);
    dispose = installSubmittedJobGuard(lookup);
    await Promise.resolve();
    expect(lookup).toHaveBeenCalledWith(location.href);
    expect(marker()).toBeNull();
    expect(byId('start').getAttribute('aria-disabled')).toBeNull();
    expect(byId('start').dispatchEvent(new MouseEvent('click', eventOptions))).toBe(true);
    expect(byId('application').dispatchEvent(new Event('submit', eventOptions))).toBe(true);
  });

  it('discards a late submitted result after the tab navigates to a different job', async () => {
    let resolveFirst!: (value: string) => void;
    const lookup = vi.fn(async (url: string) => url.endsWith('/100')
      ? new Promise<string>(resolve => { resolveFirst = resolve; })
      : null);
    document.body.innerHTML = '<button id="action">Apply now</button>';
    dispose = installSubmittedJobGuard(lookup);
    history.pushState(null, '', '/jobs/200');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledWith(location.href));
    resolveFirst(today());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(marker()).toBeNull();
    expect(byId('action').dispatchEvent(new MouseEvent('click', eventOptions))).toBe(true);
  });

  it('guards controls added after lookup and restores them on cleanup', async () => {
    dispose = installSubmittedJobGuard(async () => today());
    await vi.waitFor(() => expect(marker()).not.toBeNull());
    document.body.insertAdjacentHTML('beforeend', '<button id="apply" aria-disabled="false">Apply now</button>');
    expect(byId('apply').dispatchEvent(new MouseEvent('click', eventOptions))).toBe(false);
    await vi.waitFor(() => expect(byId('apply').getAttribute('aria-disabled')).toBe('true'));
    dispose();
    dispose = undefined;
    expect(marker()).toBeNull();
    expect(byId('apply').getAttribute('aria-disabled')).toBe('false');
    expect(byId('apply').dispatchEvent(new MouseEvent('click', eventOptions))).toBe(true);
  });

  it('updates the open tab when another tab records a submission, then clears the marker on navigation', async () => {
    const change = { addListener: vi.fn(), removeListener: vi.fn() };
    vi.stubGlobal('chrome', { ...chrome, storage: { ...chrome.storage, onChanged: change } });
    let submitted = false;
    const lookup = vi.fn(async (url: string) => submitted && url.endsWith('/100') ? today() : null);
    document.body.innerHTML = '<button id="apply">Apply now</button>';
    dispose = installSubmittedJobGuard(lookup);
    await Promise.resolve();
    expect(marker()).toBeNull();
    submitted = true;
    const [notifyChange] = change.addListener.mock.calls[0];
    notifyChange({ [SUBMISSION_REVISION_KEY]: { newValue: 1 } }, 'local');
    await vi.waitFor(() => expect(marker()).not.toBeNull());
    history.pushState(null, '', '/jobs/200');
    document.body.appendChild(document.createElement('main'));
    await vi.waitFor(() => expect(marker()).toBeNull());
    expect(lookup).toHaveBeenLastCalledWith(location.href);
    expect(byId('apply').getAttribute('aria-disabled')).toBeNull();
    expect(byId('apply').dispatchEvent(new MouseEvent('click', eventOptions))).toBe(true);
    dispose();
    dispose = undefined;
    expect(change.removeListener).toHaveBeenCalledWith(notifyChange);
  });

  it('removes the marker and reenables applying when the submission reaches 90 days in an open tab', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-01T00:00:00Z'));
    const almostExpired = new Date(Date.now() - SUBMISSION_RETENTION_MS + 2000).toISOString();
    document.body.innerHTML = '<button id="apply">Apply now</button>';
    dispose = installSubmittedJobGuard(async () => almostExpired);
    await vi.advanceTimersByTimeAsync(0);
    expect(marker()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1999);
    expect(byId('apply').dispatchEvent(new MouseEvent('click', eventOptions))).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(marker()).toBeNull();
    expect(byId('apply').getAttribute('aria-disabled')).toBeNull();
    expect(byId('apply').dispatchEvent(new MouseEvent('click', eventOptions))).toBe(true);
  });
});
