import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ReviewPanelController } from '../../extension/src/content/ui/panel';
import { FormField } from '../../extension/src/content/adapters/types';

describe('Review Panel UI (Step 8)', () => {
  let container: HTMLDivElement;
  let input1: HTMLInputElement;
  let input2: HTMLInputElement;

  beforeEach(() => {
    document.body.innerHTML = '';
    container = document.createElement('div');
    input1 = document.createElement('input');
    input1.id = 'name_field';
    input1.value = 'Ada Lovelace';
    input2 = document.createElement('input');
    input2.id = 'question_why';
    input2.value = '';

    container.appendChild(input1);
    container.appendChild(input2);
    document.body.appendChild(container);
  });

  it('renders within a closed shadow root attached to body', () => {
    const filledFields: FormField[] = [
      {
        id: 'name_field',
        name: 'name',
        label: 'Full Name',
        type: 'text',
        element: input1,
        required: true,
        matchedValue: 'Ada Lovelace'
      }
    ];

    const emptyFields: FormField[] = [
      {
        id: 'question_why',
        name: 'why',
        label: 'Why do you want to work here?',
        type: 'text',
        element: input2,
        required: false
      }
    ];

    const panel = new ReviewPanelController({
      job: { company: 'Anthropic', title: 'Research Engineer' },
      atsName: 'Greenhouse',
      filledFields,
      emptyFields,
      onConfirmSubmitted: vi.fn()
    });

    panel.render();

    const host = document.getElementById('odos-review-panel-host');
    expect(host).not.toBeNull();
    // In closed shadow mode, host.shadowRoot is null from outside
    expect(host?.shadowRoot).toBeNull();

    // Check inner shadow content via controller reference
    const shadow = (panel as any).shadow as ShadowRoot;
    expect(shadow).not.toBeNull();
    expect(shadow.querySelector('.tool-meta')?.textContent).toContain('Research Engineer · Anthropic · Greenhouse');
    expect(shadow.querySelector('.field-list')).not.toBeNull();
    expect(shadow.querySelectorAll('.field-item').length).toBe(2);

    panel.destroy();
    expect(document.getElementById('odos-review-panel-host')).toBeNull();
  });

  it('surfaces CAPTCHA alert when CAPTCHA is detected', () => {
    const panel = new ReviewPanelController({
      job: { company: 'Palantir' },
      atsName: 'Lever',
      filledFields: [],
      emptyFields: [],
      captcha: { present: true, type: 'hCaptcha' },
      onConfirmSubmitted: vi.fn()
    });

    panel.render();

    const shadow = (panel as any).shadow as ShadowRoot;
    expect(shadow.querySelector('.captcha-alert')).not.toBeNull();
    expect(shadow.querySelector('.captcha-alert')?.textContent).toContain('hCaptcha CAPTCHA');

    panel.destroy();
  });

  it('handles undo prefill callback when requested', () => {
    const onUndo = vi.fn();
    const panel = new ReviewPanelController({
      job: { company: 'Test Company' },
      filledFields: [],
      emptyFields: [],
      onConfirmSubmitted: vi.fn(),
      onUndoPrefill: onUndo
    });

    panel.render();
    const shadow = (panel as any).shadow as ShadowRoot;
    const undoBtn = shadow.getElementById('btn-undo');
    expect(undoBtn).not.toBeNull();

    undoBtn?.click();
    expect(onUndo).toHaveBeenCalledTimes(1);

    panel.destroy();
  });

  it('toggles minimize and expand when toggle button is clicked', () => {
    const panel = new ReviewPanelController({
      job: { company: 'Google' },
      filledFields: [],
      emptyFields: [],
      onConfirmSubmitted: vi.fn()
    });

    panel.render();
    const shadow = (panel as any).shadow as ShadowRoot;

    // Initially expanded
    expect(shadow.querySelector('.odos-body')).not.toBeNull();

    // Click minimize button
    const toggleBtn = shadow.getElementById('btn-toggle-expand');
    toggleBtn?.click();

    // Now collapsed
    expect(shadow.querySelector('.odos-panel-collapsed')).not.toBeNull();
    expect(shadow.getElementById('panel-content')?.hidden).toBe(true);

    // Click again to expand
    const expandBtn = shadow.getElementById('btn-toggle-expand');
    expandBtn?.click();
    expect(shadow.querySelector('.odos-body')).not.toBeNull();

    panel.destroy();
  });

  it('dismisses panel when close button is clicked', () => {
    const panel = new ReviewPanelController({
      job: { company: 'Stripe' },
      filledFields: [],
      emptyFields: [],
      onConfirmSubmitted: vi.fn()
    });

    panel.render();
    const shadow = (panel as any).shadow as ShadowRoot;
    const closeBtn = shadow.getElementById('btn-close-panel');
    closeBtn?.click();

    expect(document.getElementById('odos-review-panel-host')).toBeNull();
  });

  it('leads with unknown questions and lets the applicant reveal and focus a verified answer', () => {
    const scrollIntoViewMock = vi.fn();
    const focusMock = vi.fn();
    input1.scrollIntoView = scrollIntoViewMock;
    input1.focus = focusMock;

    const filledFields: FormField[] = [
      {
        id: 'name_field',
        name: 'name',
        label: 'Full Name',
        type: 'text',
        element: input1,
        required: true,
        matchedValue: 'Ada Lovelace'
      }
    ];

    const emptyFields: FormField[] = [
      {
        id: 'question_why',
        name: 'why',
        label: 'Why do you want to work here?',
        type: 'text',
        element: input2,
        required: false
      }
    ];

    const panel = new ReviewPanelController({
      job: { company: 'Figma' },
      filledFields,
      emptyFields,
      onConfirmSubmitted: vi.fn()
    });

    panel.render();
    const shadow = (panel as any).shadow as ShadowRoot;
    expect(shadow.querySelector('.review-list .field-title')?.textContent).toBe('Why do you want to work here?');
    expect(shadow.querySelector('.question-kind')?.textContent).toBe('Optional question');
    expect(shadow.getElementById('review-heading')?.textContent).toBe('1 question needs review');

    const verified = shadow.querySelector<HTMLDetailsElement>('#verified-answers')!;
    expect(verified.open).toBe(false);
    verified.querySelector('summary')!.click();
    expect(verified.open).toBe(true);
    verified.querySelector<HTMLButtonElement>('button[data-go]')!.click();
    expect(scrollIntoViewMock).toHaveBeenCalled();
    expect(focusMock).toHaveBeenCalled();

    panel.destroy();
  });
  it('keeps a draft, its selection and the open editor on its question when the employer adds another field', () => {
    const draft: FormField = { id: 'why', name: 'why', label: 'Why this role?', type: 'textarea', element: input1, required: true };
    const added: FormField = { id: 'when', name: 'when', label: 'When are you available?', type: 'text', element: input2, required: true };
    const panel = new ReviewPanelController({
      job: {}, filledFields: [], emptyFields: [draft], onConfirmSubmitted: vi.fn(), onFillField: vi.fn()
    });
    panel.render();
    const shadow = (panel as any).shadow as ShadowRoot;
    shadow.querySelector<HTMLElement>('.answer-editor summary')!.click();
    const answer = shadow.querySelector('textarea')!;
    answer.value = 'My project answer';
    answer.focus();
    answer.setSelectionRange(3, 10);

    const status = { pageNumber: 1, title: '', message: 'Recheck answers', recheck: true };
    panel.refreshReview([], [added, draft], status);
    const restored = shadow.querySelector('textarea')!;
    expect(shadow.querySelector('#review-heading')?.textContent).toBe('2 questions need review');
    expect(restored.closest('details')?.open).toBe(true);
    expect(restored.value).toBe('My project answer');
    expect(shadow.activeElement).toBe(restored);
    expect([restored.selectionStart, restored.selectionEnd]).toEqual([3, 10]);
    expect(shadow.querySelector<HTMLInputElement>('.inline-answer input')?.value).toBe('');
    panel.destroy();
  });

  it('returns a narrow viewport to the form and reveals the outstanding questions on a blocked submission', () => {
    const field: FormField = { id: 'why', name: 'why', label: 'Which project?', type: 'text', element: input2, required: true };
    const originalWidth = window.innerWidth;
    const panel = new ReviewPanelController({ job: {}, filledFields: [], emptyFields: [field], onConfirmSubmitted: vi.fn() });
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 360 });
      panel.render();
      const shadow = (panel as any).shadow as ShadowRoot;
      shadow.querySelector<HTMLButtonElement>('button[data-go]')!.click();
      expect(document.activeElement).toBe(input2);
      expect(shadow.getElementById('panel-content')?.hidden).toBe(true);
      panel.refreshReview([], [field], { pageNumber: 1, title: '', message: 'Answer the required question.' }, true);
      expect(shadow.getElementById('panel-content')?.hidden).toBe(false);
      expect(shadow.querySelector('.review-list .field-title')?.textContent).toBe('Which project?');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
      panel.destroy();
    }
  });

});

describe('one review panel for the whole run', () => {
  const field = (label: string, extra: Partial<FormField> = {}): FormField => {
    const element = document.createElement('input');
    document.body.appendChild(element);
    return { id: label, name: label, label, type: 'text', element, required: true, ...extra };
  };
  const open = (empty: FormField[]) => {
    const panel = new ReviewPanelController({ job: {}, filledFields: [], emptyFields: empty, onConfirmSubmitted: vi.fn() });
    panel.render();
    return { panel, shadow: (panel as any).shadow as ShadowRoot };
  };

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('keeps the same host and stays minimized when the next step is shown', () => {
    const { panel, shadow } = open([field('First question')]);
    const host = document.getElementById('odos-review-panel-host');
    shadow.getElementById('btn-toggle-expand')!.click();

    panel.update({ job: {}, filledFields: [], emptyFields: [field('Second question'), field('Third question')], onConfirmSubmitted: vi.fn() });

    expect(document.querySelectorAll('#odos-review-panel-host').length).toBe(1);
    expect(document.getElementById('odos-review-panel-host')).toBe(host);
    expect(shadow.getElementById('panel-content')!.hidden).toBe(true);
    expect(shadow.querySelector('.field-list')!.textContent).toContain('Second question');
    expect(shadow.querySelector('.field-list')!.textContent).not.toContain('First question');
    // Minimized, the header says what is waiting.
    expect(shadow.querySelector('.panel-context')!.textContent).toBe('2 questions need review');
  });

  it('hides the previous step while Odos is working and returns to the review afterwards', () => {
    const { panel, shadow } = open([field('First question')]);
    panel.setStatus({ pageNumber: 2, title: 'Experience', message: 'Filling in your saved answers…', working: true });
    expect(shadow.querySelector('.field-list')).toBeNull();
    expect(shadow.querySelector('[role="status"]')!.textContent).toBe('Filling in your saved answers…');
    expect(shadow.querySelector('.odos-panel')!.getAttribute('aria-busy')).toBe('true');

    panel.update({ job: {}, filledFields: [], emptyFields: [field('Second question')], onConfirmSubmitted: vi.fn() });
    expect(shadow.querySelector('.field-list')!.textContent).toContain('Second question');
    expect(shadow.querySelector('.odos-panel')!.hasAttribute('aria-busy')).toBe(false);
  });

  it('returns to the page when a single-page application replaces the body', () => {
    const { panel } = open([field('First question')]);
    const host = document.getElementById('odos-review-panel-host');
    document.body.innerHTML = '<main></main>';
    panel.update({ job: {}, filledFields: [], emptyFields: [], onConfirmSubmitted: vi.fn() });
    expect(document.getElementById('odos-review-panel-host')).toBe(host);
  });

  it('scrolls to a custom dropdown without focusing it, which would open its menu', () => {
    const dropdown = field('Country', { type: 'combobox' });
    const text = field('City');
    const focusDropdown = vi.spyOn(dropdown.element, 'focus');
    const focusText = vi.spyOn(text.element, 'focus');
    const { shadow } = open([dropdown, text]);
    shadow.querySelectorAll<HTMLButtonElement>('button[data-go]').forEach(button => button.click());
    expect(focusDropdown).not.toHaveBeenCalled();
    expect(focusText).toHaveBeenCalled();
  });

  it('asks a question, marks a suggestion without choosing it, and resolves with the applicant’s choice', async () => {
    const { panel, shadow } = open([field('First question')]);
    shadow.getElementById('btn-toggle-expand')!.click();
    const answer = panel.ask({ title: 'Which details should Odos use?', choices: [
      { id: 'primary', label: 'United States', detail: 'Austin, TX' },
      { id: 'ca', label: 'Canada', detail: 'Toronto, ON', suggested: true }
    ] });
    // A question blocks the run: it reopens a minimized panel and replaces the review.
    expect(shadow.getElementById('panel-content')!.hidden).toBe(false);
    expect(shadow.querySelector('.field-list')).toBeNull();
    const choices = [...shadow.querySelectorAll<HTMLElement>('[data-choice]')];
    expect(choices.map(choice => choice.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['United States Austin, TX', 'Canada Matches this job’s location Toronto, ON']);
    // A status update while waiting must not replace the question.
    panel.setStatus({ pageNumber: 1, title: '', message: 'Filling…', working: true });
    expect(shadow.querySelectorAll('[data-choice]').length).toBe(2);

    shadow.querySelector<HTMLElement>('[data-choice="primary"]')!.click();
    expect(await answer).toBe('primary');
    expect(shadow.querySelector('[data-choice]')).toBeNull();
  });

  it('resolves an unanswered question with null when the panel is closed, and shows which set is in use', async () => {
    const { panel, shadow } = open([]);
    const answer = panel.ask({ title: 'Which details?', choices: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
    shadow.getElementById('btn-close-panel')!.click();
    expect(await answer).toBeNull();

    const onChange = vi.fn();
    panel.update({ job: {}, filledFields: [], emptyFields: [], onConfirmSubmitted: vi.fn(), profileSet: { label: 'Canada', onChange } });
    const next = (panel as any).shadow as ShadowRoot;
    expect(next.querySelector('.set-line')!.textContent).toContain('Filling from: Canada');
    next.getElementById('btn-change-set')!.click();
    expect(onChange).toHaveBeenCalledOnce();
  });
});
