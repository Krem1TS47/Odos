import { FormField } from '../adapters/types';
import { answerTokens, FieldSnapshot, isButtonPressed, parseBooleanAnswer, pillTexts, readDisplayedValue, sameChoices } from '../../core/filler';
import { normalizeOptionText } from '../../core/dropdownResolver';
import { readSegmentedDate } from '../../core/dateFields';
import { readManualControl } from '../adapters/questionInventory';
import { isElementVisible } from '../../core/dom';

function workdayAttachmentNames(field: FormField): string[] {
  const entries = field.workdayUpload?.querySelectorAll('[data-automation-id="file-upload-file-name"],[data-automation-id="file-upload-filename"],[data-automation-id="file-upload-item-name"],[data-automation-id="fileName"]');
  return Array.from(entries || []).filter(el => isElementVisible(el)).map(el => el.textContent?.trim() || '').filter(Boolean);
}

export interface ManualEdit {
  field: FormField;
  value: string;
  /** What Odos proposed before the applicant changed it on a card. Absent for answers typed on the form. */
  was?: string;
}

/**
 * Reads the value a field currently shows, for submission records, manual-edit capture and
 * "is this required field answered?" checks.
 */
export function readFieldValue(field: FormField): string {
  const el = field.element;
  if (field.committedControl) return field.committedControl.read();
  if (field.dateParts) return readSegmentedDate(field.dateParts);
  if (field.type === 'manual') return readManualControl(field);
  switch (field.type) {
    case 'select':
      return readChoices(field).join('; ');
    case 'radio_group': {
      const idx = (field.groupElements || []).findIndex((g) => g.checked);
      return idx >= 0 ? field.options?.[idx] || field.groupElements![idx].value : '';
    }
    case 'checkbox_group':
      return (field.groupElements || [])
        .map((g, i) => (g.checked ? field.options?.[i] || g.value : ''))
        .filter(Boolean)
        .join('; ');
    case 'checkbox':
    case 'radio':
      return (el as HTMLInputElement).checked ? 'Yes' : '';
    case 'button_group': {
      const pressed = (field.groupButtons || []).find(isButtonPressed);
      return pressed ? (pressed.textContent || '').trim() : '';
    }
    case 'combobox':
      return readDisplayedValue(el, field.trigger);
    case 'file': {
      const attached = workdayAttachmentNames(field);
      return (attached.length ? attached : Array.from((el as HTMLInputElement).files || [], file => file.name)).join('; ');
    }
    default:
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
      return (el.textContent || '').trim();
  }
}

const PLACEHOLDER_VALUE = /^(?:(?:please )?(?:select|choose)(?:\s+(?:one|an?\s+.+|your\s+.+|from (?:the )?list))?|start typing|search)(?:[.\s…]*)$|^--.*--$/i;

/** True when the field currently holds a real answer. */
export function hasAnswer(field: FormField): boolean {
  const v = readFieldValue(field).trim();
  return v.length > 0 && (!['select', 'combobox'].includes(field.type) || !PLACEHOLDER_VALUE.test(v));
}

/** Actual choice labels, without serializing through comma/semicolon-delimited text. */
export function readChoices(field: FormField): string[] {
  if (field.element instanceof HTMLSelectElement) {
    const select = field.element;
    const selected = select.multiple ? Array.from(select.selectedOptions) : [select.options[select.selectedIndex]];
    return selected.filter(option => option?.value && !option.disabled).map(option => option.text.trim());
  }
  if (field.type === 'checkbox_group') {
    return (field.groupElements || []).flatMap((g, i) => g.checked ? [(field.options?.[i] || g.value).trim()] : []);
  }
  if (field.type === 'combobox') return pillTexts(field.element, field.trigger);
  return [];
}

export function hasPartialAnswer(field: FormField): boolean {
  if (field.dateParts) return !readSegmentedDate(field.dateParts) && Object.values(field.dateParts).some(i => i.value.trim());
  if (field.type === 'combobox' && !hasAnswer(field) && field.element instanceof HTMLInputElement) return Boolean(field.element.value.trim());
  return false;
}

export function isValidAnswer(field: FormField): boolean {
  const el = field.element;
  if (el.getAttribute('aria-invalid') === 'true') return false;
  if (field.workdayUpload && Array.from(field.workdayUpload.querySelectorAll('[aria-invalid="true"]')).some(el => isElementVisible(el))) return false;
  if (field.workdayUpload && workdayAttachmentNames(field).length) return true;
  if (field.groupElements?.some(input => !input.validity.valid || input.getAttribute('aria-invalid') === 'true')) return false;
  if (field.dateParts && Object.values(field.dateParts).some(i => !i.validity.valid || i.getAttribute('aria-invalid') === 'true')) return false;
  if (field.multiple || field.type === 'checkbox_group') {
    const choices = readChoices(field);
    if (choices.length > 1 && choices.some(c => /^(none(?: of (?:the |these )?above| apply)?|prefer not to (?:say|answer|disclose)|I (?:decline|do not wish) to (?:answer|disclose))$/i.test(c))) return false;
  }
  return !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) || el.validity.valid;
}

export function readFileSignature(field: FormField): string | undefined {
  if (field.type !== 'file') return undefined;
  if (field.workdayUpload && !(field.element as HTMLInputElement).files?.length && workdayAttachmentNames(field).length) return undefined;
  return JSON.stringify(Array.from((field.element as HTMLInputElement).files || [], file =>
    [file.name, file.type, file.size, file.lastModified]));
}

export function acceptCurrentAnswer(field: FormField): boolean {
  if (!field.element.isConnected || !hasAnswer(field) || hasPartialAnswer(field) || !isValidAnswer(field)) return false;
  const value = readFieldValue(field);
  const choices = field.multiple || field.type === 'checkbox_group' ? readChoices(field) : undefined;
  const fileSignature = readFileSignature(field);
  if (!verifyFieldCommit({ ...field, matchedValue: value, matchedChoices: choices, fileSignature })) return false;
  field.fileSignature = fileSignature;
  field.source = 'manual';
  field.status = 'verified';
  field.statusReason = 'manual_answer_confirmed';
  field.matchedValue = value;
  field.matchedChoices = choices;
  field.suggestion = undefined;
  field.answerId = undefined;
  return true;
}

/** Re-read the specific control, including after a rebind, without ever writing back. */
export function verifyFieldCommit(field: FormField): boolean {
  const expected = field.matchedValue;
  if (!field.element.isConnected || expected === undefined || !isValidAnswer(field)) return false;
  if (field.type === 'file') {
    const signature = readFileSignature(field);
    return readFieldValue(field) === expected && (!field.fileSignature || !signature || field.fileSignature === signature);
  }
  if (field.type === 'checkbox') return (field.element as HTMLInputElement).checked === parseBooleanAnswer(expected);
  if (field.multiple || field.type === 'checkbox_group') {
    const current = readChoices(field);
    return sameChoices(current, field.matchedChoices ?? answerTokens(expected, field.options || current));
  }
  if (field.type === 'radio_group' && field.groupElements?.filter(input => input.checked).length !== 1) return false;
  if (field.type === 'button_group' && field.groupButtons?.filter(isButtonPressed).length !== 1) return false;
  return readFieldValue(field).replace(/\r\n/g, '\n') === expected.replace(/\r\n/g, '\n');
}

function snapshotValueText(field: FormField, snap: FieldSnapshot | undefined): string {
  if (!snap) return '';
  switch (field.type) {
    case 'radio_group': {
      const idx = (field.groupElements || []).findIndex((g) => g.value === snap.checkedValue);
      return idx >= 0 ? field.options?.[idx] || snap.checkedValue || '' : '';
    }
    case 'checkbox_group':
      return (snap.checkedValues || []).join('; ');
    case 'checkbox':
    case 'radio':
      return snap.checked ? 'Yes' : '';
    case 'combobox':
      return snap.displayed || snap.value || '';
    case 'select': {
      const s = field.element as HTMLSelectElement;
      const idx = snap.selectedIndex ?? -1;
      if (s.multiple) return (snap.selectedIndices || []).map(i => s.options[i]?.text.trim()).filter(Boolean).join('; ');
      return idx >= 0 ? (s.options[idx]?.text || '').trim() : '';
    }
    default:
      return snap.value || '';
  }
}

/**
 * Fields whose current value was typed/chosen by the user (not by Odos) since discovery.
 */
export function collectManualEdits(fields: FormField[], snapshots: Map<FormField, FieldSnapshot>): ManualEdit[] {
  const edits: ManualEdit[] = [];
  for (const field of fields) {
    if (field.type === 'file') continue;
    const current = readFieldValue(field).trim();
    if (!current) continue;
    const initial = snapshotValueText(field, snapshots.get(field)).trim();
    if (normalizeOptionText(current) === normalizeOptionText(initial)) continue;
    const odosValue = field.statusReason !== 'manual_answer_confirmed' && (field.status === 'verified' || field.status === 'unverified') ? field.matchedValue || '' : '';
    if (odosValue && normalizeOptionText(current) === normalizeOptionText(odosValue)) continue;
    if (!field.label || field.label.length < 3) continue;
    edits.push({ field, value: current });
  }
  return edits;
}

/** Preserve distinct answers across steps and repeated rows in the application record. */
export function snapshotAnswers(fields: FormField[], index?: number, title?: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) {
    const value = readFieldValue(f) || (f.type === 'checkbox' && f.status === 'verified' && verifyFieldCommit(f) ? f.matchedValue : '');
    if (!value) continue;
    const question = f.questionKey || f.label || f.name || f.id;
    const prefix = index === undefined ? '' : [index, title].filter(Boolean).join(' · ') + ' / ';
    out[prefix + question] = value;
  }
  return out;
}
