/**
 * Autofill engine: maps discovered fields to values and applies them under the
 * verified-fill contract.
 *
 * RUN_ODOS (content/index.ts) ─► ApplicationRun (content/run/applicationRun.ts)
 *   ├─ findMatchingAdapter ─► Greenhouse | Lever | Ashby | Workday | Generic   (+ its PageNavigator)
 *   ├─ GET_PAGE_DATA (profile, answers, resume, settings)       ──► background
 *   └─ per page (content/run/pageFill.ts):
 *        processDynamicAdditions ── click "+Add" once, guarded ──► DOM
 *        waitForSettle ─► adapter.discoverFields ─► core/controlClassifier ─► FormField[]
 *        executeAutofill (this file) ─► follow-up scan
 *      then decideNextStep: stop (review page, required unanswered, errors, ...) or click Next
 *      and wait for the step to change (core/navigation.ts); full reloads resume via the
 *      background's armed continuation.
 *
 *   executeAutofill (this file)
 *        └─ per field: resolveFieldValue
 *             ├─ section-aware canonical (education/experience rows)
 *             ├─ stored answers: scored lexical matcher (answerMatcher.ts) >= 0.75
 *             ├─ canonical mapper (fieldMapper.ts) >= 0.6 → resolveCanonicalValue(rowIndex)
 *             ├─ work-auth / sponsorship heuristics
 *             └─ semantic tier (background Prompt API) when lexical < floor
 *           → hint = CANONICAL_DICTIONARY / answer category
 *           → applyFill: fillCombobox | fillSelect | fillRadioGroup | fillCheckbox(Group) | fillTextField
 *           → FillOutcome: verified | unverified | failed(+suggestion)
 *        → FillResult { filledFields (verified+unverified), emptyFields (failed/skipped), snapshot }
 *   └─ ReviewPanel ─► Fill / Fill & remember / Undo / Mark Submitted (save-on-submit diff)
 */

import { AutofillPayload as BaseAutofillPayload, FillSource, FormField } from './adapters/types';
import { Profile, StoredAnswer, StoredAnswerCategory } from '../core/models';
import {
  CanonicalField,
  resolveCanonicalValue,
  isFieldSensitive,
  resolveDictionaryHint
} from '../core/fieldSchema';
import { mapElementToCanonical } from '../core/fieldMapper';
import {
  FillOutcome,
  fillCheckbox,
  fillCheckboxGroup,
  fillCombobox,
  fillMultipleCombobox,
  fillDate,
  fillButtonGroup,
  fillFileInput,
  fillRadioGroup,
  fillSelect,
  fillTextField,
  answerTokens,
  sameChoices
} from '../core/filler';
import { hasAnswer, hasPartialAnswer, isValidAnswer, readChoices, readFieldValue, readFileSignature, verifyFieldCommit } from './run/fieldValues';
import { bindRepeatRows } from '../core/repeatRowIdentity';
import { STORED_ANSWER_FLOOR, findBestStoredAnswer, normalizeQuestion, rankStoredAnswers } from '../core/answerMatcher';
import { SemanticMatchFn } from '../core/semantic/types';
import { documentForRole, roleForUpload } from '../core/applicationDocuments';
import { isEssayQuestion, reviewableDraft } from '../core/essayDrafts';
import { sectionCanonical } from '../core/repeatRowFields';
import { AnswerContext, answersForContext } from '../core/answerPolicy';
import { compatibleEligibilityPattern, eligibilityKind, immigrationQuestion } from '../core/workEligibility';
import type { ConfirmFn, Decision } from './proposal';
import { proposalUnits, type ProposalUnit } from '../core/proposalUnits';
export { sectionCanonical };

export interface FillResult {
  /** Fields with status verified or unverified. */
  filledFields: FormField[];
  /** Fields with status failed or skipped (needs review). */
  emptyFields: FormField[];
  fieldValuesSnapshot: Record<string, string>;
  verifiedCount: number;
  unverifiedCount: number;
  /** Interactive fill only: the applicant closed the panel or the page changed mid-run. */
  cancelled?: boolean;
}

export interface AutofillPayload extends BaseAutofillPayload {
  /** The document selections as they are now: a file card can change them during a fill. */
  currentDocumentSelections?: () => BaseAutofillPayload['documentSelections'];
  /**
   * Interactive fill: asked after an answer is looked up and before it is written. Absent, the
   * engine writes without asking, as it always has.
   */
  confirm?: ConfirmFn;
  /**
   * Interactive fill: answers approved on a group card whose control was replaced before it
   * could be written, by question key. The same map is passed to each pass of a step.
   */
  carried?: Map<string, string>;
  /** Optional semantic tier (content script bridges to the background provider). */
  semanticMatch?: SemanticMatchFn;
  answerContext?: AnswerContext;
}

export interface ResolvedValue {
  value: string;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  canonical?: CanonicalField;
  source: FillSource;
  answerCategory?: StoredAnswerCategory;
  answerId?: string;
  reviewOnly?: boolean;
}

function answerCandidates(field: FormField, answers: StoredAnswer[], context?: AnswerContext): StoredAnswer[] {
  const scoped = answersForContext(answers, context);
  if (!eligibilityKind(field.label)) {
    if (!immigrationQuestion(field.label)) return scoped;
    // Citizenship, residence permits and visa status are separate from an address or the right to work.
    return scoped.filter(answer => answer.questionPatterns.some(pattern => normalizeQuestion(pattern) === normalizeQuestion(field.label)));
  }
  return scoped.map(answer => ({
    ...answer,
    questionPatterns: answer.questionPatterns.filter(pattern => compatibleEligibilityPattern(field.label, pattern, answer.scope?.kind === 'application'))
  })).filter(answer => answer.questionPatterns.length > 0);
}

function websiteForRow(profile: Profile, row: number): { url: string; type: string } | null {
  const list = [
    { url: profile.contact.linkedin, type: 'LinkedIn' },
    { url: profile.contact.github, type: 'GitHub' },
    { url: profile.contact.website, type: 'Portfolio' }
  ].filter((w) => Boolean(w.url));
  return list[row] || null;
}

/**
 * Maps a form field to a value from the profile or stored answers (lexical tiers only).
 */
export function mapFieldValue(
  field: FormField,
  profile: Profile,
  answers: StoredAnswer[],
  context?: AnswerContext
): ResolvedValue | null {
  if (field.type === 'manual' || field.manualOnlyReason || isEssayQuestion(field)) return null;
  answers = answerCandidates(field, answers, context);
  const rowIndex = field.profileRowIndex ?? field.rowIndex ?? 0;

  // A matching review preference applies even inside a known profile row.
  const best = findBestStoredAnswer(field.label, answers);
  let stored: ResolvedValue | undefined;
  if (best && best.score >= STORED_ANSWER_FLOOR) {
    stored = {
      value: best.answer.answer,
      confidence: best.answer.autoFill ? 'high' : 'medium',
      reason: `answer:${best.strategy}:${best.score.toFixed(2)}`,
      source: 'answer',
      answerCategory: best.answer.category,
      answerId: best.answer.id,
      reviewOnly: !best.answer.autoFill
    };
    if (stored.reviewOnly) return stored;
  }

  // 0. Row-aware canonical inside repeatable sections
  const rowCanonical = sectionCanonical(field);
  if (rowCanonical) {
    if (field.repeatSection === 'website') {
      const w = websiteForRow(profile, rowIndex);
      if (w) {
        return {
          value: rowCanonical === 'website_type' ? w.type : w.url,
          confidence: 'high',
          reason: `section:website[${rowIndex}]`,
          canonical: rowCanonical,
          source: 'profile'
        };
      }
    } else {
      const v = resolveCanonicalValue(rowCanonical, profile, answers, { rowIndex });
      if (v) return { value: v, confidence: 'high', reason: `section:${field.repeatSection}[${rowIndex}]`, canonical: rowCanonical, source: 'profile' };
    }
  }

  if (stored) return stored;
  if (field.repeatSection || (immigrationQuestion(field.label) && !eligibilityKind(field.label))) return null;

  // 2. Canonical scored mapper (autocomplete -> known ids -> label regex -> heuristics)
  const mapping = mapElementToCanonical(field.element, {
    id: field.id,
    name: field.name,
    type: field.type,
    labelText: field.label
  });

  const legal = eligibilityKind(field.label);
  const canonical = legal || mapping.canonical;
  if (canonical && (legal || mapping.confidence >= 0.6)) {
    const value = resolveCanonicalValue(canonical, profile, answers, { rowIndex, question: field.label, jobCountry: context?.jobCountry });
    if (isFieldSensitive(canonical) && !value) {
      return null; // Sensitive: blank unless explicitly configured
    }
    if (value) {
      return {
        value,
        confidence: mapping.confidence >= 0.85 ? 'high' : 'medium',
        reason: mapping.reason,
        canonical,
        source: 'profile'
      };
    }
  }

  return null;
}

/**
 * Lexical tiers first. The semantic tier can identify an applicable saved answer. The
 * widget writer matches that answer to an option after the saved preference is checked.
 */
export async function resolveFieldValue(field: FormField, payload: AutofillPayload): Promise<ResolvedValue | null> {
  const lexical = mapFieldValue(field, payload.profile, payload.answers, payload.answerContext);
  if (lexical) return lexical;

  if (isEssayQuestion(field) || !payload.semanticMatch || field.type === 'file' || field.type === 'manual' || field.manualOnlyReason) return null;
  // A model cannot infer a missing legal or demographic fact from the available options.
  if (eligibilityKind(field.label) || immigrationQuestion(field.label) || isFieldSensitive(mapElementToCanonical(field.element, {
    id: field.id, name: field.name, type: field.type, labelText: field.label
  }).canonical)) return null;
  if (!field.label || field.label.trim().length < 4) return null;

  const bank = answerCandidates(field, payload.answers, payload.answerContext);
  const ranked = rankStoredAnswers(field.label, bank, 8);
  const candidates = (ranked.length > 0 ? ranked.map((r) => r.answer) : bank.slice(0, 12)).map((a) => ({
    id: a.id,
    answer: a.answer,
    patterns: a.questionPatterns
  }));
  if (candidates.length === 0) return null;

  try {
    const decision = await payload.semanticMatch({
      question: field.label,
      section: field.repeatSection,
      fieldType: field.type,
      candidates
    });
    if (!decision || decision.kind === 'none') return null;
    if (decision.kind === 'answer') {
      const answer = bank.find((a) => a.id === decision.answerId && candidates.some(c => c.id === a.id));
      if (!answer) return null;
      return {
        value: answer.answer,
        confidence: 'medium',
        reason: `ai:answer:${decision.confidence.toFixed(2)}`,
        source: 'ai',
        answerCategory: answer.category,
        answerId: answer.id,
        reviewOnly: !answer.autoFill
      };
    }

  } catch (err) {
    console.warn('[Odos] Semantic tier failed; continuing without it:', err);
  }
  return null;
}

function stripPhonePrefix(field: FormField, value: string): string {
  if (field.name.toLowerCase().includes('phone') || field.id.toLowerCase().includes('phone')) {
    if (value.startsWith('+1')) return value.slice(2).trim();
    if (value.startsWith('+')) return value.replace(/^\+\d{1,3}\s*/, '').trim();
  }
  return value;
}

/**
 * Applies a value to a field using the right filler for its type. Exported so the review
 * panel's "Fill" action goes through exactly the same path as autofill.
 */
export async function fillFieldWithValue(field: FormField, value: string, hintCategory?: string): Promise<FillOutcome> {
  if (field.manualOnlyReason || field.type === 'manual') return { status: 'skipped', reason: field.manualOnlyReason || 'unsupported_control' };
  const outcome = await writeFieldValue(field, value, hintCategory);
  if (outcome.status === 'verified' && !verifyFieldCommit({ ...field, matchedValue: outcome.value, matchedChoices: outcome.choices })) {
    return { ...outcome, status: 'unverified', displayed: readFieldValue(field), reason: 'value_not_retained' };
  }
  return outcome;
}

async function writeFieldValue(field: FormField, value: string, hintCategory?: string): Promise<FillOutcome> {
  const el = field.element;
  if (field.committedControl) return field.committedControl.write(value);
  if (field.dateParts || el.matches('input[type="date"], input[type="month"]')) return fillDate(field, value);
  switch (field.type) {
    case 'combobox':
      return (field.multiple ? fillMultipleCombobox : fillCombobox)({
        element: el,
        desired: value,
        trigger: field.trigger,
        searchInput: el instanceof HTMLInputElement ? el : undefined,
        optionSource: field.optionSource,
        variant: field.dropdownVariant,
        hintCategory,
        doc: el.ownerDocument || document
      });
    case 'select':
      return fillSelect(el as HTMLSelectElement, value, hintCategory);
    case 'radio_group':
      return fillRadioGroup(field.groupElements || [el as HTMLInputElement], value, hintCategory, field.options);
    case 'radio':
      return fillRadioGroup([el as HTMLInputElement], value, hintCategory, field.options);
    case 'button_group':
      return fillButtonGroup(field.groupButtons || [], value, hintCategory);
    case 'checkbox_group':
      return fillCheckboxGroup(field.groupElements || [el as HTMLInputElement], value, hintCategory, field.options);
    case 'checkbox':
      return fillCheckbox(el as HTMLInputElement, value, field.label);
    case 'file':
      return { status: 'skipped', reason: 'file_requires_binary' };
    default:
      return fillTextField(el, value);
  }
}

function recordOutcome(field: FormField, outcome: FillOutcome, resolved: ResolvedValue | null): void {
  field.status = outcome.status;
  field.statusReason = outcome.reason;
  field.suggestion = outcome.suggestion;
  if (resolved) {
    field.confidence = resolved.confidence;
    field.matchedReason = resolved.reason;
    field.canonical = resolved.canonical;
    field.source = resolved.source;
    field.answerId = resolved.answerId;
  }
  if (outcome.status === 'verified' || outcome.status === 'unverified') {
    field.matchedValue = outcome.value;
    field.matchedChoices = outcome.choices;
  }
}

/** Populate only blank fields. Existing data may come from the user or the employer. */
function preserveExistingAnswer(field: FormField, intended: ResolvedValue | null): boolean {
  const partial = hasPartialAnswer(field);
  if (!partial && !hasAnswer(field)) return false;
  field.source = 'existing';
  field.fileSignature = readFileSignature(field);
  field.matchedValue = readFieldValue(field);
  field.matchedChoices = undefined;
  field.suggestion = undefined;
  field.status = 'skipped';
  field.statusReason = 'existing_answer';
  if (partial || !isValidAnswer(field)) {
    field.status = 'unverified';
    field.statusReason = 'existing_answer_incomplete';
  } else if (intended && (field.multiple || field.type === 'checkbox_group')) {
    const actual = readChoices(field);
    field.matchedChoices = actual;
    if (!sameChoices(actual, answerTokens(intended.value, field.options || actual))) {
      field.status = 'unverified';
      field.statusReason = 'existing_selection_conflict';
      field.suggestion = { text: intended.value, score: 1, source: 'answer' };
    }
  }
  return true;
}

function identifyDocument(field: FormField, payload: AutofillPayload) {
  const role = roleForUpload(field);
  const metadata = documentForRole(payload.profile, payload.documentSelections, role);
  // Older entry points can supply a default résumé directly when no registry exists.
  const legacy = role === 'resume' && !payload.profile.resumes.length && !payload.documentSelections && payload.resumeFile;
  const binary = metadata ? payload.documents?.[role] ?? (role === 'resume' ? payload.resumeFile : null) : legacy;
  field.documentRole = role;
  field.documentFileName = metadata?.fileName ?? (legacy ? legacy.fileName : undefined);
  if (!binary || !binary.data || metadata && (binary.id !== metadata.id || binary.fileName !== metadata.fileName)) return;
  return binary;
}

/** Used by autofill for blank inputs, or by an explicit attach action to replace an existing file. */
export function attachApplicationDocument(field: FormField, payload: AutofillPayload): FillOutcome {
  const binary = identifyDocument(field, payload);
  if (payload.adapterId === 'workday') return { status: 'skipped', reason: 'workday_upload_requires_human' };
  if (!(field.element instanceof HTMLInputElement) || field.element.type !== 'file' || field.manualOnlyReason ||
      field.documentRole === 'other') return { status: 'skipped', reason: 'document_requires_human' };
  if (payload.documentSelections?.[field.documentRole!] === null) return { status: 'skipped', reason: 'document_requires_human' };
  if (!binary) return { status: 'failed', reason: 'no_' + field.documentRole + '_available' };
  const accepts = field.element.accept.toLowerCase().split(',').map(a => a.trim()).filter(Boolean);
  const type = binary.fileType.toLowerCase();
  const name = binary.fileName.toLowerCase();
  if (accepts.length && !accepts.some(a => a.startsWith('.') ? name.endsWith(a) :
      a.endsWith('/*') ? type.startsWith(a.slice(0, -1)) : type === a)) return { status: 'failed', reason: 'document_type_rejected' };
  if (binary.data instanceof File && binary.data.name !== binary.fileName) return { status: 'failed', reason: 'attachment_not_retained' };
  if (!fillFileInput(field.element, binary)) return { status: 'failed', reason: 'attachment_not_retained' };
  field.fileSignature = readFileSignature(field);
  return { status: 'verified', value: binary.fileName, reason: 'attachment_retained' };
}

/** Ask the applicant about one field. Without a confirm callback every proposal is approved as is. */
async function askApplicant(
  field: FormField, value: string | null, source: FillSource | undefined, kind: 'answer' | 'file', confirm?: ConfirmFn
): Promise<Decision> {
  if (!confirm) return { action: 'fill', values: [value ?? ''] };
  return confirm({ fields: [field], values: [value], sources: [source], kind });
}

function markSkippedByApplicant(field: FormField, proposed: string | null): void {
  field.status = 'skipped';
  field.statusReason = 'applicant_skipped';
  field.cardDecision = { action: 'skipped' };
  field.suggestion = proposed ? { text: proposed, score: 1, source: 'answer' } : undefined;
}

/**
 * Fills form fields using framework-safe setters, combobox handlers, and DataTransfer for file uploads.
 */
export async function executeAutofill(fields: FormField[], payload: AutofillPayload): Promise<FillResult> {
  const filledFields: FormField[] = [];
  const emptyFields: FormField[] = [];
  const snapshot: Record<string, string> = {};
  let verifiedCount = 0;
  let unverifiedCount = 0;
  let cancelled = false;
  const { confirm } = payload;

  if (fields.some(f => f.repeatSection && !f.repeatRowKey)) bindRepeatRows(fields, payload.profile);

  // An answer already on the form wins, whether it was there before the look-up or was typed
  // while a card was waiting.
  const keepExisting = (field: FormField, resolved: ResolvedValue | null): boolean => {
    if (!preserveExistingAnswer(field, resolved)) return false;
    if (field.status === 'unverified') {
      unverifiedCount++;
      filledFields.push(field);
    } else emptyFields.push(field);
    const current = readFieldValue(field);
    if (current) snapshot[field.name || field.id] = current;
    return true;
  };

  type Pause = (field: FormField, value: string | null, source: FillSource | undefined, kind: 'answer' | 'file') => Promise<Decision | null>;
  const askNow: Pause = (field, value, source, kind) => askApplicant(field, value, source, kind, confirm);
  /** How a line gets its decision: its own card, or its group's (collected first, answered after). */
  let pause: Pause = askNow;

  /**
   * Interactive fill: show the proposal and wait. Returns the value to write, or null when the
   * field is finished without a write (skipped, cancelled, replaced, or answered on the form
   * while the card was open).
   */
  const approved = async (
    field: FormField, proposed: string | null, resolved: ResolvedValue | null, kind: 'answer' | 'file'
  ): Promise<string | null> => {
    if (!confirm) return proposed;
    const key = field.questionKey;
    const kept = key && kind === 'answer' ? payload.carried?.get(key) : undefined;
    if (kept !== undefined) payload.carried!.delete(key!);
    // Approved on a group card in an earlier pass: written now without a second card, unless
    // the control that replaced the old one no longer offers that choice.
    const stillOffered = kept !== undefined && (kept === proposed || !field.options?.length ||
      field.options.some(option => option.trim().toLowerCase() === kept.trim().toLowerCase()));
    const decision: Decision | null = stillOffered ? { action: 'fill', values: [kept!] } :
      await pause(field, proposed, proposed ? resolved?.source ?? 'answer' : undefined, kind);
    // Deferred: this line belongs to a group whose card has not been shown yet.
    if (!decision) return null;
    if (decision.action === 'cancel') {
      cancelled = true;
      field.status = 'skipped';
      field.statusReason = 'run_cancelled';
      emptyFields.push(field);
      return null;
    }
    if (!field.element.isConnected) {
      field.status = 'skipped';
      field.statusReason = 'control_replaced';
      emptyFields.push(field);
      return null;
    }
    if (keepExisting(field, resolved)) return null;
    const value = decision.action === 'fill' ? decision.values[0] ?? '' : '';
    if (decision.action === 'skip' || (!value && kind === 'answer')) {
      markSkippedByApplicant(field, proposed);
      emptyFields.push(field);
      return null;
    }
    field.cardDecision = value === proposed ? { action: 'approved' } : { action: 'edited', was: proposed ?? '', value };
    return value;
  };

  /** Write an approved answer for a field the engine would otherwise have left for review. */
  const writeApplicantAnswer = async (field: FormField, value: string): Promise<void> => {
    try {
      const outcome = await fillFieldWithValue(field, value, resolveDictionaryHint(field.canonical, undefined, field.label));
      recordOutcome(field, outcome, null);
      if (outcome.status === 'verified' || outcome.status === 'unverified') {
        field.source = 'manual';
        filledFields.push(field);
        if (outcome.status === 'verified') verifiedCount++;
        else unverifiedCount++;
        snapshot[field.name || field.id] = outcome.value || value;
      } else emptyFields.push(field);
    } catch (err) {
      console.warn(`[Odos] Error setting field ${field.label}:`, err);
      field.status = 'failed';
      field.statusReason = 'exception';
      emptyFields.push(field);
    }
  };

  /** One field, start to finish: look up, leave an existing answer alone, ask, write, record. */
  const processField = async (field: FormField): Promise<void> => {
    if (field.type === 'file') identifyDocument(field, payload);
    if (field.manualOnlyReason || field.type === 'manual') {
      field.status = 'skipped';
      field.statusReason = field.manualOnlyReason || 'unsupported_control';
      emptyFields.push(field);
      return;
    }
    if (field.status === 'verified') {
      if (verifyFieldCommit(field)) verifiedCount++;
      else {
        field.status = 'unverified';
        field.statusReason = 'value_not_retained';
        unverifiedCount++;
      }
      filledFields.push(field);
      return;
    }
    // Files use a binary source. Other fields resolve first so edits made while
    // an asynchronous answer lookup is running are visible before any write.
    const resolved = field.type === 'file' || (hasAnswer(field) && !field.multiple && field.type !== 'checkbox_group') ||
      hasPartialAnswer(field) ? null : await resolveFieldValue(field, payload);
    if (!field.element.isConnected) {
      field.status = 'skipped';
      field.statusReason = 'control_replaced';
      emptyFields.push(field);
      return;
    }
    if (keepExisting(field, resolved)) return;
    if (field.type === 'file') {
      // Ask only when there is a document Odos would attach; otherwise the usual outcome
      // (manual upload, nothing saved) goes to the summary.
      const attachable = confirm && field.documentFileName && !field.manualOnlyReason && payload.adapterId !== 'workday' &&
        field.documentRole !== 'other' && payload.documentSelections?.[field.documentRole!] !== null;
      if (attachable && await approved(field, field.documentFileName!, null, 'file') === null) return;
      // The applicant may have chosen another saved file on the card.
      if (payload.currentDocumentSelections) payload.documentSelections = payload.currentDocumentSelections();
      const outcome = attachApplicationDocument(field, payload);
      recordOutcome(field, outcome, null);
      if (outcome.status === 'verified') {
        field.source = 'resume';
        field.confidence = 'high';
        field.matchedReason = 'document:' + field.documentRole;
        verifiedCount++;
        filledFields.push(field);
        snapshot[field.name || field.id] = '[Uploaded: ' + outcome.value + ']';
      } else emptyFields.push(field);
      return;
    }

    if (isEssayQuestion(field)) {
      const draft = reviewableDraft(field.label, payload.profile, answersForContext(payload.answers, payload.answerContext));
      if (confirm) {
        field.answerId = draft?.answerId;
        const value = await approved(field, draft?.text ?? null, null, 'answer');
        if (value !== null) await writeApplicantAnswer(field, value);
        return;
      }
      field.status = 'skipped';
      field.statusReason = draft ? 'review_draft' : 'no_match';
      field.suggestion = draft ? { text: draft.text, score: 1, source: 'answer' } : undefined;
      field.answerId = draft?.answerId;
      emptyFields.push(field);
      return;
    }

    // 2. Value mapping
    if (confirm && (resolved?.reviewOnly || !resolved || !resolved.value)) {
      // Review-only answers and questions with no answer are asked instead of left for the summary.
      field.answerId = resolved?.answerId;
      field.canonical = resolved?.canonical ?? field.canonical;
      let closest: FormField['suggestion'];
      if (!resolved?.value) {
        const ranked = rankStoredAnswers(field.label, answerCandidates(field, payload.answers, payload.answerContext), 1);
        if (ranked.length > 0 && ranked[0].score >= 0.5) closest = { text: ranked[0].answer.answer, score: ranked[0].score, source: 'answer' };
      }
      field.suggestion = closest;
      const value = await approved(field, resolved?.value || null, null, 'answer');
      if (value !== null) await writeApplicantAnswer(field, value);
      else if (field.statusReason === 'applicant_skipped' && closest) field.suggestion = closest;
      return;
    }
    if (resolved?.reviewOnly) {
      field.status = 'skipped';
      field.statusReason = 'answer_requires_review';
      field.answerId = resolved.answerId;
      field.suggestion = { text: resolved.value, score: 1, source: 'answer' };
      emptyFields.push(field);
      return;
    }
    if (!resolved || !resolved.value) {
      field.status = 'failed';
      field.statusReason = 'no_match';
      const ranked = rankStoredAnswers(field.label, answerCandidates(field, payload.answers, payload.answerContext), 1);
      if (ranked.length > 0 && ranked[0].score >= 0.5) {
        field.suggestion = { text: ranked[0].answer.answer, score: ranked[0].score, source: 'answer' };
      }
      emptyFields.push(field);
      return;
    }

    const proposedValue = stripPhonePrefix(field, resolved.value);
    const hint = resolveDictionaryHint(resolved.canonical, resolved.answerCategory, field.label);
    const valToSet = await approved(field, proposedValue, resolved, 'answer');
    if (valToSet === null) return;
    if (valToSet !== proposedValue) {
      // The applicant changed the proposal: it is their answer, not the profile's.
      await writeApplicantAnswer(field, valToSet);
      return;
    }

    // 3. Fill under the verified-fill contract
    try {
      const outcome = await fillFieldWithValue(field, valToSet, hint);
      recordOutcome(field, outcome, resolved);
      if (outcome.status === 'verified' || outcome.status === 'unverified') {
        filledFields.push(field);
        if (outcome.status === 'verified') verifiedCount++;
        else unverifiedCount++;
        snapshot[field.name || field.id] = outcome.value || valToSet;
      } else {
        emptyFields.push(field);
      }
    } catch (err) {
      console.warn(`[Odos] Error setting field ${field.label}:`, err);
      field.status = 'failed';
      field.statusReason = 'exception';
      emptyFields.push(field);
    }
  };

  const markCancelled = (field: FormField) => {
    if (field.status) return;
    field.status = 'skipped';
    field.statusReason = 'run_cancelled';
    emptyFields.push(field);
  };

  // Only the generic adapter records a field's canonical key at discovery; the address rule needs it everywhere.
  const canonicalOf = (field: FormField) => field.canonical ?? mapElementToCanonical(field.element, { labelText: field.label }).canonical;
  for (const unit of confirm ? proposalUnits(fields, canonicalOf) : fields.map(field => ({ fields: [field] } as ProposalUnit))) {
    if (cancelled) {
      unit.fields.forEach(markCancelled);
      continue;
    }
    if (unit.fields.length === 1) {
      await processField(unit.fields[0]);
      continue;
    }
    // A group (a job, a school, an address) is asked about once. First every line is looked up;
    // lines that need no card (already answered, not answerable) finish here.
    const lines: Array<{ field: FormField; value: string | null; source: FillSource | undefined }> = [];
    pause = async (field, value, source) => {
      lines.push({ field, value, source });
      return null;
    };
    try {
      for (const field of unit.fields) await processField(field);
    } finally {
      pause = askNow;
    }
    if (lines.length === 0) continue;
    if (lines.length === 1) {
      await processField(lines[0].field);
      continue;
    }
    const decision = await confirm!({ fields: lines.map(l => l.field), values: lines.map(l => l.value), sources: lines.map(l => l.source), kind: 'answer', title: unit.title });
    if (decision.action === 'cancel') {
      cancelled = true;
      lines.forEach(l => markCancelled(l.field));
      continue;
    }
    // The lines are not independent: writing a country can replace the state control. So they
    // are written in order, and each line's control and answer are looked up again just before.
    pause = async field => {
      const i = lines.findIndex(l => l.field === field);
      return decision.action === 'skip' ? decision : { action: 'fill', values: [decision.values[i] ?? ''] };
    };
    try {
      for (const line of lines) await processField(line.field);
    } finally {
      pause = askNow;
    }
    // An approved line whose control an earlier line replaced is written in the next pass,
    // from the approval already given.
    if (decision.action === 'fill' && payload.carried) {
      lines.forEach((line, i) => {
        if (line.field.statusReason === 'control_replaced' && line.field.questionKey && decision.values[i]) {
          payload.carried!.set(line.field.questionKey, decision.values[i]);
        }
      });
    }
  }

  // Some pages roll a value back asynchronously. Preserve the discrepancy for review.
  await new Promise((r) => setTimeout(r, 50));
  for (const f of filledFields) {
    if (f.status === 'verified' && !verifyFieldCommit(f)) {
      f.status = 'unverified';
      f.statusReason = 'value_not_retained';
      verifiedCount--;
      unverifiedCount++;
    }
  }

  return { filledFields, emptyFields, fieldValuesSnapshot: snapshot, verifiedCount, unverifiedCount, ...(cancelled ? { cancelled } : {}) };
}
