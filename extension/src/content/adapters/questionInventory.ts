import { locateRepeatRow } from '../../core/controlClassifier';
import { isElementVisible, resolveIdRefs } from '../../core/dom';
import { ownText, resolveFieldLabel } from '../../core/fieldMapper';
import type { FormField } from './types';

const GROUPS = 'fieldset,[role="radiogroup"],[role="group"][aria-labelledby],[role="group"][aria-label]';
export const MANUAL_NATIVE_INPUT = 'input[type="range"],input[type="color"],input[type="time"],input[type="week"],input[type="datetime-local"]';
const WIDGET = MANUAL_NATIVE_INPUT + ',[role="checkbox"],[role="radio"],[role="switch"],[role="slider"],[role="spinbutton"],[role="textbox"],[role="listbox"],[aria-required="true"]';
const PROMPTS = 'legend,label';
const FOCUS_TARGET = 'button,[tabindex],input:not([type="hidden"]),textarea,select,iframe,canvas';

function available(el: HTMLElement): boolean {
  return !el.closest('[inert],:disabled,[aria-disabled="true"]') && isElementVisible(el);
}

/** Enumerate actual prompts separately from the list of controls the writers recognize. */
export function inventoryQuestions(form: Element, fields: FormField[], options: {
  groups?: string; prompts?: string; required?: string;
} = {}): FormField[] {
  const groups = [options.groups, GROUPS].filter(Boolean).join(',');
  const prompts = [options.prompts, PROMPTS].filter(Boolean).join(',');
  const required = [options.required, '[required],[aria-required="true"]'].filter(Boolean).join(',');
  const covered = new Set<Element>();
  const knownQuestions = new Set<Element>();
  for (const field of fields) {
    for (const el of [field.element, field.trigger, field.optionSource, ...field.groupElements || [], ...field.groupButtons || []]) {
      if (!el) continue;
      covered.add(el);
      const question = el.closest(groups);
      if (question) knownQuestions.add(question);
    }
  }
  const candidates = new Map<HTMLElement, HTMLElement[]>();
  for (const widget of form.querySelectorAll<HTMLElement>(WIDGET)) {
    if (!available(widget) || widget.closest('[role="option"],[data-automation-id="selectedItemList"]')) continue;
    if ([...covered].some(el => el === widget || el.contains(widget) || widget.contains(el))) continue;
    const question = widget.closest<HTMLElement>(groups);
    // Group custom radio and checkbox choices under their common question. If another
    // recognized field already lives in the container, keep this distinct widget visible.
    const key = question && !knownQuestions.has(question) ? question : widget;
    const group = candidates.get(key) || [];
    group.push(widget);
    if (widget === key && !widget.matches(FOCUS_TARGET)) {
      group.push(...Array.from(widget.querySelectorAll<HTMLElement>(FOCUS_TARGET)).filter(available));
    }
    candidates.set(key, group);
  }
  for (const label of form.querySelectorAll<HTMLLabelElement>('label[for]')) {
    const el = label.ownerDocument.getElementById(label.htmlFor);
    if (!el || !form.contains(el) || !available(el) || !available(label) || el.closest(groups) ||
      el.matches('input[type="hidden"],input[type="password"],input[type="submit"],button[type="submit"]') ||
      [...covered].some(known => known.contains(el) || el.contains(known))) continue;
    if (!candidates.has(el)) candidates.set(el, [el]);
  }
  for (const question of form.querySelectorAll<HTMLElement>(groups)) {
    if (knownQuestions.has(question) || candidates.has(question) || !available(question)) continue;
    if (question.querySelector(groups) || [...covered].some(el => question.contains(el))) continue;
    const prompt = question.querySelector(prompts);
    if (!prompt && !question.matches('[data-automation-id^="formField-"],[aria-labelledby],[aria-label]')) continue;
    const controls = Array.from(question.querySelectorAll<HTMLElement>('input,button,textarea,select,[tabindex],[role],iframe,canvas'));
    if (controls.length && !controls.some(el => available(el) && !el.matches('input[type="hidden"],input[type="password"]'))) continue;
    candidates.set(question, controls.filter(el => available(el) && !el.matches('input[type="hidden"],input[type="password"]')));
  }

  const manual: FormField[] = [];
  for (const [question, controls] of candidates) {
    const el = controls.find(c => c !== question) || question;
    const autoId = question.getAttribute('data-automation-id')?.replace(/^formField-/, '') || '';
    const prompt = ownText(question.querySelector(prompts)) ||
      resolveIdRefs(question, 'aria-labelledby', question.ownerDocument).map(ownText).join(' ') ||
      question.getAttribute('aria-label') || resolveFieldLabel(el, el.ownerDocument) || ownText(el) || autoId;
    const label = prompt.replace(/\*/g, '').trim() || 'Application question';
    const row = locateRepeatRow(el);
    manual.push({
      id: question.id || autoId || el.id || label, name: el.getAttribute('name') || autoId, label,
      type: 'manual', element: el, manualControls: Array.from(new Set(controls)), manualOnlyReason: 'unsupported_control',
      required: question.matches(required) || prompt.includes('*') || Boolean(question.querySelector(required)),
      repeatSection: row?.section, rowIndex: row?.rowIndex, repeatRowElement: row?.row, isCustomQuestion: true
    });
  }
  return manual;
}

const READABLE = '[aria-checked],[aria-pressed],[aria-selected],[aria-valuenow],[aria-valuetext],[role="textbox"],[contenteditable="true"],input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="password"]),textarea,select';

export function manualStateReadable(field: FormField): boolean {
  return (field.manualControls || [field.element]).some(el => el.matches(READABLE));
}

/** Read only explicit answer state. A widget's prompt or button caption is not an answer. */
export function readManualControl(field: FormField): string {
  const selected: string[] = [];
  const controls = field.manualControls || [field.element];
  for (const el of controls) {
    if ((el instanceof HTMLInputElement && el.matches(READABLE)) || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      if (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)) {
        if (el.checked) selected.push(el.value === 'on' ? 'Yes' : el.value);
      } else if (el.value) selected.push(el.value);
      continue;
    }
    if (el.matches('[aria-checked="true"],[aria-pressed="true"],[aria-selected="true"]')) {
      selected.push(controls.length === 1 && el.matches('[role="checkbox"],[role="switch"]') ? 'Yes' :
        el.getAttribute('aria-label') || ownText(el) || 'Yes');
    } else if (el.matches('[aria-valuetext],[aria-valuenow]')) {
      const value = el.getAttribute('aria-valuetext') || el.getAttribute('aria-valuenow');
      if (value) selected.push(value);
    } else if (el.matches('[role="textbox"],[contenteditable="true"]') && el.textContent?.trim()) {
      selected.push(el.textContent.trim());
    }
  }
  return selected.join('; ');
}
