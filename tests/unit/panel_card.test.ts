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
  const buttons = () => Array.from(shadow.querySelectorAll('.card-actions [data-card]'), b => b.textContent);
  const mode = () => shadow.querySelector<HTMLElement>('.proposal-card')!.dataset.mode;
  /** Types into the card's editor, which is on screen only after Edit (or when Odos had no answer). */
  const type = (value: string) => {
    const control = shadow.querySelector<HTMLInputElement>('.card-line input, .card-line select, .card-line textarea')!;
    control.value = value;
    control.dispatchEvent(new Event('input', { bubbles: true }));
    return control;
  };
  return { panel, shadow, press, key, type, buttons, mode };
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

  it('shows the question, the answer Odos would enter and where it came from, then Approve, Edit or Skip', async () => {
    const { panel, shadow, press, buttons, mode } = open();
    shadow.getElementById('btn-toggle-expand')!.click();
    const decision = panel.propose(one(field('City'), 'Toronto'));
    // A card blocks the run, so it reopens a minimized panel and replaces the review.
    expect(shadow.getElementById('panel-content')!.hidden).toBe(false);
    expect(shadow.querySelector('.field-list')).toBeNull();
    expect(shadow.querySelector('.question-kind')!.textContent).toBe('Question 1 · Required');
    expect(shadow.getElementById('review-heading')!.textContent).toBe('City');
    // The answer is shown, not an editor: nothing can be changed by accident.
    expect(shadow.querySelector('.card-value')!.textContent).toBe('Toronto');
    expect(shadow.querySelector('.card-line input, .card-line select, .card-line textarea')).toBeNull();
    expect(mode()).toBe('read');
    expect(buttons()).toEqual(['Approve', 'Edit', 'Skip']);
    expect(shadow.querySelector('.field-meta')!.textContent).toBe('From your profile');
    expect(shadow.activeElement?.textContent).toBe('Approve');
    expect(shadow.querySelector<HTMLElement>('.odos-character')!.dataset.state).toBe('asking');

    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['Toronto'] });
    expect(shadow.querySelector('[data-card]')).toBeNull();

    const next = panel.propose(one(field('Country'), 'Canada'));
    expect(shadow.querySelector('.question-kind')!.textContent).toContain('Question 2');
    press('skip');
    expect(await next).toEqual({ action: 'skip' });
  });

  it('Edit opens an editor holding the answer; Cancel edit puts the answer back; an edited value is returned as typed', async () => {
    const { panel, shadow, press, type, buttons, mode } = open();
    const decision = panel.propose(one(field('City'), 'Toronto'));
    press('edit');
    expect(mode()).toBe('edit');
    const input = shadow.querySelector<HTMLInputElement>('.card-line input')!;
    expect([input.type, input.value]).toEqual(['text', 'Toronto']);
    expect(shadow.activeElement).toBe(input);
    expect(shadow.querySelector('.card-value')).toBeNull();
    expect(buttons()).toEqual(['Use this answer', 'Skip']);

    type('Ottawa');
    press('back');
    expect(mode()).toBe('read');
    expect(shadow.querySelector('.card-value')!.textContent).toBe('Toronto');
    expect(shadow.activeElement?.textContent).toBe('Approve');

    press('edit');
    type('Ottawa');
    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['Ottawa'] });
  });

  it('an untouched editor approves the proposal exactly as Odos had it', async () => {
    const { panel, press } = open();
    const decision = panel.propose(one(field('City'), '  Toronto '));
    press('edit');
    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['  Toronto '] });
  });

  it('the editor matches the kind of question: choices, tick boxes, dropdown, long answer, date, typed line', async () => {
    const { panel, shadow, press, mode } = open();
    const line = () => shadow.querySelector<HTMLElement>('.card-line')!;
    const labels = () => Array.from(line().querySelectorAll('.card-choices label'), l => l.textContent!.trim());
    const tick = (text: string) => {
      const box = Array.from(line().querySelectorAll<HTMLInputElement>('.card-choices input')).find(b => b.parentElement!.textContent!.trim() === text)!;
      box.checked = box.type === 'radio' ? true : !box.checked;
    };

    // One choice of a few: radio buttons, the proposal already chosen.
    let decision = panel.propose(one(field('Authorized to work?', { type: 'radio_group', options: ['Yes', 'No'] }), 'yes'));
    press('edit');
    expect(line().querySelector('.card-choices')!.getAttribute('role')).toBe('radiogroup');
    expect(labels()).toEqual(['Yes', 'No']);
    expect(line().querySelector<HTMLInputElement>('input:checked')!.value).toBe('Yes');
    expect(shadow.activeElement).toBe(line().querySelector('input:checked'));
    tick('No');
    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['No'] });

    // Several of a list: tick boxes.
    decision = panel.propose(one(field('Languages', { type: 'checkbox_group', options: ['English', 'French', 'Spanish'] }), 'English; Spanish'));
    press('edit');
    expect(Array.from(line().querySelectorAll<HTMLInputElement>('input[type="checkbox"]'), b => b.checked)).toEqual([true, false, true]);
    tick('French');
    tick('Spanish');
    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['English; French'] });

    // A single tick box: Yes ticks it, No leaves it alone.
    decision = panel.propose(one(field('I agree to the terms', { type: 'checkbox' }), 'Yes'));
    press('edit');
    expect(labels()).toEqual(['Yes', 'No']);
    tick('No');
    press('approve');
    expect(await decision).toEqual({ action: 'skip' });

    // Many choices: a dropdown.
    const provinces = ['Alberta', 'British Columbia', 'Manitoba', 'New Brunswick', 'Newfoundland and Labrador', 'Nova Scotia', 'Ontario', 'Prince Edward Island', 'Quebec', 'Saskatchewan'];
    decision = panel.propose(one(field('Province', { type: 'radio_group', options: provinces }), 'Ontario'));
    press('edit');
    expect(line().querySelector<HTMLSelectElement>('select')!.value).toBe('Ontario');
    expect(line().querySelector('.card-choices')).toBeNull();
    press('skip');
    await decision;

    // A long answer, a date and an email each get their own kind of box.
    decision = panel.propose(one(field('Why us?', { type: 'textarea' }), 'Because.'));
    press('edit');
    expect(line().querySelector('textarea')!.value).toBe('Because.');
    press('skip');
    await decision;

    const date = field('Start date');
    date.element.setAttribute('type', 'date');
    decision = panel.propose(one(date, '2027-01-04'));
    press('edit');
    expect(line().querySelector<HTMLInputElement>('input')!.type).toBe('date');
    expect(line().querySelector<HTMLInputElement>('input')!.value).toBe('2027-01-04');
    press('skip');
    await decision;

    decision = panel.propose(one(field('Email', { type: 'email' }), 'ada@example.com'));
    press('edit');
    expect(mode()).toBe('edit');
    expect(line().querySelector<HTMLInputElement>('input')!.type).toBe('email');
    press('skip');
    await decision;
  });

  it('a question with no saved answer opens in the editor with the box in focus; an empty approval is a skip', async () => {
    const { panel, shadow, press, type, buttons, mode } = open();
    let decision = panel.propose(one(field('Favourite compiler', { required: false }), null));
    expect(shadow.querySelector('.question-kind')!.textContent).toBe('Question 1 · Optional');
    expect(shadow.querySelector('.field-meta')!.textContent).toBe('Odos has no saved answer for this.');
    expect(mode()).toBe('edit');
    expect(buttons()).toEqual(['Fill', 'Skip']);
    expect(shadow.querySelector('[data-card="back"]')).toBeNull();
    expect(shadow.activeElement?.tagName).toBe('INPUT');
    type('rustc');
    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['rustc'] });

    decision = panel.propose(one(field('Favourite linker'), null));
    press('approve');
    expect(await decision).toEqual({ action: 'skip' });
  });

  it('shows the form\'s real choices; a proposal that is not one of them selects nothing and is still what Approve returns', async () => {
    const { panel, shadow, press, type } = open();
    const options = ['Canada', 'United States of America', '<b>Other</b>'];
    let decision = panel.propose(one(field('Country', { type: 'select', options }), 'canada'));
    expect(shadow.querySelector('.card-value')!.textContent).toBe('canada');
    press('edit');
    let select = shadow.querySelector<HTMLSelectElement>('.card-line select')!;
    expect(select.value).toBe('Canada');
    expect(select.querySelector('b')).toBeNull();
    press('approve');
    expect(await decision).toMatchObject({ action: 'fill', values: ['canada'] });

    decision = panel.propose(one(field('Country', { type: 'select', options }), 'United States'));
    press('edit');
    select = shadow.querySelector<HTMLSelectElement>('.card-line select')!;
    expect(select.value).toBe('');
    expect(select.selectedOptions[0].textContent).toBe('Closest choice to “United States”');
    press('approve');
    expect(await decision).toMatchObject({ action: 'fill', values: ['United States'] });

    decision = panel.propose(one(field('Country', { type: 'select', options }), 'United States'));
    press('edit');
    type('Canada');
    press('approve');
    expect(await decision).toMatchObject({ action: 'fill', values: ['Canada'] });
  });

  it('a file card names the document and offers Attach or Skip', async () => {
    const { panel, shadow, press, buttons } = open();
    const decision = panel.propose(one(field('Résumé', { type: 'file' }), 'Ada_Lovelace.pdf', undefined, 'file'));
    expect(shadow.getElementById('review-heading')!.textContent).toBe('Attach: Résumé');
    expect(shadow.querySelector('.card-value')!.textContent).toBe('Ada_Lovelace.pdf');
    expect(shadow.querySelector('.card-line input')).toBeNull();
    expect(buttons()).toEqual(['Attach', 'Skip']);
    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['Ada_Lovelace.pdf'] });
  });

  it('the résumé card offers the other saved résumés: Choose another lists them, and the chosen one is returned by id', async () => {
    const { panel, shadow, press, buttons, mode, key } = open();
    const documents = [
      { id: 'general', fileName: 'general.pdf', current: true }, { id: 'research', fileName: 'research <b>.pdf', current: false }
    ];
    const resume = () => ({ ...one(field('Résumé', { type: 'file' }), 'general.pdf', undefined, 'file'), documents });
    const pick = (id: string) => { shadow.querySelector<HTMLInputElement>(`.card-choices input[value="${id}"]`)!.checked = true; };

    let decision = panel.propose(resume());
    expect(shadow.querySelector('.card-value')!.textContent).toBe('general.pdf');
    expect(buttons()).toEqual(['Attach', 'Choose another', 'Skip']);
    press('edit');
    expect(mode()).toBe('edit');
    expect(Array.from(shadow.querySelectorAll('.card-choices label'), l => [l.textContent!.trim(), l.querySelector('input')!.checked]))
      .toEqual([['general.pdf', true], ['research <b>.pdf', false]]);
    expect(shadow.querySelector('.card-choices b')).toBeNull();
    expect(shadow.activeElement).toBe(shadow.querySelector('.card-choices input:checked'));
    expect(buttons()).toEqual(['Attach', 'Skip']);
    pick('research');
    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['research <b>.pdf'], documentId: 'research' });

    // Leaving the proposed file selected, or cancelling, attaches it as proposed.
    decision = panel.propose(resume());
    press('edit');
    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['general.pdf'] });

    decision = panel.propose(resume());
    press('edit');
    pick('research');
    key(shadow.querySelector('.card-choices input')!, { key: 'Escape' });
    expect(mode()).toBe('read');
    expect(shadow.querySelector('.card-value')!.textContent).toBe('general.pdf');
    press('approve');
    expect(await decision).toEqual({ action: 'fill', values: ['general.pdf'] });

    // One saved file: nothing else to choose.
    decision = panel.propose({ ...resume(), documents: documents.slice(0, 1) });
    expect(buttons()).toEqual(['Attach', 'Skip']);
    press('skip');
    await decision;
  });

  it('stays on screen, with what was typed and where focus is, through status and review updates', async () => {
    const { panel, shadow, type, press } = open();
    const decision = panel.propose(one(field('City'), 'Toronto'));
    press('edit');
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
    const { panel, shadow, key, type, press, mode } = open();
    const seen = vi.fn();
    document.addEventListener('keydown', seen);
    const body = () => shadow.querySelector('.proposal-card')!;
    let decision = panel.propose(one(field('City'), 'Toronto'));
    expect(key(body(), { key: 'Enter' })).toBe(false);
    expect(await decision).toEqual({ action: 'fill', values: ['Toronto'] });

    decision = panel.propose(one(field('City'), 'Toronto'));
    press('edit');
    expect(key(type('Ottawa'), { key: 'Enter' })).toBe(false);
    expect(await decision).toEqual({ action: 'fill', values: ['Ottawa'] });

    // Escape while editing puts Odos's answer back; Escape on the answer skips the question.
    decision = panel.propose(one(field('Country'), 'Canada'));
    press('edit');
    key(type('Chile'), { key: 'Escape' });
    expect(mode()).toBe('read');
    expect(shadow.querySelector('.card-value')!.textContent).toBe('Canada');
    expect(await settled(decision)).toBe(false);
    key(body(), { key: 'Escape' });
    expect(await decision).toEqual({ action: 'skip' });

    // With no answer to go back to, Escape in the editor skips.
    decision = panel.propose(one(field('Nickname'), null));
    key(shadow.querySelector('.card-line input')!, { key: 'Escape' });
    expect(await decision).toEqual({ action: 'skip' });
    expect(seen).not.toHaveBeenCalled();
    document.removeEventListener('keydown', seen);
  });

  it('Enter in a long answer is a new line, and Enter on Skip is not an approval', async () => {
    const { panel, shadow, key, press } = open();
    const decision = panel.propose(one(field('Why us?', { type: 'textarea' }), 'Because.'));
    press('edit');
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
    press('edit');
    key(shadow.querySelector('.proposal-card')!, { key: 'Enter' });
    key(shadow.querySelector('.proposal-card')!, { key: 'Escape' });
    expect(await settled(decision)).toBe(false);
    expect(shadow.querySelector<HTMLElement>('.proposal-card')!.dataset.mode).toBe('read');
    expect(shadow.querySelector('[data-card="approve"]')).not.toBeNull();
    panel.destroy();
  });

  it('E3: a held key and a double click decide one card, not the next', async () => {
    const { panel, shadow, key, press } = open();
    const first = panel.propose(one(field('City'), 'Toronto'));
    key(shadow.querySelector('.proposal-card')!, { key: 'Enter', repeat: true });
    expect(await settled(first)).toBe(false);
    const approve = shadow.querySelector<HTMLElement>('[data-card="approve"]')!;
    approve.click();
    approve.click();
    expect(await first).toMatchObject({ action: 'fill' });

    const second = panel.propose(one(field('Country'), 'Canada'));
    key(shadow.querySelector('.proposal-card')!, { key: 'Enter', repeat: true });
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

  it('a custom dropdown is not edited in the card: Edit waits for the pick on the form', async () => {
    vi.useFakeTimers();
    const { panel, shadow, press } = open();
    let picked = '';
    const dropdown = field('Country', { type: 'combobox', committedControl: { read: () => picked } as any });
    const focus = vi.spyOn(dropdown.element, 'focus');
    const decision = panel.propose(one(dropdown, 'Canada'));
    expect(shadow.querySelector('.card-line input, .card-line select')).toBeNull();
    expect(shadow.querySelector('.card-value')!.textContent).toBe('Canada');
    expect(Array.from(shadow.querySelectorAll('.card-actions [data-card]'), b => b.textContent)).toEqual(['Approve', 'Edit', 'Skip']);

    press('edit');
    expect(shadow.querySelector('[role="status"]:not([hidden])')!.textContent).toContain('Choose your answer on the page');
    expect(shadow.querySelector('[data-card="approve"], [data-card="edit"], [data-card="pick"]')).toBeNull();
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

  it('the review before Submit lists earlier steps\' answers with what was decided, including skipped questions', () => {
    const panel = new ReviewPanelController({
      job: {}, filledFields: [], emptyFields: [], onConfirmSubmitted: vi.fn(),
      pageStatus: { pageNumber: 3, title: 'Review', message: 'Review your answers and submit when ready.', readyToSubmit: true },
      earlierAnswers: [
        { label: 'City', value: 'Ottawa', decision: 'edited', step: 'My Information' },
        { label: 'Nickname <b>', value: 'Not answered', decision: 'skipped', step: 'My Information' },
        { label: 'Typed by hand', value: 'Yes', step: 'Questions' }
      ]
    } as any);
    panel.render();
    const shadow = (panel as any).shadow as ShadowRoot;
    expect(shadow.getElementById('review-heading')!.textContent).toBe('Review before you submit');
    expect(shadow.querySelector('#earlier-answers summary')!.textContent).toBe('3 answers from earlier steps');
    expect(shadow.querySelector('#earlier-answers b')).toBeNull();
    expect(Array.from(shadow.querySelectorAll('.earlier-row'), row => [row.querySelector('.verified-value')!.textContent, row.querySelector('.answer-tag')?.textContent ?? null]))
      .toEqual([['Ottawa', 'Edited by you'], ['Not answered', 'Skipped'], ['Yes', null]]);
    panel.destroy();
  });

  it('escapes labels and values from the page', async () => {
    const { panel, shadow, press } = open();
    const decision = panel.propose(one(field('<img src=x onerror=alert(1)>City'), '"><script>x</script>'));
    expect(shadow.querySelector('.proposal-card img, .proposal-card script')).toBeNull();
    expect(shadow.querySelector('.card-value')!.textContent).toBe('"><script>x</script>');
    press('edit');
    expect(shadow.querySelector('.proposal-card img, .proposal-card script')).toBeNull();
    expect(shadow.querySelector<HTMLInputElement>('.card-line input')!.value).toBe('"><script>x</script>');
    press('approve');
    expect(await decision).toMatchObject({ values: ['"><script>x</script>'] });
  });
});
