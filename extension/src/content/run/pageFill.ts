import { AtsAdapter, FormField } from '../adapters/types';
import { executeAutofill, FillResult } from '../autofillEngine';
import { captureFieldSnapshot, FieldSnapshot } from '../../core/filler';
import { processDynamicAdditions } from '../../core/repeatableManager';
import { bindRepeatRows } from '../../core/repeatRowIdentity';
import { isElementVisible, waitForCondition, waitForSettle } from '../../core/dom';
import { Application, DocumentRole, Profile, StoredAnswer } from '../../core/models';
import type { AnswerContext } from '../../core/answerPolicy';
import { SemanticMatchFn } from '../../core/semantic/types';
import { ResumeFile } from './messaging';
import { documentForRole, roleForUpload } from '../../core/applicationDocuments';
import { hasAnswer, readFieldValue, verifyFieldCommit } from './fieldValues';

export interface PageFillInput {
  adapter: AtsAdapter;
  profile: Profile;
  answers: StoredAnswer[];
  resumeFile: ResumeFile | null;
  documents?: Partial<Record<DocumentRole, ResumeFile>>;
  documentSelections?: Application['documentSelections'];
  answerContext?: AnswerContext;
  semanticMatch?: SemanticMatchFn;
  doc?: Document;
}

export interface PageFillResult extends FillResult {
  fields: FormField[];
  removedAnswers?: FormField[];
  snapshots: Map<FormField, FieldSnapshot>;
}

export function workdayIsUpdating(doc: Document): boolean {
  const busy = doc.querySelectorAll('[aria-busy="true"],[data-automation-id="loadingIndicator"],[data-automation-id="loadingSpinner"]');
  return Array.from(busy).some(el => isElementVisible(el));
}

function emptyPage(): PageFillResult {
  return { fields: [], snapshots: new Map(), filledFields: [], emptyFields: [], verifiedCount: 0, unverifiedCount: 0, fieldValuesSnapshot: {} };
}

function assignQuestionKeys(fields: FormField[]) {
  const counts = new Map<string, number>();
  const bases = fields.map(f => {
    const group = f.element.closest('[data-automation-id^="formField-"]')?.getAttribute('data-automation-id');
    const row = f.repeatRowKey ?? f.rowIndex;
    return [f.repeatSection, row, group, f.label.trim() || f.name || f.id].filter(v => v != null && v !== '').join(' / ');
  });
  for (const base of bases) counts.set(base, (counts.get(base) || 0) + 1);
  const seen = new Map<string, number>();
  fields.forEach((f, i) => {
    const base = bases[i];
    const key = counts.get(base) === 1 ? base : [base, f.name, f.id].filter(Boolean).join(' / ');
    const ordinal = (seen.get(key) || 0) + 1;
    seen.set(key, ordinal);
    f.questionKey = ordinal === 1 ? key : key + ' / ' + ordinal;
  });
}

/** Refresh live control references after Workday replaces part of the step. Reuse the
 * original snapshot and expected answer only for the same logical question. */
function inventory(page: PageFillResult, input: PageFillInput): FormField[] {
  const doc = input.doc ?? document;
  const discovered = input.adapter.discoverFields(doc);
  if (input.adapter.id === 'workday') bindRepeatRows(discovered, input.profile);
  assignQuestionKeys(discovered);
  const priorFields = [...page.fields, ...(page.removedAnswers || [])];
  const previous = new Map(priorFields.map(f => [f.questionKey, f]));
  const surviving = new Set(discovered.map(f => f.questionKey));
  const previousRows = page.fields.filter(f => f.repeatSection && !surviving.has(f.questionKey));
  const added: FormField[] = [];
  page.fields = discovered.map(f => {
    // A reverted employer or school can destroy the evidence used to identify a row.
    // Keep its expected answer for review when that unclaimed row still occupies the slot.
    const prior = previous.get(f.questionKey) ?? (f.manualOnlyReason && previousRows.find(old =>
      old.repeatSection === f.repeatSection && old.rowIndex === f.rowIndex && old.label === f.label && old.type === f.type));
    if (!prior) {
      page.snapshots.set(f, captureFieldSnapshot(f));
      added.push(f);
      return f;
    }
    if (prior.element !== f.element) prior.confirmedOnForm = false;
    if (prior.type !== f.type) page.snapshots.delete(prior);
    // A dependent answer can replace a text input with a select, or a select with a
    // custom widget. Drop the old widget references while retaining its expected answer.
    for (const key of ['dateParts','multiple','groupElements','groupButtons','trigger','optionSource','manualControls','manualOnlyReason','dropdownVariant','options','optionValues'] as const) {
      if (!(key in f)) delete prior[key];
    }
    prior.missingFromStep = false;
    prior.removalReviewed = false;
    Object.assign(prior, f);
    return prior;
  });
  const present = new Set(page.fields);
  page.removedAnswers = input.adapter.id !== 'workday' ? [] : priorFields.filter(f =>
    !present.has(f) && (f.matchedValue !== undefined || f.confirmedOnForm));
  for (const f of page.removedAnswers) f.missingFromStep = true;
  return added;
}

function summarize(page: PageFillResult) {
  page.filledFields = page.fields.filter(f => f.status === 'verified' || f.status === 'unverified' || f.statusReason === 'existing_answer' || f.confirmedOnForm);
  page.emptyFields = page.fields.filter(f => !page.filledFields.includes(f));
  page.emptyFields.push(...(page.removedAnswers || []).filter(f => !f.removalReviewed));
  page.unverifiedCount = page.fields.filter(f => f.status === 'unverified').length;
  page.verifiedCount = page.fields.filter(f => f.status === 'verified').length;
  page.fieldValuesSnapshot = Object.fromEntries(page.fields.filter(f => hasAnswer(f)).map(f => [f.questionKey!, readFieldValue(f)]));
}

function checkCommits(page: PageFillResult, input: PageFillInput) {
  for (const field of page.fields) {
    if (field.type === 'file') {
      const role = roleForUpload(field);
      const selected = documentForRole(input.profile, input.documentSelections, role);
      field.documentRole = role;
      field.documentFileName = selected?.fileName;
      const file = (field.element as HTMLInputElement).files?.[0];
      if (input.documentSelections?.[role] && selected && file &&
        (file.name !== selected.fileName || (selected.fileSize > 0 && file.size !== selected.fileSize))) {
        field.status = 'unverified';
        field.statusReason = 'document_mismatch';
        field.matchedValue = selected.fileName;
        continue;
      }
    }
    if (field.matchedValue === undefined || !(field.status === 'verified' || field.status === 'unverified' || field.statusReason === 'existing_answer')) continue;
    if (field.statusReason === 'left_blank' && !hasAnswer(field) && !field.required) continue;
    if (!verifyFieldCommit(field)) {
      field.status = 'unverified';
      field.statusReason = 'value_not_retained';
    } else if (field.statusReason === 'value_not_retained' || field.statusReason === 'document_mismatch') {
      field.status = field.source === 'existing' ? 'skipped' : 'verified';
      field.statusReason = field.source === 'existing' ? 'existing_answer' : 'answer_retained';
    }
  }
}

/** Last synchronous read, including questions introduced while the background worker
 * was saving the continuation. This function never writes an answer. */
export function checkBeforeNext(page: PageFillResult, input: PageFillInput) {
  const added = inventory(page, input);
  for (const f of added) {
    f.status = 'failed';
    f.statusReason = 'question_added';
  }
  checkCommits(page, input);
  summarize(page);
}

export async function refreshCurrentPage(page: PageFillResult, input: PageFillInput): Promise<void> {
  const doc = input.doc ?? document;
  for (let pass = 0; pass < 5; pass++) {
    if (input.adapter.id === 'workday' && workdayIsUpdating(doc)) {
      if (!await waitForCondition(() => !workdayIsUpdating(doc), 3000, 100)) break;
    }
    await waitForSettle(doc.body, input.adapter.id === 'workday' ? 600 : 400, 3000);
    const added = inventory(page, input);
    const pending = [...added, ...page.fields.filter(f => f.statusReason === 'question_added' && !added.includes(f))];
    if (!pending.length) break;
    await executeAutofill(pending, { ...input, adapterId: input.adapter.id });
  }
  if (input.adapter.id === 'workday') checkBeforeNext(page, input);
  else summarize(page);
}

export async function fillCurrentPage(input: PageFillInput): Promise<PageFillResult> {
  const doc = input.doc ?? document;
  const page = emptyPage();
  if (input.adapter.id === 'workday' && input.adapter.navigation.isFinalPage(doc)) return page;
  try {
    await processDynamicAdditions(doc, input.profile);
  } catch (err) {
    console.warn('[Odos] Dynamic additions error:', err);
  }
  await refreshCurrentPage(page, input);
  return page;
}
