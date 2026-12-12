import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ProfileSchema } from '../../extension/src/core/models';
import { DEFAULT_SETTINGS } from '../../extension/src/core/settings';
import { ApplicationRun } from '../../extension/src/content/run/applicationRun';
import { ReviewPanelController } from '../../extension/src/content/ui/panel';

const profile = ProfileSchema.parse({
  contact: { firstName: 'Ada', lastName: 'Lovelace', fullName: 'Ada Lovelace', email: 'ada@example.com' },
  workAuthorization: { authorizedCountries: ['United States'], requiresSponsorship: false }
});

/** A three-step Workday-like wizard rendered in place: My Information -> Questions -> Review. */
function mountWizard() {
  const steps = [
    `<div data-automation-id="formField-legalNameSection_firstName"><label for="fn">First Name*</label><input id="fn" data-automation-id="legalNameSection_firstName" required /></div>
     <div data-automation-id="formField-legalNameSection_lastName"><label for="ln">Last Name*</label><input id="ln" data-automation-id="legalNameSection_lastName" required /></div>
     <div data-automation-id="formField-email"><label for="em">Email*</label><input id="em" type="email" data-automation-id="email" required /></div>`,
    `<div data-automation-id="formField-sponsor"><label for="sp">Will you now or in the future require visa sponsorship?*</label>
       <select id="sp" required><option value="">Select One</option><option value="y">Yes</option><option value="n">No</option></select></div>`,
    `<h2>Review</h2><p>Everything looks good.</p>`
  ];
  const titles = ['My Information', 'Application Questions', 'Review'];
  const state = { step: 0, submitted: false, nextClicks: 0, render: () => {} };
  state.render = () => {
    const last = state.step === steps.length - 1;
    document.body.innerHTML = `
      <div data-automation-id="jobPostingHeader"><h2 data-automation-id="jobTitle">Software Engineer</h2></div>
      <ol><li data-automation-id="progressBarActiveStep">current step ${state.step + 1} of 3 ${titles[state.step]}</li></ol>
      <div data-automation-id="form-page">${steps[state.step]}</div>
      <button type="button" data-automation-id="pageFooterNextButton">${last ? 'Submit' : 'Save and Continue'}</button>`;
    document.querySelector('[data-automation-id="pageFooterNextButton"]')!.addEventListener('click', () => {
      if (last) { state.submitted = true; return; }
      state.nextClicks++;
      if (Array.from(document.querySelectorAll<HTMLInputElement>('[required]')).some((i) => !i.value)) return;
      setTimeout(() => { state.step++; state.render(); }, 100);
    });
  };
  state.render();
  return state;
}

function mockBackground(settings: Partial<typeof DEFAULT_SETTINGS> = {}, saveFails = false) {
  const sent: any[] = [];
  (chrome.runtime.sendMessage as any).mockImplementation(async (msg: any) => {
    sent.push(msg);
    switch (msg.type) {
      case 'GET_PAGE_DATA':
        return { success: true, data: { profile, answers: [], settings: { ...DEFAULT_SETTINGS, fillMode: 'interactive', ...settings } } };
      case 'SAVE_ANSWER':
        return saveFails ? { success: false, error: 'disk full' } : { success: true, data: {} };
      case 'LOG_PREFILLED_APPLICATION':
        return { success: true, data: {
          job: { id: 'job-1', company: 'Acme', title: 'Software Engineer', url: 'x', dedupeKey: 'k', firstSeenAt: '' },
          application: { id: 'app-1', jobId: 'job-1', status: 'prefilled', prefilledAt: '', submittedAnswers: {}, notes: '', events: [] },
          isDuplicate: false
        } };
      default:
        return { success: true, data: {} };
    }
  });
  return sent;
}

const shadowOf = (run: ApplicationRun) => (run as any).panel?.shadow as ShadowRoot | undefined;
const value = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value;

/** Waits for the next card and returns what it asks, with ways to answer it. */
async function card(run: ApplicationRun) {
  await vi.waitFor(() => { if (!shadowOf(run)?.querySelector('[data-card]')) throw new Error('no card yet'); }, { timeout: 8000, interval: 20 });
  const shadow = shadowOf(run)!;
  const control = shadow.querySelector<HTMLInputElement | HTMLSelectElement>('.card-line input:not([data-remember]), .card-line select');
  return {
    shadow,
    label: shadow.getElementById('review-heading')!.textContent,
    kind: shadow.querySelector('.question-kind')!.textContent,
    proposed: control?.value,
    press: (action: 'approve' | 'skip') => shadow.querySelector<HTMLElement>(`[data-card="${action}"]`)!.click(),
    type: (text: string) => { control!.value = text; control!.dispatchEvent(new Event('input', { bubbles: true })); }
  };
}
async function approveAll(run: ApplicationRun, count: number) {
  const labels: (string | null)[] = [];
  for (let i = 0; i < count; i++) {
    const c = await card(run);
    labels.push(c.label);
    c.press('approve');
  }
  return labels;
}

describe('ApplicationRun with interactive fill', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.getElementById('odos-review-panel-host')?.remove();
    // jsdom cannot produce a trusted event; the panel's own check has its tests in panel_card.
    vi.spyOn(ReviewPanelController.prototype as any, 'trusted').mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('asks before each answer, stops at the end of every step, and moves on only with Continue', async () => {
    const wizard = mountWizard();
    // Auto-advance being off must not matter: interactive fill has its own way to the next step.
    const sent = mockBackground({ autoAdvancePages: false });
    const run = new ApplicationRun(ReviewPanelController);
    const started = run.start();

    const first = await card(run);
    expect([first.label, first.kind, first.proposed]).toEqual(['First Name', 'Question 1 · Required', 'Ada']);
    expect(value('fn')).toBe('');
    first.press('approve');
    expect(await approveAll(run, 2)).toEqual(['Last Name', 'Email']);
    await started;

    expect([value('fn'), value('ln'), value('em')]).toEqual(['Ada', 'Lovelace', 'ada@example.com']);
    expect(run.stopDecision?.reason).toBe('step_done');
    expect(wizard.nextClicks).toBe(0);
    const summary = shadowOf(run)!;
    expect(summary.querySelector('.page-status-msg')!.textContent).toContain('Continue goes to the next step');
    expect(summary.getElementById('btn-continue')).not.toBeNull();

    const resumed = run.resume();
    const sponsorship = await card(run);
    expect(wizard.step).toBe(1);
    expect(sponsorship.kind).toContain('Question 1');
    sponsorship.press('approve');
    await resumed;
    expect(value('sp')).toBe('n');
    expect(run.stopDecision?.reason).toBe('step_done');
    expect(wizard.nextClicks).toBe(1);

    await run.resume();
    expect(run.stopDecision?.reason).toBe('review_page');
    expect(wizard.submitted).toBe(false);
    expect(sent.filter((m) => m.type === 'LOG_PREFILLED_APPLICATION').length).toBe(1);
    run.cancel();
  }, 40000);

  it('the form\'s own Next at the end of a step carries the questions on to the next step', async () => {
    const wizard = mountWizard();
    mockBackground({ autoAdvancePages: false });
    const run = new ApplicationRun(ReviewPanelController);
    const started = run.start();
    await approveAll(run, 3);
    await started;

    document.querySelector<HTMLElement>('[data-automation-id="pageFooterNextButton"]')!.click();
    const sponsorship = await card(run);
    expect(wizard.step).toBe(1);
    expect(sponsorship.label).toContain('visa sponsorship');
    sponsorship.press('skip');
    await vi.waitFor(() => expect(run.isRunning).toBe(false), { timeout: 8000 });
    // A required question that was skipped is not a finished step.
    expect(run.stopDecision?.reason).toBe('needs_input');
    expect(value('sp')).toBe('');
    run.cancel();
  }, 40000);

  it('edit, skip and remember: the typed answer is written and saved, and the counts reach diagnostics without values', async () => {
    mountWizard();
    const sent = mockBackground();
    const run = new ApplicationRun(ReviewPanelController);
    const started = run.start();

    const first = await card(run);
    first.type('Augusta');
    first.shadow.querySelector<HTMLInputElement>('[data-remember]')!.checked = true;
    first.press('approve');
    (await card(run)).press('skip');
    (await card(run)).press('approve');
    await started;

    expect([value('fn'), value('ln'), value('em')]).toEqual(['Augusta', '', 'ada@example.com']);
    expect(sent.filter((m) => m.type === 'SAVE_ANSWER').map((m) => [m.payload.question, m.payload.answer])).toEqual([['First Name', 'Augusta']]);
    expect(run.stopDecision?.reason).toBe('needs_input');
    const diagnostics = (run as any).cardSummary() as string;
    expect(diagnostics).toContain('page 1: approved 1, edited 1, skipped 1, dropped 0');
    expect(diagnostics).not.toMatch(/Augusta|ada@example/);
    run.cancel();
  }, 40000);

  it('E1: when the answer cannot be saved, the next card says so and the answer is still entered', async () => {
    mountWizard();
    mockBackground({}, true);
    const run = new ApplicationRun(ReviewPanelController);
    const started = run.start();
    const first = await card(run);
    first.type('Augusta');
    first.shadow.querySelector<HTMLInputElement>('[data-remember]')!.checked = true;
    first.press('approve');
    await vi.waitFor(() => expect(value('fn')).toBe('Augusta'), { timeout: 8000 });
    const second = await card(run);
    expect(second.label).toBe('Last Name');
    expect(second.shadow.querySelector('.card-notice')!.textContent).toContain('Couldn’t save that answer');
    second.press('approve');
    (await card(run)).press('approve');
    await started;
    run.cancel();
  }, 40000);

  it('closing the panel while a card waits stops the run and writes nothing more', async () => {
    const wizard = mountWizard();
    mockBackground();
    const run = new ApplicationRun(ReviewPanelController);
    const started = run.start();
    (await card(run)).press('approve');
    const second = await card(run);
    second.shadow.getElementById('btn-close-panel')!.click();
    expect(await started).toBe('Stopped.');
    expect([value('fn'), value('ln'), value('em')]).toEqual(['Ada', '', '']);
    expect(wizard.nextClicks).toBe(0);
    expect(document.getElementById('odos-review-panel-host')).toBeNull();
  }, 40000);

  it('Next or Submit pressed while a card waits ends the questions, says why, and Continue asks the rest', async () => {
    const wizard = mountWizard();
    mockBackground();
    const run = new ApplicationRun(ReviewPanelController);
    const started = run.start();
    (await card(run)).press('approve');
    await card(run);
    expect((run as any).awaitingCard).toBe(true);
    // While a card waits, a single-page Submit is held, and an untrusted one does not end the card.
    expect((run as any).checkSinglePage(true, false)).toBe(false);
    expect(shadowOf(run)!.querySelector('[data-card]')).not.toBeNull();
    (run as any).interruptCard('Next');
    await started;

    expect([value('fn'), value('ln'), value('em')]).toEqual(['Ada', '', '']);
    expect(wizard.nextClicks).toBe(0);
    expect(run.stopDecision?.reason).toBe('needs_input');
    expect(run.stopDecision?.message).toMatch(/^Odos stopped asking because you pressed Next\. 2 required questions/);

    const resumed = run.resume();
    expect(await approveAll(run, 2)).toEqual(['Last Name', 'Email']);
    const sponsorship = await card(run);
    expect(wizard.step).toBe(1);
    sponsorship.press('approve');
    await resumed;
    expect(run.stopDecision?.reason).toBe('step_done');
    run.cancel();
  }, 40000);

  it('a trusted Submit on a single-page form while a card waits is held and ends the questions', async () => {
    mountWizard();
    mockBackground();
    const run = new ApplicationRun(ReviewPanelController);
    const started = run.start();
    await card(run);
    expect((run as any).checkSinglePage(true, true)).toBe(false);
    await started;
    expect(run.stopDecision?.message).toMatch(/^Odos stopped asking because you pressed Submit\./);
    expect(value('fn')).toBe('');
    run.cancel();
  }, 40000);

  it('E2: a step change under a waiting card ends the run instead of asking about a page that is gone', async () => {
    const wizard = mountWizard();
    mockBackground();
    const run = new ApplicationRun(ReviewPanelController);
    const started = run.start();
    (await card(run)).press('approve');
    await card(run);
    wizard.step = 1;
    wizard.render();
    expect(await started).toContain('The page changed while Odos was waiting');
    expect(run.isRunning).toBe(false);
    expect(value('sp')).toBe('');
    const panel = document.getElementById('odos-review-panel-host');
    expect(panel).not.toBeNull();
    expect(shadowOf(run)!.querySelector('[data-card], #btn-continue')).toBeNull();
    expect(shadowOf(run)!.querySelector('.page-status-msg')!.textContent).toContain('Press Fill again');
  }, 40000);

  it('E2: a new card leaves focus alone when the applicant has been typing in the form', async () => {
    mountWizard();
    mockBackground();
    const run = new ApplicationRun(ReviewPanelController);
    const started = run.start();
    const first = await card(run);
    expect(first.shadow.activeElement?.textContent).toBe('Approve');
    // jsdom cannot make the trusted key press that sets this, so the flag itself is driven.
    let typing = true;
    Object.defineProperty(run, 'typedInForm', { get: () => typing, set: () => {}, configurable: true });
    first.press('approve');
    const second = await card(run);
    expect(second.shadow.activeElement).toBeNull();
    typing = false;
    second.press('approve');
    const third = await card(run);
    expect(third.shadow.activeElement?.textContent).toBe('Approve');
    third.press('approve');
    await started;
    run.cancel();
  }, 40000);
});
