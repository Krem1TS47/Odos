import { beforeEach, describe, expect, it } from 'vitest';
import { WorkdayAdapter } from '../../extension/src/content/adapters/workday';
import { executeAutofill } from '../../extension/src/content/autofillEngine';
import { ProfileSchema } from '../../extension/src/core/models';
import { bindRepeatRows } from '../../extension/src/core/repeatRowIdentity';
import { fillCurrentPage } from '../../extension/src/content/run/pageFill';
import { snapshotAnswers } from '../../extension/src/content/run/fieldValues';

const adapter = new WorkdayAdapter();
const row = (i: number, employer: string, title = '') => `<div data-automation-id="workExperience-${i}">
  <label>Company<input name="company" value="${employer}"></label><label>Job title<input name="title" value="${title}"></label></div>`;
const mount = (contents: string) => { document.body.innerHTML = '<main data-automation-id="form-page"><section data-automation-id="workExperienceSection">' + contents + '</section></main>'; };
const profile = ProfileSchema.parse({ experience: [
  { id: 'a', company: 'Aster', title: 'Developer' }, { id: 'b', company: 'Birch', title: 'Technician' },
  { id: 'c', company: 'Canopy', title: 'Manager' }
] });

describe('repeatable profile record identity', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('keeps every repeated company in the saved page and cross-page continuation', async () => {
    mount(row(1, 'Canopy') + row(2, 'Aster') + row(3, 'Birch'));
    const result = await fillCurrentPage({ adapter, profile, answers: [], resumeFile: null });
    const first = snapshotAnswers(result.fields, 2, 'My Experience');
    const later = snapshotAnswers(result.fields, 3, 'Application Questions');
    const saved = { ...first, ...later };
    expect(Object.values(first).sort()).toEqual(['Aster', 'Birch', 'Canopy', 'Developer', 'Manager', 'Technician']);
    expect(Object.keys(saved)).toHaveLength(12);
    expect(Object.keys(first).every(key => key.startsWith('2 · My Experience / experience / experience:profile:'))).toBe(true);
  });

  it('reserves existing records before filling blank rows and keeps the same keys after a reordered rerender', async () => {
    mount(row(1, '') + row(2, 'Birch') + row(3, 'Aster'));
    const fields = adapter.discoverFields(document);
    await executeAutofill(fields, { adapterId: 'workday', profile, answers: [] });
    expect(Array.from(document.querySelectorAll('input'), el => el.value)).toEqual(['Canopy', 'Manager', 'Birch', 'Technician', 'Aster', 'Developer']);
    const keys = fields.filter(f => f.name === 'company').map(f => f.repeatRowKey);
    expect(new Set(keys).size).toBe(3);
    mount(row(1, 'Aster') + row(2, 'Canopy') + row(3, 'Birch'));
    const again = adapter.discoverFields(document);
    bindRepeatRows(again, profile);
    expect(again.filter(f => f.name === 'company').map(f => f.repeatRowKey)).toEqual([keys[2], keys[0], keys[1]]);
  });

  it('leaves conflicting, indistinguishable and unmatched prefilled rows untouched', async () => {
    mount(row(1, 'Same') + row(2, 'Applicant correction') + row(3, 'Other', 'Conflicting title'));
    const same = ProfileSchema.parse({ experience: [
      { company: 'Same', title: 'Developer' }, { company: 'Same', title: 'Technician' }, { company: 'Other', title: 'Director' }
    ] });
    const fields = adapter.discoverFields(document);
    const result = await executeAutofill(fields, { adapterId: 'workday', profile: same, answers: [] });
    expect(fields.map(f => f.manualOnlyReason)).toEqual(['ambiguous_repeat_row', 'ambiguous_repeat_row',
      'unmatched_repeat_row', 'unmatched_repeat_row', 'unmatched_repeat_row', 'unmatched_repeat_row']);
    expect(result.emptyFields).toHaveLength(6);
    expect(Array.from(document.querySelectorAll('input'), el => el.value)).toEqual(['Same', '', 'Applicant correction', '', 'Other', 'Conflicting title']);
  });

  it('uses school and date together to distinguish multiple records at the same institution', async () => {
    const school = (i: number, start: string) => `<div data-automation-id="education-${i}"><label>School<input value="West College"></label>
      <label>From<input type="month" value="${start}"></label><label>Degree<input name="degree"></label></div>`;
    document.body.innerHTML = '<main data-automation-id="form-page"><div data-automation-id="educationSection">' +
      school(1, '2021-09') + school(2, '2017-09') + '</div></main>';
    const degrees = ProfileSchema.parse({ education: [
      { school: 'West College', startDate: 'September 2017', degree: 'BSc' },
      { school: 'West College', startDate: '2021-09-05', degree: 'MSc' }
    ] });
    const fields = adapter.discoverFields(document);
    await executeAutofill(fields, { adapterId: 'workday', profile: degrees, answers: [] });
    expect(Array.from(document.querySelectorAll<HTMLInputElement>('[name="degree"]'), el => el.value)).toEqual(['MSc', 'BSc']);
  });
});
