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
  vi.spyOn(repository, 'listApplications').mockResolvedValue([]);
  vi.spyOn(repository, 'getProfile').mockResolvedValue(profile);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const click = (text: string) => act(async () => {
  const button = Array.from(host.querySelectorAll('button')).find(el => el.textContent === text);
  expect(button).toBeTruthy();
  button!.click();
});

it('copies just the chosen saved detail when detection and autofill are unavailable', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  await act(async () => root.render(createElement(App)));
  expect(host.textContent).toContain('No active page');
  expect(repository.getProfile).not.toHaveBeenCalled();
  await click('Copy from profile');
  expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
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
  await click('Copy value');
  const box = host.querySelector('textarea')!;
  expect(document.activeElement).toBe(box);
  expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe('ada@example.test');
  expect(host.textContent).toContain('keyboard’s copy shortcut');
});
