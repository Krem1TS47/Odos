import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { GreenhouseAdapter } from '../../extension/src/content/adapters/greenhouse';
import { manualStateReadable } from '../../extension/src/content/adapters/questionInventory';
import { hasAnswer } from '../../extension/src/content/run/fieldValues';
import { executeAutofill } from '../../extension/src/content/autofillEngine';
import { ProfileSchema } from '../../extension/src/core/models';

const adapter = new GreenhouseAdapter();
const mount = (fixture: string) => {
  document.documentElement.innerHTML = readFileSync(resolve(__dirname, '../fixtures/greenhouse', fixture), 'utf8');
};

describe('Greenhouse application inventory', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('preserves question counts, required flags and labels from classic and modern boards', () => {
    mount('greenhouse_classic.html');
    const classic = adapter.discoverFields(document);
    expect(classic).toHaveLength(13);
    expect(classic.filter(f => f.required).map(f => f.id)).toEqual(['first_name', 'last_name', 'email', 'phone', 'resume']);
    expect(classic.find(f => f.id === 'question_why_acme')?.type).toBe('textarea');
    mount('greenhouse_new_board.html');
    const modern = adapter.discoverFields(document);
    expect(modern.map(f => f.id)).toEqual(['first_name', 'last_name', 'email', 'country', 'phone', 'resume', 'question_15639912008']);
    expect(modern.filter(f => f.required).map(f => f.id)).toEqual(['first_name', 'last_name', 'email', 'question_15639912008']);
    expect(modern.find(f => f.id === 'resume')?.label).toBe('Resume/CV');
    expect(modern.find(f => f.id === 'country')?.type).toBe('combobox');
  });

  it('keeps custom widgets and unanswered prompts in the review list alongside successfully filled fields', async () => {
    mount('review.html');
    const fields = adapter.discoverFields(document);
    expect(fields.map(f => f.element.dataset.test)).toEqual(['name', 'email', 'extra', 'unknown', 'consent', 'opaque']);
    const profile = ProfileSchema.parse({ contact: { firstName: 'Ada', email: 'ada@example.test' } });
    const result = await executeAutofill(fields, { profile, adapterId: 'greenhouse', answers: [
      { id: 'lang', questionPatterns: ['Which programming languages do you use?'], answer: 'Python; SQL', category: 'other', autoFill: true }
    ] });
    expect(result.filledFields.map(f => f.element.dataset.test)).toEqual(['name', 'email', 'extra']);
    expect(result.emptyFields.map(f => [f.label, f.required])).toEqual([
      ['Which workshop would you lead?', true], ['Confirm equipment training', true], ['Draw your initials', false]
    ]);
    const consent = fields.find(f => f.element.dataset.test === 'consent')!;
    const signature = fields.find(f => f.element.dataset.test === 'opaque')!;
    expect(consent.type).toBe('manual');
    expect(hasAnswer(consent)).toBe(false);
    consent.element.setAttribute('aria-checked', 'true');
    expect(hasAnswer(consent)).toBe(true);
    // Some custom checkboxes expose the role but keep the selected state private.
    consent.element.removeAttribute('aria-checked');
    expect(manualStateReadable(consent)).toBe(false);
    expect(signature.type).toBe('manual');
    expect(hasAnswer(signature)).toBe(false);
    expect(document.querySelector<HTMLInputElement>('[data-test="unrelated"]')?.value).toBe('');
    expect(Array.from(document.querySelectorAll('option:checked'), el => el.textContent)).toEqual(['Python', 'SQL']);
  });

  it('ignores hidden and inactive fields and decorative icons on optional questions', () => {
    document.body.innerHTML = `<form id="application_form" hidden><input name="unmounted"></form>
      <form class="application--form">
        <div class="field"><label for="preferred">Preferred name <span aria-hidden="true">ⓘ</span></label><input id="preferred"></div>
        <div class="field"><label for="custom">Choose a team <span aria-hidden="true">*</span></label><button id="custom" type="button">Choose</button></div>
        <div class="field" hidden><label>Hidden<input></label></div>
        <div class="field" inert><label>Inactive<input></label></div>
        <div class="field"><label for="off">Disabled</label><input id="off" disabled></div></form>`;
    expect(adapter.discoverFields(document).map(f => [f.label, f.required])).toEqual([['Preferred name', false], ['Choose a team', true]]);
    document.body.innerHTML = '<form id="newsletter"><label>Email<input type="email"></label></form>';
    expect(adapter.applicationRoot(document)).toBeNull();
    expect(adapter.discoverFields(document)).toHaveLength(0);
  });
});
