import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ReviewPanelController } from '../../extension/src/content/ui/panel';
import type { FormField } from '../../extension/src/content/adapters/types';
import type { Proposal } from '../../extension/src/content/proposal';

const field = (label: string, extra: Partial<FormField> = {}): FormField => {
  const element = document.createElement(extra.type === 'select' ? 'select' : 'input');
  document.body.appendChild(element);
  return { id: label, name: label, label, type: 'text', element, required: true, ...extra };
};
const one = (f: FormField, value: string | null, source: Proposal['sources'][0] = value ? 'profile' : undefined, kind: Proposal['kind'] = 'answer'): Proposal =>
  ({ fields: [f], values: [value], sources: [source], kind });

/** jsdom cannot make a trusted event, so the panel's check is stubbed where a real press is meant. */
const open = (trusted = true) => {
  const panel = new ReviewPanelController({ job: {}, filledFields: [], emptyFields: [], onConfirmSubmitted: vi.fn() });
  if (trusted) vi.spyOn(panel as any, 'trusted').mockReturnValue(true);
  panel.render();
  const shadow = (panel as any).shadow as ShadowRoot;
  const press = (action: string) => shadow.querySelector<HTMLElement>(`[data-card="${action}"]`)!.click();
  const key = (target: Element, init: KeyboardEventInit) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  const type = (value: string) => {
    const control = shadow.querySelector<HTMLInputElement>('.card-line input:not([data-remember]), .card-line select, .card-line textarea')!;
    control.value = value;
    control.dispatchEvent(new Event('input', { bubbles: true }));
    return control;
  };
  return { panel, shadow, press, key, type };
};
const settled = async (promise: Promise<unknown>) => {
  let done = false;
  promise.then(() => { done = true; });
  await Promise.resolve();
  await Promise.resolve();
  return done;
};

describe('Review panel: proposal card (interactive fill)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the question, the proposed value and where it came from; Approve returns the proposal unchanged', async () => {
    const { panel, shadow, press } = open();
    shadow.getElementById('btn-toggle-expand')!.click();
    const decision = panel.propose(one(field('City'), 'Toronto'));
    // A card blocks the run, so it reopens a minimized panel and replaces the review.
    expect(shadow.getElementById('panel-content')!.hidden).toBe(false);
    expect(shadow.querySelector('.field-list')).toBeNull();
    expect(shadow.querySelector('.question-kind')!.textContent).toBe('Question 1 · Required');
    expect(shadow.getElementById('review-heading')!.textContent).toBe('City');
    expect(shadow.querySelector<HTMLInputElement>('.card-line input')!.value).toBe('Toronto');
    expect(shadow.querySelector('.field-meta')!.textContent).toBe('From your profile');
    expect(shadow.querySelector<HTMLElement>('.card-remember')!.hidden).toBe(true);
    expect(shadow.activeElement?.textContent).toBe('Approve');
    expect(shadow.querySelector<HTMLElement>('.odos-character')!.dataset.state).toBe('asking');

    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['Toronto'], remember: [false] });
    expect(shadow.querySelector('[data-card]')).toBeNull();

    const next = panel.propose(one(field('Country'), 'Canada'));
    expect(shadow.querySelector('.question-kind')!.textContent).toContain('Question 2');
    press('skip');
    expect(await next).toEqual({ action: 'skip' });
  });

  it('an edited value is returned as typed, and "Remember this answer" appears only once it is changed', async () => {
    const { panel, shadow, press, type } = open();
    const decision = panel.propose(one(field('City'), 'Toronto'));
    type('Ottawa');
    const remember = shadow.querySelector<HTMLInputElement>('[data-remember]')!;
    expect(remember.parentElement!.hidden).toBe(false);
    remember.checked = true;
    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['Ottawa'], remember: [true] });
  });

  it('a question with no saved answer opens with an empty box in focus; an empty approval is a skip', async () => {
    const { panel, shadow, press, type } = open();
    let decision = panel.propose(one(field('Favourite compiler', { required: false }), null));
    expect(shadow.querySelector('.question-kind')!.textContent).toBe('Question 1 · Optional');
    expect(shadow.querySelector('.field-meta')!.textContent).toBe('Odos has no saved answer for this.');
    expect(shadow.querySelector('[data-card="approve"]')!.textContent).toBe('Fill');
    expect(shadow.activeElement?.tagName).toBe('INPUT');
    type('rustc');
    expect(shadow.querySelector<HTMLElement>('.card-remember')!.hidden).toBe(false);
    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['rustc'], remember: [false] });

    decision = panel.propose(one(field('Favourite linker'), null));
    press('approve');
    expect(await decision).toEqual({ action: 'skip' });
  });

  it('shows the form\'s real choices; a proposal that is not one of them selects nothing and is still what Approve returns', async () => {
    const { panel, shadow, press, type } = open();
    const options = ['Canada', 'United States of America', '<b>Other</b>'];
    let decision = panel.propose(one(field('Country', { type: 'select', options }), 'canada'));
    let select = shadow.querySelector<HTMLSelectElement>('.card-line select')!;
    expect(select.value).toBe('Canada');
    expect(select.querySelector('b')).toBeNull();
    press('approve');
    expect(await decision).toMatchObject({ action: 'fill', values: ['canada'] });

    decision = panel.propose(one(field('Country', { type: 'select', options }), 'United States'));
    select = shadow.querySelector<HTMLSelectElement>('.card-line select')!;
    expect(select.value).toBe('');
    expect(select.selectedOptions[0].textContent).toBe('Closest choice to “United States”');
    press('approve');
    expect(await decision).toMatchObject({ action: 'fill', values: ['United States'] });

    decision = panel.propose(one(field('Country', { type: 'select', options }), 'United States'));
    type('Canada');
    press('approve');
    expect(await decision).toMatchObject({ action: 'fill', values: ['Canada'] });
  });

  it('a file card names the document and offers Attach or Skip', async () => {
    const { panel, shadow, press } = open();
    const decision = panel.propose(one(field('Résumé', { type: 'file' }), 'Ada_Lovelace.pdf', undefined, 'file'));
    expect(shadow.getElementById('review-heading')!.textContent).toBe('Attach: Résumé');
    expect(shadow.querySelector('.card-value')!.textContent).toBe('Ada_Lovelace.pdf');
    expect(shadow.querySelector('.card-line input, .card-remember')).toBeNull();
    expect(shadow.querySelector('[data-card="approve"]')!.textContent).toBe('Attach');
    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['Ada_Lovelace.pdf'], remember: [false] });
  });

  it('stays on screen, with what was typed and where focus is, through status and review updates', async () => {
    const { panel, shadow, type, press } = open();
    const decision = panel.propose(one(field('City'), 'Toronto'));
    const control = type('Otta');
    control.focus();
    panel.setStatus({ pageNumber: 1, title: '', message: 'Filling…', working: true });
    panel.refreshReview([], [field('Other')], { pageNumber: 1, title: '', message: '' });
    panel.update({ job: {}, filledFields: [], emptyFields: [], onConfirmSubmitted: vi.fn() });
    expect(shadow.querySelector<HTMLInputElement>('.card-line input')).toBe(control);
    expect(control.value).toBe('Otta');
    expect(shadow.activeElement).toBe(control);
    expect(shadow.querySelector('.question-kind')!.textContent).toContain('Question 1');
    press('approve');
    expect(await decision).toMatchObject({ values: ['Otta'] });
  });

  it('a second card or question while one waits is an error, and does not answer the first', async () => {
    const { panel, press } = open();
    const decision = panel.propose(one(field('City'), 'Toronto'));
    expect(() => panel.propose(one(field('Country'), 'Canada'))).toThrow(/still waiting/);
    expect(() => panel.ask({ title: 'Which details?', choices: [{ id: 'a', label: 'A' }] })).toThrow(/still waiting/);
    expect(await settled(decision)).toBe(false);
    press('approve');
    expect(await decision).toMatchObject({ action: 'fill', values: ['Toronto'] });

    const answer = panel.ask({ title: 'Which details?', choices: [{ id: 'a', label: 'A' }] });
    expect(() => panel.propose(one(field('Country'), 'Canada'))).toThrow(/still waiting/);
    panel.destroy();
    expect(await answer).toBeNull();
  });

  it('Enter approves and Escape skips inside the panel, and neither key reaches the page', async () => {
    const { panel, shadow, key, type } = open();
    const seen = vi.fn();
    document.addEventListener('keydown', seen);
    let decision = panel.propose(one(field('City'), 'Toronto'));
    const control = type('Ottawa');
    expect(key(control, { key: 'Enter' })).toBe(false);
    expect(await decision).toMatchObject({ action: 'fill', values: ['Ottawa'] });

    decision = panel.propose(one(field('Country'), 'Canada'));
    key(shadow.querySelector('.card-line input')!, { key: 'Escape' });
    expect(await decision).toEqual({ action: 'skip' });
    expect(seen).not.toHaveBeenCalled();
    document.removeEventListener('keydown', seen);
  });

  it('Enter in a long answer is a new line, and Enter on Skip is not an approval', async () => {
    const { panel, shadow, key } = open();
    const decision = panel.propose(one(field('Why us?', { type: 'textarea' }), 'Because.'));
    key(shadow.querySelector('.card-line textarea')!, { key: 'Enter' });
    key(shadow.querySelector('[data-card="skip"]')!, { key: 'Enter' });
    expect(await settled(decision)).toBe(false);
    panel.destroy();
  });

  it('E3: fabricated clicks and keys do nothing', async () => {
    const { panel, shadow, press, key } = open(false);
    const decision = panel.propose(one(field('City'), 'Toronto'));
    press('approve');
    press('skip');
    key(shadow.querySelector('.card-line input')!, { key: 'Enter' });
    key(shadow.querySelector('.card-line input')!, { key: 'Escape' });
    expect(await settled(decision)).toBe(false);
    expect(shadow.querySelector('[data-card="approve"]')).not.toBeNull();
    panel.destroy();
  });

  it('E3: a held key and a double click decide one card, not the next', async () => {
    const { panel, shadow, key, press } = open();
    const first = panel.propose(one(field('City'), 'Toronto'));
    const input = shadow.querySelector('.card-line input')!;
    key(input, { key: 'Enter', repeat: true });
    expect(await settled(first)).toBe(false);
    const approve = shadow.querySelector<HTMLElement>('[data-card="approve"]')!;
    approve.click();
    approve.click();
    expect(await first).toMatchObject({ action: 'fill' });

    const second = panel.propose(one(field('Country'), 'Canada'));
    key(shadow.querySelector('.card-line input')!, { key: 'Enter', repeat: true });
    approve.click();
    expect(await settled(second)).toBe(false);
    press('skip');
    expect(await second).toEqual({ action: 'skip' });
  });

  it('closing the panel while a card waits cancels the run', async () => {
    const onClose = vi.fn();
    const panel = new ReviewPanelController({ job: {}, filledFields: [], emptyFields: [], onConfirmSubmitted: vi.fn(), onClose });
    panel.render();
    const decision = panel.propose(one(field('City'), 'Toronto'));
    ((panel as any).shadow as ShadowRoot).getElementById('btn-close-panel')!.click();
    expect(await decision).toEqual({ action: 'cancel' });
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.getElementById('odos-review-panel-host')).toBeNull();
  });

  it('a custom dropdown is not edited in the card: "choose on the page" waits for the pick on the form', async () => {
    vi.useFakeTimers();
    const { panel, shadow, press } = open();
    let picked = '';
    const dropdown = field('Country', { type: 'combobox', committedControl: { read: () => picked } as any });
    const focus = vi.spyOn(dropdown.element, 'focus');
    const decision = panel.propose(one(dropdown, 'Canada'));
    expect(shadow.querySelector('.card-line input, .card-line select')).toBeNull();
    expect(shadow.querySelector('.card-value')!.textContent).toBe('Canada');
    expect(shadow.querySelector('[data-card="pick"]')!.textContent).toBe('Choose a different one on the page');

    press('pick');
    expect(shadow.querySelector('[role="status"]:not([hidden])')!.textContent).toContain('Choose your answer on the page');
    expect(shadow.querySelector('[data-card="approve"], [data-card="pick"]')).toBeNull();
    vi.advanceTimersByTime(600);
    expect(await settled(decision)).toBe(false);

    picked = 'United States';
    vi.advanceTimersByTime(300);
    // The engine re-reads the field after any decision and keeps what is now on the form.
    expect(await decision).toEqual({ action: 'skip' });
    expect(focus).not.toHaveBeenCalled();

    const empty = panel.propose(one(field('Province', { type: 'combobox' }), null));
    expect(shadow.querySelector('[data-card="approve"]')).toBeNull();
    expect(shadow.querySelector('[data-card="pick"]')!.textContent).toBe('Choose on the page');
    press('skip');
    expect(await empty).toEqual({ action: 'skip' });
  });

  it('brings the question into view without focusing it, and leaves focus alone when asked to', async () => {
    const { panel, shadow, press } = open();
    const city = field('City');
    city.element.scrollIntoView = vi.fn();
    const focus = vi.spyOn(city.element, 'focus');
    city.element.focus();
    focus.mockClear();
    const decision = panel.propose(one(city, 'Toronto'), { focus: false });
    expect(city.element.scrollIntoView).toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
    expect(shadow.activeElement).toBeNull();
    expect(document.activeElement).toBe(city.element);
    press('approve');
    await decision;
  });

  it('E1: a failure is shown on the card that is waiting, or on the next one, and escapes its text', async () => {
    const { panel, shadow, press } = open();
    const first = panel.propose(one(field('City'), 'Toronto'));
    expect(shadow.querySelector<HTMLElement>('.card-notice')!.hidden).toBe(true);
    press('approve');
    await first;
    panel.notify('Couldn’t save this answer <img>');
    const second = panel.propose(one(field('Country'), 'Canada'));
    const notice = shadow.querySelector<HTMLElement>('.card-notice')!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toBe('Couldn’t save this answer <img>');
    expect(notice.querySelector('img')).toBeNull();
    press('approve');
    await second;
    const third = panel.propose(one(field('Postal code'), 'M5V'));
    expect(shadow.querySelector<HTMLElement>('.card-notice')!.hidden).toBe(true);
    press('skip');
    await third;
  });

  it('escapes labels and values from the page', async () => {
    const { panel, shadow, press } = open();
    const decision = panel.propose(one(field('<img src=x onerror=alert(1)>City'), '"><script>x</script>'));
    expect(shadow.querySelector('.proposal-card img, .proposal-card script')).toBeNull();
    expect(shadow.querySelector<HTMLInputElement>('.card-line input')!.value).toBe('"><script>x</script>');
    press('approve');
    expect(await decision).toMatchObject({ values: ['"><script>x</script>'] });
  });
});
