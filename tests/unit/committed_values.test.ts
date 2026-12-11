import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkdayAdapter } from '../../extension/src/content/adapters/workday';
import { executeAutofill, fillFieldWithValue } from '../../extension/src/content/autofillEngine';
import { acceptCurrentAnswer, hasAnswer, readFieldValue, verifyFieldCommit } from '../../extension/src/content/run/fieldValues';
import { DEFAULT_PROFILE } from '../../extension/src/core/models';
import { fillFileInput } from '../../extension/src/core/filler';
import { checkBeforeNext, fillCurrentPage } from '../../extension/src/content/run/pageFill';

const adapter = new WorkdayAdapter();
const payload = { adapterId: 'workday', answers: [], profile: {
  ...DEFAULT_PROFILE, contact: { ...DEFAULT_PROFILE.contact, firstName: 'Ada' }, skills: ['SQL']
} };

describe('committed values and write ownership', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('preserves user-entered text and invalid partial dates without firing input events', async () => {
    document.body.innerHTML = `<label>First Name<input value="Manually corrected"></label>
      <div data-automation-id="formField-startDate"><label>From</label><input data-automation-id="dateSectionMonth-input" value="09"><input data-automation-id="dateSectionYear-input"></div>`;
    const input = vi.fn();
    document.addEventListener('input', input, { once: true });
    try {
      const [name, date] = adapter.discoverFields(document);
      await executeAutofill([name, date], payload);
      expect([name.source, name.statusReason, readFieldValue(name)]).toEqual(['existing', 'existing_answer', 'Manually corrected']);
      expect([date.source, date.status, date.statusReason]).toEqual(['existing', 'unverified', 'existing_answer_incomplete']);
      expect(acceptCurrentAnswer(date)).toBe(false);
      expect(input).not.toHaveBeenCalled();
    } finally { document.removeEventListener('input', input); }
  });

  it('preserves a conflicting selection until asked, then writes and checks the complete option set', async () => {
    document.body.innerHTML = '<label>Skills<select multiple><option selected>None of the above</option><option>SQL</option></select></label>';
    const [field] = adapter.discoverFields(document);
    await executeAutofill([field], payload);
    expect(field.statusReason).toBe('existing_selection_conflict');
    expect(readFieldValue(field)).toBe('None of the above');
    const outcome = await fillFieldWithValue(field, 'SQL');
    Object.assign(field, { matchedValue: outcome.value, matchedChoices: outcome.choices });
    expect(outcome.status).toBe('verified');
    expect(readFieldValue(field)).toBe('SQL');
    const select = field.element as HTMLSelectElement;
    select.options[0].selected = true;
    expect(verifyFieldCommit(field)).toBe(false);
    expect(acceptCurrentAnswer(field)).toBe(false);
  });

  it('detects a text reset, an invalid email, and an uncommitted combobox search', async () => {
    document.body.innerHTML = `<label>First Name<input></label><label>Email<input type="email" value="partial"></label>
      <div data-automation-id="formField-search"><label>Country</label><input role="combobox" aria-expanded="true" value="Canada"></div>`;
    const [name, email, combo] = adapter.discoverFields(document);
    await executeAutofill([name, email, combo], payload);
    expect(verifyFieldCommit(name)).toBe(true);
    (name.element as HTMLInputElement).value = 'Changed';
    expect(verifyFieldCommit(name)).toBe(false);
    expect(acceptCurrentAnswer(name)).toBe(true);
    expect(verifyFieldCommit(name)).toBe(true);
    expect(acceptCurrentAnswer(email)).toBe(false);
    expect(hasAnswer(combo)).toBe(false);
    expect(acceptCurrentAnswer(combo)).toBe(false);
  });

  it('verifies native file attachment against real form data and detects removal', () => {
    document.body.innerHTML = '<form><label>Resume<input type="file" name="resume"></label></form>';
    const [field] = adapter.discoverFields(document);
    const el = field.element as HTMLInputElement;
    expect(fillFileInput(el, { fileName: 'test.txt', fileType: 'text/plain', data: new Blob(['abc']) })).toBe(true);
    expect(acceptCurrentAnswer(field)).toBe(true);
    expect(verifyFieldCommit(field)).toBe(true);
    expect((new FormData(el.form!).get('resume') as File).size).toBe(3);
    expect(fillFileInput(el, { fileName: 'test.txt', fileType: 'text/plain', data: new Blob(['different']) })).toBe(true);
    expect(verifyFieldCommit(field)).toBe(false);
    expect(acceptCurrentAnswer(field)).toBe(true);
    el.value = '';
    expect(verifyFieldCommit(field)).toBe(false);
  });

  it('rechecks a Workday attachment after the optional upload was left blank and the picker was replaced', async () => {
    document.body.innerHTML = `<main data-automation-id="form-page">
      <div data-automation-id="formField-resume">
        <label for="resume">Résumé</label><input id="resume" type="file" hidden>
        <span data-automation-id="file-upload-file-name" hidden>Manual résumé.pdf</span>
      </div></main>`;
    const input = { adapter, ...payload, resumeFile: null };
    const page = await fillCurrentPage(input);
    const [field] = page.fields;
    Object.assign(field, { status: 'verified', source: 'manual', statusReason: 'left_blank', matchedValue: '' });
    const picker = document.querySelector('input')!;
    picker.replaceWith(picker.cloneNode());
    const attachment = document.querySelector<HTMLElement>('[data-automation-id="file-upload-file-name"]')!;
    attachment.hidden = false;
    checkBeforeNext(page, input);
    expect(page.emptyFields).toHaveLength(0);
    expect(field).toMatchObject({ status: 'verified', statusReason: 'manual_answer_confirmed', matchedValue: 'Manual résumé.pdf' });

    attachment.hidden = true;
    checkBeforeNext(page, input);
    expect(field.statusReason).toBe('value_not_retained');
  });
});
