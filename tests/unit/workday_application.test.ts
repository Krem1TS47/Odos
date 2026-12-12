import { ReviewPanelController } from '../../extension/src/content/ui/panel';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkdayAdapter } from '../../extension/src/content/adapters/workday';
import { ApplicationRun } from '../../extension/src/content/run/applicationRun';
import { looksLikeApplicationForm } from '../../extension/src/content/run/frameGate';
import { fillCurrentPage } from '../../extension/src/content/run/pageFill';
import { hasAnswer, readFieldValue } from '../../extension/src/content/run/fieldValues';
import { captureFieldSnapshot, restoreField } from '../../extension/src/core/filler';
import { fillFieldWithValue } from '../../extension/src/content/autofillEngine';
import { ProfileSchema } from '../../extension/src/core/models';
import { DEFAULT_SETTINGS } from '../../extension/src/core/settings';

/** These runs exercise fill-then-review, which is no longer the default. */
const REVIEW_SETTINGS = { ...DEFAULT_SETTINGS, fillMode: 'review' as const };
import { candidate, mountApplicationWizard, savedAnswers } from '../fixtures/workday/applicationWizard';

const wd = new WorkdayAdapter();

describe('Workday external application', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('recognizes two questionnaire screens with the same title and number of controls', () => {
    document.body.innerHTML = '<li aria-current="step">Application Questions</li><div data-automation-id="formField-first"><label>Available shifts</label><select></select></div>';
    const before = wd.navigation.pageSignature(document);
    document.querySelector('select')!.add(new Option('Evenings'));
    expect(wd.navigation.pageSignature(document)).toBe(before);
    document.querySelector('label')!.textContent = 'Earliest start date';
    expect(wd.navigation.pageSignature(document)).not.toBe(before);
  });

  it('saves the actual answers across six steps, including a manual Next and a conditional question', async () => {
    const wizard = mountApplicationWizard(document);
    const profile = ProfileSchema.parse(candidate);
    vi.mocked(chrome.runtime.sendMessage as any).mockImplementation(async (message: any) => {
      if (message.type === 'GET_PAGE_DATA') return { success: true, data: { profile, answers: savedAnswers, settings: REVIEW_SETTINGS } };
      if (message.type === 'LOG_PREFILLED_APPLICATION') return { success: true, data: { application: { id: 'a', jobId: 'j' }, job: { id: 'j', company: 'Example' } } };
      return { success: true, data: {} };
    });
    const run = new ApplicationRun(ReviewPanelController);
    try {
      await run.start();
      expect(wizard.saved[0]).toMatchObject({ first: 'Ada', email: 'ada@example.test', country: 'Canada', device: 'Mobile' });
      expect(run.currentPage?.title).toBe('My Experience');
      expect(run.stopDecision?.reason).toBe('review_fields');
      expect(run.currentPage?.fill.emptyFields.map(f => f.label)).toEqual(['Resume / CV']);
      await run.resume(); // applicant elects to leave optional upload empty
      expect(wizard.saved[1]).toMatchObject({ title: 'Researcher', employer: 'Example Co', description: 'Built data tools.', 'dateSectionMonth-input': '09', 'dateSectionYear-input': '2024', end: '2026-05', school: 'Example University', degree: 'Bachelor of Science' });
      expect(wizard.saved[2]).toMatchObject({ start: '2027-06-07', skills: 'Python; SQL', schedule: 'days; evenings', previous: 'no' });
      expect(run.currentPage?.title).toBe('Voluntary Disclosures');
      expect(run.stopDecision?.reason).toBe('review_fields');
      expect(looksLikeApplicationForm(document)).toBe(true);
      await run.resume();
      expect(run.stopDecision?.reason).toBe('manual_next');
      document.querySelector('button')!.click(); // applicant clicks Workday's own submit-type Next
      await vi.waitFor(() => expect(run.stopDecision?.reason).toBe('needs_input'), { timeout: 6000 });
      expect(run.currentPage?.title).toBe('Self Identify');
      const choice = document.querySelector('select')!;
      choice.selectedIndex = 1;
      choice.dispatchEvent(new Event('change', { bubbles: true }));
      await run.resume();
      expect(run.stopDecision?.reason).toBe('review_fields');
      expect(run.currentPage?.fill.emptyFields.some(f => f.id === 'note')).toBe(true);
      (document.querySelector('#note') as HTMLTextAreaElement).value = 'Reviewed.';
      await run.resume();
      expect(run.stopDecision?.reason).toBe('review_page');
      expect(wizard.saved[4]).toEqual({ identify: 'I decline to answer', note: 'Reviewed.' });
      expect(wizard.submissions).toBe(0);
    } finally { run.cancel(); }
  }, 30000);

  it('keeps date precision and restores every original segment and selected option', async () => {
    document.body.innerHTML = `<main data-automation-id="form-page"><div data-automation-id="formField-startDate"><label>From</label>
      <input data-automation-id="dateSectionMonth-input" value="03"><input data-automation-id="dateSectionYear-input" value="2022"></div>
      <label>Skills<select multiple><option selected>R</option><option>SQL</option><option selected>Go</option></select></label>
      <label>Start date<input type="date"></label></main>`;
    const [date, skills, day] = wd.discoverFields(document);
    const snapshots = [captureFieldSnapshot(date), captureFieldSnapshot(skills)];
    expect((await fillFieldWithValue(date, '2024')).status).toBe('failed');
    expect(readFieldValue(date)).toBe('2022-03');
    expect((await fillFieldWithValue(day, '2026-02-30')).status).toBe('failed');
    expect(hasAnswer(day)).toBe(false);
    await fillFieldWithValue(date, '12/2024');
    expect(readFieldValue(date)).toBe('2024-12');
    expect((await fillFieldWithValue(skills, 'SQL; Unknown')).status).toBe('failed');
    expect(readFieldValue(skills)).toBe('R; Go');
    await fillFieldWithValue(skills, 'SQL; Go');
    expect(readFieldValue(skills)).toBe('SQL; Go');
    await restoreField(date, snapshots[0]);
    await restoreField(skills, snapshots[1]);
    expect(readFieldValue(date)).toBe('2022-03');
    expect(readFieldValue(skills)).toBe('R; Go');
  });

  it('adds only missing numbered work history rows and fills each from the corresponding job', async () => {
    const row = (n: number) => `<section data-automation-id="workExperience-${n}">
      <label>Company<input data-automation-id="workExperience-company"></label>
      <label>Job Title<input data-automation-id="workExperience-title"></label></section>`;
    document.body.innerHTML = `<main data-automation-id="form-page"><div data-automation-id="workExperienceSection">
      ${row(1)}<button type="button" data-automation-id="Add">Add</button></div></main>`;
    const add = document.querySelector('button')!;
    const clicked = vi.fn(() => setTimeout(() => add.insertAdjacentHTML('beforebegin', row(2)), 200));
    add.addEventListener('click', clicked);
    const profile = ProfileSchema.parse({ experience: [{ company: 'First', title: 'Engineer' }, { company: 'Second', title: 'Analyst' }] });
    await fillCurrentPage({ profile, answers: [], adapter: wd, resumeFile: null });
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(Array.from(document.querySelectorAll('input'), i => i.value)).toEqual(['First', 'Engineer', 'Second', 'Analyst']);
  });
});
