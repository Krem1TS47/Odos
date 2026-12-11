import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ReviewPanelController, bubbleText } from '../../extension/src/content/ui/panel';
import { PANEL_CSS } from '../../extension/src/content/ui/panel.styles';
import type { FormField } from '../../extension/src/content/adapters/types';
import type { Proposal } from '../../extension/src/content/proposal';

const field = (label: string, extra: Partial<FormField> = {}): FormField => {
  const element = document.createElement('input');
  document.body.appendChild(element);
  return { id: label, name: label, label, type: 'text', element, required: true, ...extra };
};
const one = (f: FormField, value: string | null, kind: Proposal['kind'] = 'answer'): Proposal =>
  ({ fields: [f], values: [value], sources: [value ? 'profile' : undefined], kind });
const open = (options: Record<string, unknown> = {}) => {
  const panel = new ReviewPanelController({ job: {}, filledFields: [], emptyFields: [], onConfirmSubmitted: vi.fn(), ...options } as any);
  vi.spyOn(panel as any, 'trusted').mockReturnValue(true);
  panel.render();
  const shadow = (panel as any).shadow as ShadowRoot;
  const state = () => shadow.querySelector<HTMLElement>('.odos-character')?.dataset.state;
  return { panel, shadow, state };
};

describe('Review panel: the character', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('the bubble is the card\'s question and its proposed value, nothing more', () => {
    expect(bubbleText(one(field('City'), 'Toronto'))).toBe('City: Toronto?');
    expect(bubbleText(one(field('Are you authorized to work in Canada? *'), 'Yes'))).toBe('Are you authorized to work in Canada: Yes?');
    expect(bubbleText(one(field('Why this company?'), null))).toBe('Why this company?');
    expect(bubbleText(one(field('Resume', { type: 'file' }), 'ada.pdf', 'file'))).toBe('Resume: attach ada.pdf?');
    expect(bubbleText({ fields: [field('City'), field('State')], values: ['Toronto', 'Ontario'], sources: ['profile', 'profile'], kind: 'answer', title: 'Address' }))
      .toBe('Address: all correct?');
    const long = bubbleText(one(field('Cover letter'), 'x'.repeat(200)));
    expect(long.length).toBeLessThan(50);
    expect(long.endsWith('…?')).toBe(true);
    expect(bubbleText(one(field('Are you legally authorized to work in Canada without needing sponsorship?'), 'Yes')))
      .toBe('Are you legally authorized to work in…: Yes?');
  });

  it('a card shows the character asking, with the bubble beside it, escaped and hidden from screen readers', async () => {
    const { panel, shadow, state } = open();
    const answer = panel.propose(one(field('City <b>'), 'Toronto'));
    await Promise.resolve();
    expect(state()).toBe('asking');
    const bubble = shadow.querySelector('.odos-bubble')!;
    expect(bubble.textContent).toBe('City <b>: Toronto?');
    expect(bubble.querySelector('b')).toBeNull();
    expect(bubble.getAttribute('aria-hidden')).toBe('true');
    expect(shadow.querySelector('.odos-character')!.getAttribute('aria-hidden')).toBe('true');
    shadow.querySelector<HTMLElement>('[data-card="approve"]')!.click();
    await answer;
    panel.destroy();
  });

  it('the bubble follows the card: the next card has its own question', async () => {
    const { panel, shadow } = open();
    const first = panel.propose(one(field('City'), 'Toronto'));
    await Promise.resolve();
    shadow.querySelector<HTMLElement>('[data-card="approve"]')!.click();
    await first;
    const second = panel.propose(one(field('Country'), 'Canada'));
    await Promise.resolve();
    expect(shadow.querySelector('.odos-bubble')!.textContent).toBe('Country: Canada?');
    shadow.querySelector<HTMLElement>('[data-card="skip"]')!.click();
    await second;
    panel.destroy();
  });

  it('the rows card puts its question in the bubble', async () => {
    const { panel, shadow } = open();
    const answer = panel.proposeRows({ education: 2, experience: 0, websites: 0 });
    await Promise.resolve();
    expect(shadow.querySelector('.odos-bubble')!.textContent).toBe(shadow.querySelector('#review-heading')!.textContent);
    shadow.querySelector<HTMLElement>('[data-card="skip"]')!.click();
    await answer;
    panel.destroy();
  });

  it('minimized, the header says a question is waiting; expanded again, the bubble is back', async () => {
    const { panel, shadow } = open();
    const answer = panel.propose(one(field('City'), 'Toronto'));
    await Promise.resolve();
    const toggle = shadow.querySelector<HTMLElement>('#btn-toggle-expand')!;
    toggle.click();
    expect(shadow.querySelector('.odos-bubble')!.textContent).toBe('Question 1: waiting for you');
    shadow.querySelector<HTMLElement>('#btn-toggle-expand')!.click();
    expect(shadow.querySelector('.odos-bubble')!.textContent).toBe('City: Toronto?');
    shadow.querySelector<HTMLElement>('[data-card="approve"]')!.click();
    await answer;
    panel.destroy();
  });

  it('is done when nothing needs review, a problem when something does, idle while Odos works, and has no bubble then', () => {
    const done = open({ filledFields: [{ ...field('City'), status: 'verified' }] });
    expect(done.state()).toBe('done');
    expect(done.shadow.querySelector('.odos-bubble')).toBeNull();
    done.panel.destroy();

    const problem = open({ emptyFields: [{ ...field('Salary'), status: 'failed', statusReason: 'no_match' }] });
    expect(problem.state()).toBe('problem');
    problem.panel.destroy();

    const working = open();
    working.panel.update({ pageStatus: { pageNumber: 1, working: true } } as any);
    expect(working.state()).toBe('idle');
    working.panel.destroy();
  });

  it('is drawn and moved by CSS alone, and stands still when reduced motion is asked for', () => {
    expect(PANEL_CSS).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.odos-character span, \.odos-character i \{ animation: none !important; \} \}/);
    expect(PANEL_CSS).toMatch(/@media \(forced-colors: active\) \{[^}]*\}[^}]*\}?\s*\.odos-character \{ display: none; \}/);
    for (const state of ['idle', 'done', 'problem']) expect(PANEL_CSS).toContain(`.odos-character[data-state="${state}"]`);
    // Asking is the plain mark: still, in the normal colour. Only working (idle) moves continuously.
    expect(PANEL_CSS).not.toContain('.odos-character[data-state="asking"]');
    expect(PANEL_CSS).toMatch(/\[data-state="idle"\] span \{ animation: odos-character-turn/);
    const { shadow } = open();
    expect(shadow.querySelector('.odos-character')!.querySelector('img, svg, canvas, script')).toBeNull();
  });
});
