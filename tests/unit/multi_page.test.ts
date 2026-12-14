import { ReviewPanelController } from '../../extension/src/content/ui/panel';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  isSafeToAdvance,
  clickAdvanceButton,
  createNavigator,
  SINGLE_PAGE_NAVIGATOR,
  waitForPageChange
} from '../../extension/src/core/navigation';
import { WorkdayAdapter } from '../../extension/src/content/adapters/workday';
import { GreenhouseAdapter } from '../../extension/src/content/adapters/greenhouse';
import { LeverAdapter } from '../../extension/src/content/adapters/lever';
import { AshbyAdapter } from '../../extension/src/content/adapters/ashby';
import { GenericAdapter } from '../../extension/src/content/adapters/generic';
import { ApplicationRun, decideNextStep, PageRecord } from '../../extension/src/content/run/applicationRun';
import { DEFAULT_PROFILE, ProfileSchema } from '../../extension/src/core/models';
import { DEFAULT_SETTINGS, normalizeSettings } from '../../extension/src/core/settings';

/** These runs exercise fill-then-review, which is no longer the default. */
const REVIEW_SETTINGS = { ...DEFAULT_SETTINGS, fillMode: 'review' as const };
import { FormField } from '../../extension/src/content/adapters/types';

const profile = ProfileSchema.parse({
  ...DEFAULT_PROFILE,
  contact: { ...DEFAULT_PROFILE.contact, firstName: 'Ada', lastName: 'Lovelace', fullName: 'Ada Lovelace', email: 'ada@example.com' },
  workAuthorization: { authorizedCountries: ['United States'], requiresSponsorship: false }
});

function page(fields: FormField[]): PageRecord {
  return { index: 1, title: '', fill: { fields, snapshots: new Map(), filledFields: [], emptyFields: [], fieldValuesSnapshot: {}, verifiedCount: 0, unverifiedCount: 0 } };
}

describe('Advance safety', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('only Next/Continue controls that are not form submits are clickable', () => {
    document.body.innerHTML = `
      <form>
        <button type="button" id="a">Save and Continue</button>
        <button type="button" id="b">Next</button>
        <button type="submit" id="c">Next</button>
        <button id="d">Continue</button>
        <button type="button" id="e">Submit</button>
        <button type="button" id="f">Review and Submit</button>
        <button type="button" id="g" disabled>Next</button>
      </form>`;
    const ok = (id: string) => isSafeToAdvance(document.getElementById(id)!);
    expect(ok('a')).toBe(true);
    expect(ok('b')).toBe(true);
    expect(ok('c')).toBe(false); // posts the form
    expect(ok('d')).toBe(false); // <button> without type in a form is a submit button
    expect(ok('e')).toBe(false);
    expect(ok('f')).toBe(false);
    expect(ok('g')).toBe(false);
  });

  it('clickAdvanceButton refuses unsafe controls and cancels any submission a click triggers', () => {
    document.body.innerHTML = `<form id="f"><button type="button" id="next">Next</button><button type="submit" id="sub">Submit</button></form>`;
    const form = document.getElementById('f') as HTMLFormElement;
    const submitted = vi.fn();
    form.addEventListener('submit', submitted);
    // A page script that submits the form from the Next handler must still not submit.
    document.getElementById('next')!.addEventListener('click', () => form.requestSubmit());
    clickAdvanceButton(document.getElementById('next')!);
    expect(submitted).not.toHaveBeenCalled();
    expect(() => clickAdvanceButton(document.getElementById('sub')!)).toThrow(/Refusing/);
  });
});

describe('Navigators per adapter', () => {
  it('Greenhouse, Lever and Ashby are single-page; Workday and Generic are multi-page', () => {
    expect(new GreenhouseAdapter().navigation).toBe(SINGLE_PAGE_NAVIGATOR);
    expect(new LeverAdapter().navigation).toBe(SINGLE_PAGE_NAVIGATOR);
    expect(new AshbyAdapter().navigation).toBe(SINGLE_PAGE_NAVIGATOR);
    expect(new WorkdayAdapter().navigation.multiPage).toBe(true);
    expect(new GenericAdapter().navigation.multiPage).toBe(true);
  });

  it('Workday: footer button advances; Review step and a Submit footer are final', () => {
    const nav = new WorkdayAdapter().navigation;
    document.body.innerHTML = `
      <ol><li data-automation-id="progressBarActiveStep">current step 2 of 6 My Experience</li></ol>
      <button type="button" data-automation-id="pageFooterNextButton">Save and Continue</button>`;
    expect(nav.findNextButton(document)?.textContent).toBe('Save and Continue');
    expect(nav.isFinalPage(document)).toBe(false);
    expect(nav.pageTitle(document)).toContain('My Experience');

    document.body.innerHTML = `
      <ol><li data-automation-id="progressBarActiveStep">current step 6 of 6 Review</li></ol>
      <button type="button" data-automation-id="pageFooterNextButton">Submit</button>`;
    expect(nav.isFinalPage(document)).toBe(true);
  });

  it('Generic: finds the last Next on the page, treats a lone Submit as final, reports errors', () => {
    const nav = createNavigator();
    document.body.innerHTML = `<a href="#">Next article</a><div role="alert">Phone is required</div><button type="button">Previous</button><button type="button">Continue</button>`;
    expect(nav.findNextButton(document)?.textContent).toBe('Continue');
    expect(nav.validationErrors(document)).toEqual(['Phone is required']);
    document.body.innerHTML = `<button type="submit">Submit application</button>`;
    expect(nav.findNextButton(document)).toBeNull();
    expect(nav.isFinalPage(document)).toBe(true);
  });

  it('waitForPageChange resolves when the step signature changes', async () => {
    const nav = createNavigator({ stepSelector: '#step' });
    document.body.innerHTML = '<div id="step">Step 1</div>';
    const before = nav.pageSignature(document);
    setTimeout(() => (document.getElementById('step')!.textContent = 'Step 2'), 200);
    expect(await waitForPageChange(nav, document, before, 2000, 50)).toBe(true);
    expect(await waitForPageChange(nav, document, nav.pageSignature(document), 300, 50)).toBe(false);
  });
});

describe('decideNextStep', () => {
  const wd = new WorkdayAdapter();
  const opts = { autoAdvance: true, pageLimitReached: false };

  it('single-page ATS stops with single_page', () => {
    document.body.innerHTML = '';
    expect(decideNextStep(new LeverAdapter(), page([]), opts).reason).toBe('single_page');
  });

  it('stops for unanswered required fields, then advances once they are answered', () => {
    document.body.innerHTML = `<input id="q" required /><button type="button" data-automation-id="pageFooterNextButton">Next</button>`;
    const el = document.getElementById('q') as HTMLInputElement;
    const field: FormField = { id: 'q', name: 'q', label: 'Q', type: 'text', element: el, required: true };
    expect(decideNextStep(wd, page([field]), opts).reason).toBe('needs_input');
    el.value = 'answered';
    expect(decideNextStep(wd, page([field]), opts).action).toBe('advance');
  });

  it('stops on validation errors, a submit-type Next, the page limit, and when auto-advance is off', () => {
    document.body.innerHTML = `<div data-automation-id="errorMessage">Error: Required</div><button type="button" data-automation-id="pageFooterNextButton">Next</button>`;
    expect(decideNextStep(wd, page([]), opts).reason).toBe('validation_errors');

    document.body.innerHTML = `<form><button type="submit">Next</button></form>`;
    expect(decideNextStep(new GenericAdapter(), page([]), opts).reason).toBe('manual_next');

    document.body.innerHTML = `<button type="button" data-automation-id="pageFooterNextButton">Next</button>`;
    expect(decideNextStep(wd, page([]), { autoAdvance: true, pageLimitReached: true }).reason).toBe('page_limit');
    expect(decideNextStep(wd, page([]), { autoAdvance: false, pageLimitReached: false }).reason).toBe('auto_advance_off');
  });

  it('settings normalize bad values to defaults', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({ autoAdvancePages: false, maxPagesPerRun: 999 })).toEqual({ ...DEFAULT_SETTINGS, autoAdvancePages: false });
  });

  it('asking first is the default, also for settings saved before the choice existed, and a valid choice is kept', () => {
    expect(DEFAULT_SETTINGS.fillMode).toBe('interactive');
    expect(normalizeSettings({ autoAdvancePages: true, maxPagesPerRun: 12 }).fillMode).toBe('interactive');
    expect(normalizeSettings({ fillMode: 'review' }).fillMode).toBe('review');
    expect(normalizeSettings({ fillMode: 'everything' }).fillMode).toBe('interactive');
  });
});

/**
 * A three-step Workday-like wizard rendered in place (single-page app, no reloads):
 *   My Information -> Application Questions -> Review (footer reads Submit).
 */
function mountWizard(opts: { requireUnknown?: boolean } = {}) {
  const steps = [
    `<div data-automation-id="formField-legalNameSection_firstName"><label for="fn">First Name*</label><input id="fn" data-automation-id="legalNameSection_firstName" required /></div>
     <div data-automation-id="formField-legalNameSection_lastName"><label for="ln">Last Name*</label><input id="ln" data-automation-id="legalNameSection_lastName" required /></div>
     <div data-automation-id="formField-email"><label for="em">Email*</label><input id="em" type="email" data-automation-id="email" required /></div>`,
    `<div data-automation-id="formField-sponsor"><label for="sp">Will you now or in the future require visa sponsorship?*</label>
       <select id="sp" required><option value="">Select One</option><option value="y">Yes</option><option value="n">No</option></select></div>
     ${opts.requireUnknown ? `<div data-automation-id="formField-clearance"><label for="cl">Do you hold an active TS/SCI clearance?*</label><input id="cl" required /></div>` : ''}`,
    `<h2>Review</h2><p>Everything looks good.</p>`
  ];
  const titles = ['My Information', 'Application Questions', 'Review'];
  const state = { step: 0, submitted: false, nextClicks: 0 };
  const render = () => {
    const last = state.step === steps.length - 1;
    document.body.innerHTML = `
      <div data-automation-id="jobPostingHeader"><h2 data-automation-id="jobTitle">Software Engineer</h2></div>
      <ol><li data-automation-id="progressBarActiveStep">current step ${state.step + 1} of 3 ${titles[state.step]}</li></ol>
      <div data-automation-id="form-page">${steps[state.step]}</div>
      <button type="button" data-automation-id="pageFooterNextButton">${last ? 'Submit' : 'Save and Continue'}</button>`;
    document.querySelector('[data-automation-id="pageFooterNextButton"]')!.addEventListener('click', () => {
      if (last) {
        state.submitted = true;
        return;
      }
      state.nextClicks++;
      // Workday validates required fields before moving on.
      const missing = Array.from(document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[required]')).some((i) => !i.value);
      if (missing) return;
      setTimeout(() => {
        state.step++;
        render();
      }, 100);
    });
  };
  render();
  return state;
}

function mockBackground(overrides: Record<string, unknown> = {}) {
  const sent: any[] = [];
  (chrome.runtime.sendMessage as any).mockImplementation(async (msg: any) => {
    sent.push(msg);
    if (msg.type in overrides) return { success: true, data: overrides[msg.type] };
    switch (msg.type) {
      case 'GET_PAGE_DATA':
        return { success: true, data: { profile, answers: [], settings: REVIEW_SETTINGS } };
      case 'LOG_PREFILLED_APPLICATION':
        return {
          success: true,
          data: {
            job: { id: 'job-1', company: 'Acme', title: 'Software Engineer', url: 'x', dedupeKey: 'k', firstSeenAt: '' },
            application: { id: 'app-1', jobId: 'job-1', status: 'prefilled', prefilledAt: '', submittedAnswers: {}, notes: '', events: [] },
            isDuplicate: false
          }
        };
      default:
        return { success: true, data: {} };
    }
  });
  return sent;
}

describe('ApplicationRun through a Workday-style wizard', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.getElementById('odos-review-panel-host')?.remove();
  });

  it('fills each step, advances, stops at Review, and never clicks Submit', async () => {
    const wizard = mountWizard();
    const sent = mockBackground();
    const run = new ApplicationRun(ReviewPanelController);
    const status = await run.start();

    expect(wizard.submitted).toBe(false);
    expect(wizard.nextClicks).toBe(2);
    expect(run.stopDecision?.reason).toBe('review_page');
    expect(status).toMatch(/across 3 pages/);
    // Continuation armed before each advance and cleared once the step changed in place
    expect(sent.filter((m) => m.type === 'ARM_CONTINUATION').length).toBe(2);
    expect(sent.filter((m) => m.type === 'DISARM_CONTINUATION').length).toBeGreaterThanOrEqual(2);
    // One application record for the whole wizard
    expect(sent.filter((m) => m.type === 'LOG_PREFILLED_APPLICATION').length).toBe(1);
    run.cancel();
  }, 30000);

  it.each(['new run', 'submitted continuation', 'continuation with a manual submission'])(
    'stops a %s for an already-submitted job before filling or advancing',
    async scenario => {
      const wizard = mountWizard();
      const job = { id: 'saved-job', url: 'https://example.wd1.myworkdayjobs.com/Careers/job/Engineer_R123' };
      const app = { id: 'saved-app', jobId: job.id, status: scenario === 'submitted continuation' ? 'submitted' : 'prefilled' };
      const sent = mockBackground({
        LOG_PREFILLED_APPLICATION: { alreadyApplied: true, isDuplicate: true },
        GET_APPLICATION: { application: app, job },
        GET_SUBMISSION_MARKER: { submittedAt: scenario === 'continuation with a manual submission' ? new Date().toISOString() : null },
      });
      const run = new ApplicationRun(ReviewPanelController);
      const continuation = { applicationId: app.id, jobId: job.id, adapterId: 'workday', pageIndex: 1, submittedSoFar: {} };
      await run.start(scenario === 'new run' ? undefined : continuation);
      expect(run.stopDecision?.reason).toBe('already_applied');
      await run.resume();
      expect((document.getElementById('fn') as HTMLInputElement).value).toBe('');
      expect(wizard.nextClicks).toBe(0);
      expect(wizard.submitted).toBe(false);
      expect(sent.some(m => m.type === 'ARM_CONTINUATION' || m.type === 'LOG_SUBMISSION')).toBe(false);
      if (scenario !== 'new run') expect(sent.some(m => m.type === 'LOG_PREFILLED_APPLICATION')).toBe(false);
      run.cancel();
    }
  );

  it('stops on a step with an unanswerable required question, then Continue moves on', async () => {
    const wizard = mountWizard({ requireUnknown: true });
    mockBackground();
    const run = new ApplicationRun(ReviewPanelController);
    await run.start();
    expect(run.stopDecision?.reason).toBe('needs_input');
    expect(wizard.step).toBe(1);
    expect((document.getElementById('sp') as HTMLSelectElement).value).toBe('n');

    // The user answers, then presses Continue in the panel.
    (document.getElementById('cl') as HTMLInputElement).value = 'No';
    await run.resume();
    expect(wizard.step).toBe(2);
    expect(run.stopDecision?.reason).toBe('review_page');
    expect(wizard.submitted).toBe(false);
    run.cancel();
  }, 30000);
});

describe('Choosing which set of details an application uses', () => {
  const twoSets = ProfileSchema.parse({
    ...profile,
    primarySetLabel: 'United States',
    sets: [{ id: 'canada', label: 'Canada', data: { contact: { phone: '+1 416 555 0100', address: { city: 'Toronto', state: 'ON', country: 'Canada' } }, workAuthorization: { authorizedCountries: ['Canada'], requiresSponsorship: true } } }]
  });
  const application = { id: 'app-1', jobId: 'job-1', status: 'prefilled', prefilledAt: '', submittedAnswers: {}, notes: '', events: [] };
  const job = { id: 'job-1', company: 'Acme', title: 'Software Engineer', location: 'Toronto, ON', url: 'x', dedupeKey: 'k', firstSeenAt: '' };
  const panelRoot = (run: ApplicationRun) => (run as any).panel?.shadow as ShadowRoot | undefined;

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('asks before typing anything, suggests without choosing, and fills from the set the applicant picks', async () => {
    const wizard = mountWizard();
    const sent = mockBackground({
      GET_PAGE_DATA: { profile: twoSets, answers: [], settings: REVIEW_SETTINGS },
      LOG_PREFILLED_APPLICATION: { job, application, isDuplicate: false },
      SET_APPLICATION_PROFILE_SET: { application: { ...application, profileSetId: 'canada' } }
    });
    const run = new ApplicationRun(ReviewPanelController);
    const finished = run.start();
    await vi.waitFor(() => expect(panelRoot(run)?.querySelector('[data-choice]')).toBeTruthy());

    const shadow = panelRoot(run)!;
    expect(shadow.getElementById('review-heading')!.textContent).toBe('Which profile should Odos use?');
    expect([...shadow.querySelectorAll('[data-choice]')].map(b => (b as HTMLElement).dataset.choice)).toEqual(['primary', 'canada']);
    // The job is in Ontario: the Canadian set is marked, and still nothing is filled.
    expect(shadow.querySelector('[data-choice="canada"]')!.textContent).toContain('Matches this job');
    expect(shadow.querySelector('[data-choice="primary"]')!.textContent).not.toContain('Matches this job');
    await new Promise(resolve => setTimeout(resolve, 300));
    expect((document.getElementById('fn') as HTMLInputElement).value).toBe('');
    expect(wizard.nextClicks).toBe(0);

    shadow.querySelector<HTMLElement>('[data-choice="canada"]')!.click();
    await finished;
    expect(sent.find(m => m.type === 'SET_APPLICATION_PROFILE_SET')).toMatchObject({ applicationId: 'app-1', profileSetId: 'canada' });
    expect(run.stopDecision?.reason).toBe('review_page');
    expect(panelRoot(run)!.querySelector('.set-line')!.textContent).toContain('Canada');
    expect(wizard.submitted).toBe(false);
    run.cancel();
  }, 30000);

  it('a profile with its own résumé: the choice names each résumé, and the chosen profile\'s file is the one attached', async () => {
    document.body.innerHTML = `<form><label for="fn">First Name</label><input id="fn" name="first_name" />
      <label for="cv">Resume</label><input id="cv" name="resume" type="file" /><button type="submit">Submit application</button></form>`;
    const doc = (id: string, fileName: string, isDefault = false) => ({ id, role: 'resume', label: fileName, fileName, fileType: 'application/pdf', fileSize: 4, isDefault });
    const withResumes = ProfileSchema.parse({
      ...profile,
      primarySetLabel: 'General',
      resumes: [doc('general', 'general.pdf', true), doc('backend', 'backend.pdf')],
      sets: [{ id: 'be', label: 'Backend roles', documents: { resume: 'backend' } }]
    });
    const sent: any[] = [];
    (chrome.runtime.sendMessage as any).mockImplementation(async (msg: any) => {
      sent.push(msg);
      if (msg.type === 'GET_PAGE_DATA') return { success: true, data: { profile: withResumes, answers: [], settings: REVIEW_SETTINGS, defaultResume: withResumes.resumes[0] } };
      if (msg.type === 'LOG_PREFILLED_APPLICATION') return { success: true, data: { job: { ...job, location: '' }, application, isDuplicate: false } };
      if (msg.type === 'SET_APPLICATION_PROFILE_SET') return { success: true, data: { application: { ...application, profileSetId: msg.profileSetId } } };
      if (msg.type === 'GET_RESUME_BINARY') return { success: true, data: { fileName: `${msg.resumeId}.pdf`, fileType: 'application/pdf', base64Data: btoa('%PDF') } };
      return { success: true, data: {} };
    });
    const run = new ApplicationRun(ReviewPanelController);
    const finished = run.start();
    await vi.waitFor(() => expect(panelRoot(run)?.querySelector('[data-choice]')).toBeTruthy());
    const shadow = panelRoot(run)!;
    expect([...shadow.querySelectorAll('[data-choice]')].map(b => [b.querySelector('.field-title')!.textContent!.trim(), b.querySelector('.verified-value')?.textContent]))
      .toEqual([['General', 'general.pdf'], ['Backend roles', 'backend.pdf']]);
    // No file is fetched or attached before the applicant has picked a profile.
    expect(sent.some(m => m.type === 'GET_RESUME_BINARY')).toBe(false);

    shadow.querySelector<HTMLElement>('[data-choice="be"]')!.click();
    await finished;
    expect(sent.filter(m => m.type === 'GET_RESUME_BINARY').map(m => m.resumeId)).toEqual(['backend']);
    expect((document.getElementById('cv') as HTMLInputElement).files?.[0]?.name).toBe('backend.pdf');
    // The profile changed only the résumé: the name still comes from the shared details.
    expect((document.getElementById('fn') as HTMLInputElement).value).toBe(profile.contact.firstName);
    expect(panelRoot(run)!.querySelector('.set-line')!.textContent).toContain('Profile: Backend roles');

    // Change: the other profile's résumé replaces the one Odos attached.
    panelRoot(run)!.querySelector<HTMLElement>('#btn-change-set')!.click();
    await vi.waitFor(() => expect(panelRoot(run)?.querySelector('[data-choice="primary"]')).toBeTruthy());
    panelRoot(run)!.querySelector<HTMLElement>('[data-choice="primary"]')!.click();
    await vi.waitFor(() => expect((document.getElementById('cv') as HTMLInputElement).files?.[0]?.name).toBe('general.pdf'));
    await vi.waitFor(() => expect(panelRoot(run)!.querySelector('.set-line')!.textContent).toContain('Profile: General'));
    run.cancel();
  }, 30000);

  it('answers country-specific questions from the chosen set and does not ask again on a later run', async () => {
    mountWizard({ requireUnknown: true });
    const sent = mockBackground({
      GET_PAGE_DATA: { profile: twoSets, answers: [], settings: REVIEW_SETTINGS },
      LOG_PREFILLED_APPLICATION: { job, application: { ...application, profileSetId: 'canada' }, isDuplicate: true }
    });
    const run = new ApplicationRun(ReviewPanelController);
    await run.start();
    // The shared profile says no sponsorship; the Canadian set says yes.
    expect((document.getElementById('sp') as HTMLSelectElement).value).toBe('y');
    expect(sent.some(m => m.type === 'SET_APPLICATION_PROFILE_SET')).toBe(false);
    run.cancel();
  }, 30000);

  it('replaces the answers that came from the old set when the applicant changes it on a step', async () => {
    mountWizard({ requireUnknown: true });
    const sent = mockBackground({
      GET_PAGE_DATA: { profile: twoSets, answers: [], settings: REVIEW_SETTINGS },
      LOG_PREFILLED_APPLICATION: { job, application: { ...application, profileSetId: 'primary' }, isDuplicate: true },
      SET_APPLICATION_PROFILE_SET: { application: { ...application, profileSetId: 'canada' } }
    });
    const run = new ApplicationRun(ReviewPanelController);
    await run.start();
    const clearance = document.getElementById('cl') as HTMLInputElement;
    clearance.value = 'typed by the applicant';
    expect((document.getElementById('sp') as HTMLSelectElement).value).toBe('n');
    expect(panelRoot(run)!.querySelector('.set-line')!.textContent).toContain('United States');

    panelRoot(run)!.getElementById('btn-change-set')!.click();
    await vi.waitFor(() => expect(panelRoot(run)?.querySelector('[data-choice]')).toBeTruthy());
    panelRoot(run)!.querySelector<HTMLElement>('[data-choice="canada"]')!.click();
    await vi.waitFor(() => expect(panelRoot(run)?.querySelector('.set-line')?.textContent).toContain('Canada'));

    expect((document.getElementById('sp') as HTMLSelectElement).value).toBe('y');
    expect(clearance.value).toBe('typed by the applicant');
    expect(sent.find(m => m.type === 'SET_APPLICATION_PROFILE_SET')).toMatchObject({ profileSetId: 'canada' });
    run.cancel();
  }, 30000);

  it('stops without filling when the applicant closes the question', async () => {
    mountWizard();
    mockBackground({ GET_PAGE_DATA: { profile: twoSets, answers: [], settings: REVIEW_SETTINGS }, LOG_PREFILLED_APPLICATION: { job, application, isDuplicate: false } });
    const run = new ApplicationRun(ReviewPanelController);
    const finished = run.start();
    await vi.waitFor(() => expect(panelRoot(run)?.querySelector('[data-choice]')).toBeTruthy());
    panelRoot(run)!.getElementById('btn-close-panel')!.click();
    await finished;
    expect((document.getElementById('fn') as HTMLInputElement).value).toBe('');
    expect(document.getElementById('odos-review-panel-host')).toBeNull();
  });

  it('does not ask an applicant who keeps a single set of details', async () => {
    mountWizard();
    const sent = mockBackground();
    const run = new ApplicationRun(ReviewPanelController);
    await run.start();
    expect(sent.some(m => m.type === 'SET_APPLICATION_PROFILE_SET')).toBe(false);
    expect(panelRoot(run)!.querySelector('.set-line')).toBeNull();
    run.cancel();
  }, 30000);
});

