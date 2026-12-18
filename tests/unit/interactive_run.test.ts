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
  const press = (action: 'approve' | 'skip' | 'edit') => shadow.querySelector<HTMLElement>(`[data-card="${action}"]`)!.click();
  return {
    shadow,
    label: shadow.getElementById('review-heading')!.textContent,
    kind: shadow.querySelector('.question-kind')!.textContent,
    proposed: shadow.querySelector('.card-value')?.textContent,
    buttons: Array.from(shadow.querySelectorAll('.card-actions [data-card]'), (b) => b.textContent),
    press,
    /** Edit, then type: the card shows the answer until the applicant asks to change it. */
    type: (text: string) => {
      press('edit');
      const control = shadow.querySelector<HTMLInputElement | HTMLSelectElement>('.card-line input, .card-line select')!;
      control.value = text;
      control.dispatchEvent(new Event('input', { bubbles: true }));
    }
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
    expect(first.buttons).toEqual(['Approve', 'Edit', 'Skip']);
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
    expect(sponsorship.proposed).toBe('No');
    sponsorship.press('approve');
    await resumed;
    expect(value('sp')).toBe('n');
    expect(run.stopDecision?.reason).toBe('step_done');
    expect(wizard.nextClicks).toBe(1);

    await run.resume();
    expect(run.stopDecision?.reason).toBe('review_page');
    expect(wizard.submitted).toBe(false);
    // Before Submit: one review of every answer from every step, each marked with what was decided.
    const review = shadowOf(run)!;
    expect(review.getElementById('review-heading')!.textContent).toBe('Review before you submit');
    const earlier = review.getElementById('earlier-answers') as HTMLDetailsElement;
    expect(earlier.open).toBe(true);
    expect(earlier.querySelector('summary')!.textContent).toBe('4 answers from earlier steps');
    expect(Array.from(earlier.querySelectorAll('.earlier-row'), (row) => [
      row.querySelector('.field-title')!.firstChild!.textContent!.trim(), row.querySelector('.verified-value')!.textContent, row.querySelector('.answer-tag')!.textContent
    ])).toEqual([
      ['First Name', 'Ada', 'Approved'], ['Last Name', 'Lovelace', 'Approved'], ['Email', 'ada@example.com', 'Approved'],
      ['Will you now or in the future require visa sponsorship?', 'No', 'Approved']
    ]);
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

  it('edit and skip: the typed answer is written, nothing is saved during the fill, and the review marks each decision', async () => {
    mountWizard();
    const sent = mockBackground();
    const run = new ApplicationRun(ReviewPanelController);
    const started = run.start();

    (await card(run)).type('Augusta');
    (await card(run)).press('approve');
    (await card(run)).press('skip');
    (await card(run)).press('approve');
    await started;

    expect([value('fn'), value('ln'), value('em')]).toEqual(['Augusta', '', 'ada@example.com']);
    expect(sent.filter((m) => m.type === 'SAVE_ANSWER')).toEqual([]);
    expect(run.stopDecision?.reason).toBe('needs_input');
    const diagnostics = (run as any).cardSummary() as string;
    expect(diagnostics).toContain('page 1: approved 1, edited 1, skipped 1, dropped 0');
    expect(diagnostics).not.toMatch(/Augusta|ada@example/);
    const review = shadowOf(run)!;
    expect((review.getElementById('verified-answers') as HTMLDetailsElement).open).toBe(true);
    expect(Array.from(review.querySelectorAll('.verified-row'), (row) => [row.querySelector('.verified-value')!.textContent, row.querySelector('.answer-tag')!.textContent]))
      .toEqual([['Augusta', 'Edited by you'], ['ada@example.com', 'Approved']]);
    expect(review.querySelector('.field-item-empty .field-meta')!.textContent).toBe('You skipped this question. Odos suggested: Lovelace');
    run.cancel();
  }, 40000);

  it('after the application is submitted, Odos asks once about every answer the applicant changed, and saves the chosen ones', async () => {
    mountWizard();
    const sent = mockBackground();
    const run = new ApplicationRun(ReviewPanelController);
    const started = run.start();
    (await card(run)).type('Augusta');
    (await card(run)).press('approve');
    await approveAll(run, 2);
    await started;
    // Typed straight into the form after Odos filled it: asked about in the same list.
    const email = document.getElementById('em') as HTMLInputElement;
    email.value = 'augusta@example.com';

    (run as any).panel.showSubmittedNotice();
    const offer = shadowOf(run)!.getElementById('save-offer')!;
    expect(offer.querySelector('strong')!.textContent).toBe('You changed or wrote 2 answers. Remember them for next time?');
    const rows = Array.from(offer.querySelectorAll('label'), (l) => [l.querySelector('.offer-q')!.textContent, l.querySelector('.offer-a')!.textContent, l.querySelector('.offer-was')?.textContent]);
    expect(rows).toContainEqual(['First Name', 'Augusta', 'Odos suggested: Ada']);
    expect(rows).toContainEqual(['Email', 'augusta@example.com', undefined]);
    // Untick one: only the other is saved.
    Array.from(offer.querySelectorAll('label')).find((l) => l.textContent!.includes('Email'))!.querySelector('input')!.checked = false;
    const save = offer.querySelector<HTMLButtonElement>('#btn-save-answers')!;
    save.click();
    await vi.waitFor(() => expect(save.textContent).toBe('Saved 1'));
    expect(sent.filter((m) => m.type === 'SAVE_ANSWER').map((m) => [m.payload.question, m.payload.answer])).toEqual([['First Name', 'Augusta']]);
    run.cancel();
  }, 40000);

  it('E1: when the answers cannot be saved, the question stays with Retry and the answer is still on the form', async () => {
    mountWizard();
    mockBackground({}, true);
    const run = new ApplicationRun(ReviewPanelController);
    const started = run.start();
    (await card(run)).type('Augusta');
    (await card(run)).press('approve');
    await approveAll(run, 2);
    await started;
    expect(value('fn')).toBe('Augusta');

    (run as any).panel.showSubmittedNotice();
    const save = shadowOf(run)!.querySelector<HTMLButtonElement>('#btn-save-answers')!;
    save.click();
    await vi.waitFor(() => expect(save.textContent).toBe('Retry save'));
    expect(save.disabled).toBe(false);
    run.cancel();
  }, 40000);

  describe('the résumé step', () => {
    const doc = (id: string, isDefault = false) => ({ id, role: 'resume', label: id, fileName: `${id}.pdf`, fileType: 'application/pdf', fileSize: 4, isDefault });
    const withResumes = ProfileSchema.parse({ ...profile, resumes: [doc('general', true), doc('research')] });
    const application = { id: 'app-1', jobId: 'job-1', status: 'prefilled', prefilledAt: '', submittedAnswers: {}, notes: '', events: [] };
    const cv = () => document.getElementById('cv') as HTMLInputElement;
    function mount(saveFails = false) {
      document.body.innerHTML = `<form><label for="cv">Resume</label><input id="cv" name="resume" type="file" />
        <label for="fn">First Name</label><input id="fn" name="first_name" /><button type="submit">Submit application</button></form>`;
      const sent: any[] = [];
      (chrome.runtime.sendMessage as any).mockImplementation(async (msg: any) => {
        sent.push(msg);
        if (msg.type === 'GET_PAGE_DATA') return { success: true, data: { profile: withResumes, answers: [], settings: { ...DEFAULT_SETTINGS, fillMode: 'interactive' }, defaultResume: withResumes.resumes[0] } };
        if (msg.type === 'LOG_PREFILLED_APPLICATION') return { success: true, data: { job: { id: 'job-1', company: 'Acme', title: 'Engineer', url: 'x', dedupeKey: 'k', firstSeenAt: '' }, application, isDuplicate: false } };
        if (msg.type === 'SET_APPLICATION_DOCUMENT') return saveFails ? { success: false, error: 'disk full' } :
          { success: true, data: { application: { ...application, documentSelections: { [msg.role]: msg.documentId } } } };
        if (msg.type === 'GET_RESUME_BINARY') return { success: true, data: { fileName: `${msg.resumeId}.pdf`, fileType: 'application/pdf', base64Data: btoa('%PDF') } };
        return { success: true, data: {} };
      });
      return sent;
    }

    it('offers the default résumé, lets the applicant choose another saved one, and attaches the one chosen', async () => {
      const sent = mount();
      const run = new ApplicationRun(ReviewPanelController);
      const started = run.start();
      const resume = await card(run);
      expect([resume.label, resume.proposed, resume.buttons]).toEqual(['Attach: Resume', 'general.pdf', ['Attach', 'Choose another', 'Skip']]);
      expect(cv().files?.length).toBe(0);

      resume.press('edit');
      const choices = resume.shadow.querySelectorAll<HTMLInputElement>('.card-choices input');
      expect(Array.from(choices, (c) => [c.parentElement!.textContent!.trim(), c.checked])).toEqual([['general.pdf', true], ['research.pdf', false]]);
      choices[1].checked = true;
      resume.press('approve');

      const name = await card(run);
      expect(name.label).toBe('First Name');
      expect(cv().files?.[0]?.name).toBe('research.pdf');
      expect(sent.find((m) => m.type === 'SET_APPLICATION_DOCUMENT')).toMatchObject({ applicationId: 'app-1', role: 'resume', documentId: 'research' });
      name.press('approve');
      await started;
      // The review names the file that was attached, and the choice is not offered as an answer to remember.
      expect(shadowOf(run)!.querySelector('.verified-row .verified-value')!.textContent).toBe('research.pdf');
      (run as any).panel.showSubmittedNotice();
      expect(shadowOf(run)!.getElementById('save-offer')).toBeNull();
      run.cancel();
    }, 40000);

    it('Attach without choosing keeps the default; a choice that cannot be saved attaches nothing and says so', async () => {
      mount();
      let run = new ApplicationRun(ReviewPanelController);
      let started = run.start();
      (await card(run)).press('approve');
      (await card(run)).press('approve');
      await started;
      expect(cv().files?.[0]?.name).toBe('general.pdf');
      run.cancel();
      document.getElementById('odos-review-panel-host')?.remove();

      mount(true);
      run = new ApplicationRun(ReviewPanelController);
      started = run.start();
      const resume = await card(run);
      resume.press('edit');
      resume.shadow.querySelectorAll<HTMLInputElement>('.card-choices input')[1].checked = true;
      resume.press('approve');
      const name = await card(run);
      expect(name.label).toBe('First Name');
      expect(name.shadow.querySelector('.card-notice')!.textContent).toContain('Couldn’t use that file');
      expect(cv().files?.length).toBe(0);
      name.press('approve');
      await started;
      run.cancel();
    }, 40000);
  });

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
