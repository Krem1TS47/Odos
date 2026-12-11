import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApplicationRun } from '../../extension/src/content/run/applicationRun';
import { ReviewPanelController } from '../../extension/src/content/ui/panel';
import { ProfileSchema } from '../../extension/src/core/models';
import { DEFAULT_SETTINGS } from '../../extension/src/core/settings';

/** These runs exercise fill-then-review, which is no longer the default. */
const REVIEW_SETTINGS = { ...DEFAULT_SETTINGS, fillMode: 'review' as const };

let run: ApplicationRun;
let panel: ShadowRoot;
class Review extends ReviewPanelController {
  override render() {
    super.render();
    panel = (this as unknown as { shadow: ShadowRoot }).shadow;
  }
}

function setup(content: string, onArm?: () => void) {
  document.body.innerHTML = '<li aria-current="step">My Information</li><main data-automation-id="form-page">' + content +
    '</main><button data-automation-id="pageFooterNextButton" type="button">Next</button>';
  const next = document.querySelector<HTMLButtonElement>('[data-automation-id="pageFooterNextButton"]')!;
  const advance = vi.fn(() => {
    document.body.innerHTML = '<li aria-current="step">Review</li><button data-automation-id="pageFooterNextButton">Submit</button>';
  });
  next.addEventListener('click', advance);
  const profile = ProfileSchema.parse({ contact: { firstName: 'Ada' } });
  vi.mocked(chrome.runtime.sendMessage as any).mockImplementation(async (m: any) => {
    if (m.type === 'GET_PAGE_DATA') return { success: true, data: { profile, answers: [], settings: REVIEW_SETTINGS } };
    if (m.type === 'LOG_PREFILLED_APPLICATION') return { success: true, data: { job: { id: 'job', company: 'Example' }, application: { id: 'app', jobId: 'job' } } };
    if (m.type === 'ARM_CONTINUATION') onArm?.();
    return { success: true, data: {} };
  });
  run = new ApplicationRun(Review);
  return advance;
}
afterEach(() => { run?.cancel(); document.body.replaceChildren(); });

describe('Workday checks each visible question before Next', () => {
  it.each([false, true])('reopens a delayed rollback, including a replaced control (%s)', async replace => {
    const advance = setup('<label>First name<input required id="first"></label>');
    const original = document.querySelector<HTMLInputElement>('#first')!;
    original.addEventListener('input', () => setTimeout(() => {
      const live = replace ? original.cloneNode() as HTMLInputElement : original;
      if (replace) original.replaceWith(live);
      live.value = 'Former name';
    }, 180), { once: true });
    await run.start();
    expect(advance).not.toHaveBeenCalled();
    expect(panel.textContent).toContain('The form changed this answer');
    expect(panel.textContent).toContain('Former name');
    await run.resume();
    expect(advance).not.toHaveBeenCalled();
    panel.querySelector<HTMLButtonElement>('[data-accept]')!.click();
    await run.resume();
    expect(advance).toHaveBeenCalledOnce();
    expect(run.stopDecision?.reason).toBe('review_page');
  });

  it('catches a new required question that arrives while the next-page record is being saved', async () => {
    const advance = setup('<label>First name<input></label>', () => {
      if (!document.querySelector('#badge')) {
        document.querySelector('main')!.insertAdjacentHTML('beforeend',
          '<fieldset aria-required="true"><legend>Do you hold an access badge?</legend><button id="badge" type="button" role="checkbox" aria-checked="false">Badge</button></fieldset>');
      }
    });
    await run.start();
    expect(advance).not.toHaveBeenCalled();
    expect(run.stopDecision?.reason).toBe('needs_input');
    expect(panel.textContent).toContain('Do you hold an access badge?');
    await run.resume();
    expect(advance).not.toHaveBeenCalled();
    document.querySelector('#badge')!.setAttribute('aria-checked', 'true');
    await run.resume();
    expect(advance).toHaveBeenCalledOnce();
  });

  it('detects a nonempty replacement at the last check before Next', async () => {
    const advance = setup('<label>First name<input></label>', () => {
      document.querySelector('input')!.value = 'Old value';
    });
    await run.start();
    expect(advance).not.toHaveBeenCalled();
    expect(run.currentPage?.fill.fields[0]).toMatchObject({ matchedValue: 'Ada', statusReason: 'value_not_retained' });
  });

  it('keeps an answered question in review if Workday removes it completely', async () => {
    const advance = setup('<label>First name<input id="first"></label><label>Last name<input value="Existing"></label>');
    document.querySelector('#first')!.addEventListener('input', event => {
      const input = event.target as HTMLElement;
      setTimeout(() => input.closest('label')?.remove(), 180);
    }, { once: true });
    await run.start();
    expect(advance).not.toHaveBeenCalled();
    expect(panel.textContent).toContain('Workday removed this question');
    expect(panel.textContent).toContain('First name');
    await run.resume();
    expect(advance).not.toHaveBeenCalled();
    panel.querySelector<HTMLButtonElement>('[data-accept]')!.click();
    await run.resume();
    expect(advance).toHaveBeenCalledOnce();
  });

  it('provides per-question confirmation for a required widget whose value cannot be read', async () => {
    const advance = setup('<div data-automation-id="formField-newWidget" aria-required="true"><label>Choose a design sample</label><canvas tabindex="0"></canvas></div>');
    await run.start();
    expect(advance).not.toHaveBeenCalled();
    expect(panel.textContent).toContain('Choose a design sample');
    await run.resume();
    expect(advance).not.toHaveBeenCalled();
    panel.querySelector<HTMLButtonElement>('[data-accept]')!.click();
    await run.resume();
    expect(advance).toHaveBeenCalledOnce();
  });
});
