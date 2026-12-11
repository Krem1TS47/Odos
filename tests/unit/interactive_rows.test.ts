import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_PROFILE, Profile, ProfileSchema } from '../../extension/src/core/models';
import { DEFAULT_SETTINGS } from '../../extension/src/core/settings';
import { planDynamicAdditions, processDynamicAdditions } from '../../extension/src/core/repeatableManager';
import { fillCurrentPage } from '../../extension/src/content/run/pageFill';
import { GenericAdapter } from '../../extension/src/content/adapters/generic';
import { ApplicationRun } from '../../extension/src/content/run/applicationRun';
import { ReviewPanelController } from '../../extension/src/content/ui/panel';
import type { Proposal, RowPlan } from '../../extension/src/content/proposal';

const school = (id: string, name: string) => ({ id, school: name, degree: 'BS', field: 'CS', startDate: '2020', endDate: '2024', gpa: '' });
const profile: Profile = {
  ...DEFAULT_PROFILE,
  contact: { ...DEFAULT_PROFILE.contact, firstName: 'Ada', lastName: 'Lovelace', fullName: 'Ada Lovelace', email: 'ada@example.com', linkedin: 'https://linkedin.com/in/ada' },
  education: [school('1', 'MIT'), school('2', 'Cambridge')]
};

/** A generic form whose education section starts with `rows` entries and an Add button. */
function mountForm(rows = 0) {
  const entry = (n: number) => `<div class="education-entry"><label for="school${n}">School</label><input id="school${n}" name="school${n}" /></div>`;
  document.body.innerHTML = `
    <form>
      <label for="fn">First name</label><input id="fn" name="first_name" />
      <div class="education-section"><h3>Education</h3>${Array.from({ length: rows }, (_, i) => entry(i)).join('')}
        <button type="button" class="add-education">Add another school</button></div>
    </form>`;
  const state = { clicks: 0 };
  const add = document.querySelector<HTMLElement>('.add-education')!;
  add.addEventListener('click', () => {
    state.clicks++;
    add.insertAdjacentHTML('beforebegin', entry(document.querySelectorAll('.education-entry').length));
  });
  return state;
}

describe('Interactive fill: asking before rows are added', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.getElementById('odos-review-panel-host')?.remove();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('the count-only plan presses nothing and matches what adding then does', async () => {
    const form = mountForm(0);
    expect(planDynamicAdditions(document, profile)).toEqual({ education: 2, experience: 0, websites: 0 });
    expect(form.clicks).toBe(0);
    const added = await processDynamicAdditions(document, profile);
    expect(added.addedEducation).toBe(2);
    expect(planDynamicAdditions(document, profile)).toEqual({ education: 0, experience: 0, websites: 0 });
  });

  it('plans only the rows that are missing, and none without an Add button or a saved record', () => {
    mountForm(1);
    expect(planDynamicAdditions(document, profile).education).toBe(1);
    expect(planDynamicAdditions(document, { ...profile, education: [] }).education).toBe(0);
    document.querySelector('.add-education')!.remove();
    expect(planDynamicAdditions(document, profile).education).toBe(0);
  });

  it('declined: the Add button is not pressed and no row questions are asked', async () => {
    const form = mountForm(0);
    const plans: RowPlan[] = [];
    const asked: string[] = [];
    await fillCurrentPage({
      adapter: new GenericAdapter(), profile, answers: [], resumeFile: null,
      confirmRows: async (plan) => { plans.push(plan); return false; },
      confirm: async (p: Proposal) => { asked.push(p.fields[0].label); return { action: 'fill', values: p.values.map((v) => v ?? '') }; }
    });
    expect(plans).toEqual([{ education: 2, experience: 0, websites: 0 }]);
    expect(form.clicks).toBe(0);
    expect(document.querySelectorAll('.education-entry').length).toBe(0);
    expect(asked).toEqual(['First name']);
  });

  it('approved: rows are added first, then their questions are asked', async () => {
    const form = mountForm(0);
    const order: string[] = [];
    await fillCurrentPage({
      adapter: new GenericAdapter(), profile, answers: [], resumeFile: null,
      confirmRows: async () => { order.push('rows'); return true; },
      confirm: async (p: Proposal) => { order.push(p.fields[0].label); return { action: 'fill', values: p.values.map((v) => v ?? '') }; }
    });
    expect(form.clicks).toBe(2);
    expect(order[0]).toBe('rows');
    expect(order.filter((label) => label === 'School').length).toBe(2);
    expect((document.getElementById('school0') as HTMLInputElement).value).toBe('MIT');
    expect((document.getElementById('school1') as HTMLInputElement).value).toBe('Cambridge');
  });

  it('nothing to add: the applicant is not asked, and fill-then-review still adds rows without asking', async () => {
    mountForm(2);
    const confirmRows = vi.fn(async () => true);
    await fillCurrentPage({ adapter: new GenericAdapter(), profile, answers: [], resumeFile: null, confirmRows });
    expect(confirmRows).not.toHaveBeenCalled();

    const form = mountForm(0);
    await fillCurrentPage({ adapter: new GenericAdapter(), profile, answers: [], resumeFile: null });
    expect(form.clicks).toBe(2);
  });

  it('the rows card says "up to", and answers Add, Don’t add, or nothing when the panel is closed', async () => {
    vi.spyOn(ReviewPanelController.prototype as any, 'trusted').mockReturnValue(true);
    const panel = new ReviewPanelController({ job: {}, filledFields: [], emptyFields: [], onConfirmSubmitted: vi.fn() });
    panel.render();
    const shadow = (panel as any).shadow as ShadowRoot;
    const press = (action: string) => shadow.querySelector<HTMLElement>(`[data-card="${action}"]`)!.click();

    let answer = panel.proposeRows({ education: 2, experience: 1, websites: 0 });
    expect(shadow.getElementById('review-heading')!.textContent).toBe('Add up to 1 work experience entry and up to 2 education entries?');
    expect(shadow.querySelector('.question-kind')!.textContent).toBe('Question 1');
    expect([...shadow.querySelectorAll('[data-card]')].map((b) => b.textContent)).toEqual(['Add', 'Don’t add']);
    expect(shadow.activeElement?.textContent).toBe('Add');
    press('approve');
    expect(await answer).toBe(true);

    answer = panel.proposeRows({ education: 0, experience: 0, websites: 1 });
    expect(shadow.getElementById('review-heading')!.textContent).toBe('Add up to 1 website?');
    press('skip');
    expect(await answer).toBe(false);

    answer = panel.proposeRows({ education: 1, experience: 2, websites: 3 });
    expect(shadow.getElementById('review-heading')!.textContent).toBe('Add up to 2 work experience entries, up to 1 education entry and up to 3 websites?');
    expect(() => panel.propose({ fields: [], values: [], sources: [], kind: 'answer' })).toThrow(/still waiting/);
    shadow.getElementById('btn-close-panel')!.click();
    expect(await answer).toBeNull();
  });

  it('in a run, "Don’t add" holds for the step: Continue does not ask again', async () => {
    vi.spyOn(ReviewPanelController.prototype as any, 'trusted').mockReturnValue(true);
    document.body.innerHTML = `
      <div data-automation-id="jobPostingHeader"><h2 data-automation-id="jobTitle">Software Engineer</h2></div>
      <ol><li data-automation-id="progressBarActiveStep">current step 1 of 2 My Experience</li></ol>
      <div data-automation-id="form-page">
        <div data-automation-id="formField-legalNameSection_firstName"><label for="fn">First Name*</label><input id="fn" data-automation-id="legalNameSection_firstName" required /></div>
        <div data-automation-id="educationSection"><h3>Education</h3><button type="button" data-automation-id="Add">Add</button></div>
      </div>
      <button type="button" data-automation-id="pageFooterNextButton">Save and Continue</button>`;
    let clicks = 0;
    document.querySelector('[data-automation-id="Add"]')!.addEventListener('click', () => { clicks++; });
    const runProfile = ProfileSchema.parse({ contact: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' }, education: [school('1', 'MIT')] });
    (chrome.runtime.sendMessage as any).mockImplementation(async (msg: any) => {
      if (msg.type === 'GET_PAGE_DATA') return { success: true, data: { profile: runProfile, answers: [], settings: { ...DEFAULT_SETTINGS, fillMode: 'interactive' } } };
      if (msg.type === 'LOG_PREFILLED_APPLICATION') return { success: true, data: {
        job: { id: 'job-1', company: 'Acme', title: 'Software Engineer', url: 'x', dedupeKey: 'k', firstSeenAt: '' },
        application: { id: 'app-1', jobId: 'job-1', status: 'prefilled', prefilledAt: '', submittedAnswers: {}, notes: '', events: [] }, isDuplicate: false } };
      return { success: true, data: {} };
    });
    const run = new ApplicationRun(ReviewPanelController);
    const shadow = () => (run as any).panel?.shadow as ShadowRoot | undefined;
    const card = async () => {
      await vi.waitFor(() => { if (!shadow()?.querySelector('[data-card]')) throw new Error('no card yet'); }, { timeout: 8000, interval: 20 });
      return shadow()!.getElementById('review-heading')!.textContent;
    };
    const press = (action: string) => shadow()!.querySelector<HTMLElement>(`[data-card="${action}"]`)!.click();

    const started = run.start();
    expect(await card()).toBe('Add up to 1 education entry?');
    expect((run as any).awaitingCard).toBe(true);
    press('skip');
    expect(await card()).toBe('First Name');
    press('approve');
    await started;
    expect(clicks).toBe(0);
    expect((document.getElementById('fn') as HTMLInputElement).value).toBe('Ada');

    // Recheck/Continue re-reads the step and plans the rows again; the "no" already given answers it.
    const asked = vi.spyOn((run as any).panel, 'proposeRows');
    await (run as any).confirmRows({ education: 1, experience: 0, websites: 0 });
    expect(asked).not.toHaveBeenCalled();
    expect(clicks).toBe(0);
    run.cancel();
  }, 40000);
});
