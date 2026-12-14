/**
 * One Odos run on one application, possibly spanning several pages.
 *
 *   start ─► resolve adapter + data + application record
 *     └─► loop:  fill page ─► decide ─┬─ advance: click Next, wait for the step to change ─┐
 *                    ▲                └─ stop: show panel with the reason                   │
 *                    └──────────────────────────────────────────────────────────────────────┘
 *
 * Stops (never submits): single-page ATS, review page, required fields unanswered, validation
 * errors, no safe Next button, page did not change, page limit, auto-advance off, cancelled.
 *
 * Interactive fill (settings.fillMode 'interactive'): the engine asks before each answer through
 * `confirmCard`, and every step ends in a stop. `step_done` is the clean one: its Continue, or
 * the applicant's own Next, moves on.
 *
 *   filling ─► awaiting card ─┬─ approve | edit | skip ─► filling ─► … ─► stop (step_done | …)
 *                             ├─ panel closed ──────────► run cancelled
 *                             ├─ Submit or Next pressed ► card withdrawn ─► stop, saying why
 *                             └─ page changed ──────────► run ends: "press Fill again"
 * When advancing may reload the page, the background is asked to resume this run on the next
 * load (RunContinuation), so server-rendered wizards keep the same application record.
 */

import { AtsAdapter, FormField } from '../adapters/types';
import { findMatchingAdapter } from '../adapters';
import { attachApplicationDocument, fillFieldWithValue } from '../autofillEngine';
import type { ReviewPanelController, PageStatus } from '../ui/panel';
import type { Decision as CardDecision, Proposal, RowPlan } from '../proposal';
import { detectPageCaptcha } from '../captcha';
import { FillOutcome, restoreField } from '../../core/filler';
import { resolveCanonicalValue, resolveDictionaryHint } from '../../core/fieldSchema';
import { applyProfileSet } from '../../core/profileSets';
import { isElementVisible, waitForSettle } from '../../core/dom';
import { documentForRole, roleForUpload } from '../../core/applicationDocuments';
import { scopeForKind, scopeForQuestion, type AnswerContext } from '../../core/answerPolicy';
import { manualStateReadable } from '../adapters/questionInventory';
import { BUILD_ID } from '../../core/buildInfo';
import { isSameJobUrl } from '../../core/dedupe';
import { Application, DocumentRole, Job, Profile } from '../../core/models';
import { clickAdvanceButton, controlText, describeStop, isSafeToAdvance, NEXT_TEXT, StopReason, waitForPageChange } from '../../core/navigation';
import { isSubmitControl } from '../submitGuard';
import { checkBeforeNext, fillCurrentPage, refreshCurrentPage, formIsUpdating, PageFillResult } from './pageFill';
import { acceptCurrentAnswer, collectManualEdits, hasAnswer, hasPartialAnswer, isValidAnswer, readFieldValue, verifyFieldCommit, ManualEdit, snapshotAnswers } from './fieldValues';
import { ACTION_SELECTOR, isFinalApplicationAction, watchApplicationReview } from './singlePageReview';
import { receiptSelectors, watchApplicationConfirmation } from '../adapters/confirmation';
import { attachLearningListeners } from './learning';
import {
  armContinuation,
  armSubmission,
  disarmContinuation,
  getApplicationRecord,
  getSubmissionMarker,
  getPageData,
  getResumeFile,
  setApplicationDocument,
  setApplicationProfileSet,
  logPrefilledApplication,
  logSubmission,
  openSubmittedApplication,
  PageData,
  ResumeFile,
  RunContinuation,
  saveAnswer,
  semanticMatch,
  type SubmissionSnapshot
} from './messaging';

const PAGE_CHANGE_TIMEOUT_MS = 15000;

/** E4: what the applicant decided on a step's cards. Counts only, never values. */
export interface CardCounts { approved: number; edited: number; skipped: number; dropped: number }

export interface PageRecord {
  index: number;
  title: string;
  fill: PageFillResult;
  cards?: CardCounts;
}

export interface Decision {
  action: 'advance' | 'stop';
  reason?: StopReason;
  message: string;
  next?: HTMLElement;
}

/**
 * Pure decision for the current page, given the navigator's view of it.
 */
export function decideNextStep(
  adapter: AtsAdapter,
  page: PageRecord,
  opts: { autoAdvance: boolean; pageLimitReached: boolean; reviewed?: Set<FormField> },
  doc: Document = document
): Decision {
  const nav = adapter.navigation;
  if (nav.multiPage && nav.isFinalPage(doc)) return { action: 'stop', reason: 'review_page', message: describeStop('review_page') };
  if (nav.multiPage && !opts.autoAdvance && adapter.id !== 'workday') return { action: 'stop', reason: 'auto_advance_off', message: describeStop('auto_advance_off') };
  if (formIsUpdating(adapter.applicationRoot?.(doc) || doc)) {
    return { action: 'stop', reason: 'review_fields', message: 'The form is updating. Check the answers again when it finishes.' };
  }

  const active = page.fill.fields.filter(f => f.element.isConnected && !f.element.matches(':disabled') && (f.type === 'file' || isElementVisible(f.element)));
  const unanswered = active.filter(f => f.required && !f.confirmedOnForm && (!hasAnswer(f) || !isValidAnswer(f)));
  const recheck = !nav.multiPage;
  if (unanswered.length > 0) return { action: 'stop', reason: 'needs_input', message: describeStop('needs_input', { required: unanswered.length, recheck }) };

  const errors = nav.validationErrors(doc, adapter.applicationRoot?.(doc) || undefined);
  if (errors.length > 0) return { action: 'stop', reason: 'validation_errors', message: describeStop('validation_errors', { errors, recheck }) };
  const needsReview = (f: FormField) => {
    if (f.confirmedOnForm) return false;
    if (f.status === 'unverified' || f.statusReason === 'question_added' || hasPartialAnswer(f) || (hasAnswer(f) && !isValidAnswer(f))) return true;
    if (f.manualOnlyReason && f.manualOnlyReason !== 'unsupported_control' && f.status === 'skipped' && !opts.reviewed?.has(f)) return true;
    if (hasAnswer(f) || opts.reviewed?.has(f)) return false;
    return f.status === 'failed' || f.status === 'skipped';
  };
  if ((adapter.id === 'workday' || !nav.multiPage) && (active.some(needsReview) || page.fill.removedAnswers?.some(f => !f.removalReviewed))) {
    return { action: 'stop', reason: 'review_fields', message: describeStop('review_fields', { recheck }) };
  }
  if (!nav.multiPage) return { action: 'stop', reason: 'single_page', message: describeStop('single_page') };
  if (!opts.autoAdvance) return { action: 'stop', reason: 'auto_advance_off', message: describeStop('auto_advance_off') };

  const next = nav.findNextButton(doc);
  if (!next) return { action: 'stop', reason: 'no_next_button', message: describeStop('no_next_button') };
  if (!isSafeToAdvance(next)) {
    if (NEXT_TEXT.test(controlText(next)) && isSubmitControl(next)) {
      return { action: 'stop', reason: 'manual_next', message: describeStop('manual_next', { next: controlText(next) }), next };
    }
    return { action: 'stop', reason: 'no_next_button', message: describeStop('no_next_button') };
  }
  if (opts.pageLimitReached) return { action: 'stop', reason: 'page_limit', message: describeStop('page_limit') };
  if (adapter.id === 'workday' && !active.length) return { action: 'stop', reason: 'manual_next', message: 'Odos could not identify a question on this step. Check the form, then use its Next button.', next };
  return { action: 'advance', message: '', next };
}

export class ApplicationRun {
  constructor(private readonly Panel: typeof ReviewPanelController) {}

  private adapter!: AtsAdapter;
  private data!: PageData;
  /** The saved profile with the chosen set of country-specific details applied. */
  private profile!: Profile;
  private profileSetLabel?: string;
  private job!: Partial<Job>;
  private application!: Application;
  private isDuplicate = false;
  private stopConfirmation?: () => void;
  private stopFinalAction?: () => void;
  private submissionAttempt?: { snapshot: SubmissionSnapshot; saved: Promise<void> };
  private documents: Partial<Record<DocumentRole, ResumeFile>> = {};
  private pages: PageRecord[] = [];
  private panel: ReviewPanelController | null = null;
  private stopLearning: (() => void) | null = null;
  private submittedSoFar: Record<string, string> = {};
  private pageOffset = 0;
  private cancelled = false;
  private recordingSubmission = false;
  private submissionRecorded = false;
  private running = false;
  private optionalReviewed = new Set<FormField>();
  private lastStop: Decision | null = null;
  private stopManualNext?: () => void;
  private stopWatchingEdits?: () => void;
  private stopSinglePageReview?: () => void;
  private displayedReview = '';
  private clickingNext = false;
  private stopBusyGuard?: () => void;
  /** A card is on screen and the run is waiting for the applicant, possibly for minutes. */
  private awaitingCard = false;
  /** The applicant pressed the form's Submit or Next while a card waited. */
  private interrupted?: 'Submit' | 'Next';
  private pageChanged = false;
  private cardCounts: CardCounts = { approved: 0, edited: 0, skipped: 0, dropped: 0 };
  /** The applicant's last trusted key press since the previous card was in the form (E2 focus rule). */
  private typedInForm = false;
  private stopWatchingTyping?: () => void;
  /** The step (by page signature) on which the applicant said not to add rows. */
  private rowsDeclinedOn?: string;

  private get interactive(): boolean {
    return this.data.settings.fillMode === 'interactive';
  }

  get isRunning(): boolean {
    return this.running;
  }

  get currentPage(): PageRecord | undefined {
    return this.pages[this.pages.length - 1];
  }

  private get allFields(): FormField[] {
    return this.pages.flatMap((p) => p.fill.fields);
  }

  /** Starts a run (or resumes one carried across a page load). Returns a status line. */
  async start(continuation?: RunContinuation): Promise<string> {
    const url = new URL(window.location.href);
    const adapter = findMatchingAdapter(url, document);
    if (!adapter || (adapter.applicationRoot && !adapter.applicationRoot(document))) throw new Error('No supported ATS form detected on this page.');
    this.adapter = adapter;
    this.data = await getPageData();

    const record = continuation ? await getApplicationRecord(continuation.applicationId, continuation.jobId) : null;
    if (record && continuation && !record.application.archivedAt) {
      if (record.application.status === 'submitted' || await getSubmissionMarker(record.job.url, record.job)) return this.blockSubmitted();
      this.job = record.job;
      this.application = record.application;
      this.isDuplicate = true;
      this.pageOffset = continuation.pageIndex;
      this.submittedSoFar = { ...continuation.submittedSoFar };
    } else {
      const jobPartial = adapter.extractJob(document, url);
      const resumeId = this.data.defaultResume?.id;
      const logged = await logPrefilledApplication({
        company: jobPartial.company,
        title: jobPartial.title,
        location: jobPartial.location,
        url: jobPartial.url || window.location.href,
        descriptionText: jobPartial.descriptionText,
        resumeId
      });
      if (logged.alreadyApplied) return this.blockSubmitted();
      this.job = logged.job;
      this.application = logged.application;
      this.isDuplicate = logged.isDuplicate;
    }

    if (!this.adapter.navigation.multiPage && this.adapter.applicationRoot) {
      this.stopSinglePageReview = watchApplicationReview(
        () => location.href === url.href || isSameJobUrl(url.href, location.href) ? this.adapter.applicationRoot!(document) : null,
        form => this.currentPage?.fill.fields.some(f => form.contains(f.element)) ?? false,
        (submitting, trusted) => this.checkSinglePage(submitting, trusted),
        () => this.captureSubmissionAttempt()
      );
    }
    if (this.cancelled || !await this.chooseProfileSet()) return this.stoppedMessage();
    await this.loadDocuments();
    if (!this.stopSinglePageReview) this.watchFinalAction(url);
    if (this.adapter.id === 'workday') {
      const holdNext = (event: Event) => {
        if (!this.running || this.clickingNext) return;
        const next = this.adapter.navigation.findNextButton(document);
        if (next && event.composedPath().includes(next) && NEXT_TEXT.test(controlText(next))) {
          // Held as before, but the waiting card ends and the step summary says why.
          if (this.awaitingCard && event.isTrusted) this.interruptCard('Next');
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      };
      window.addEventListener('click', holdNext, true);
      this.stopBusyGuard = () => window.removeEventListener('click', holdNext, true);
    }

    return this.loop({ fillFirst: true });
  }

  /**
   * With more than one set of details saved (a US and a Canadian address, say), the applicant
   * says which one this application uses before anything is typed. The answer is kept on the
   * application, so later steps and reruns do not ask again. False when they closed the panel.
   */
  private async chooseProfileSet(change = false): Promise<boolean> {
    // The question is worded in the review bundle, which has room for the country tables.
    const question = this.Panel.profileSetQuestion(this.data.profile, this.job);
    const choices = question?.choices ?? [];
    let id = change ? undefined : this.application.profileSetId;
    if (question && !choices.some(choice => choice.id === id)) {
      if (!this.panel) this.showWorking('');
      id = await this.panel!.ask(question) ?? undefined;
      if (!id || this.cancelled) return false;
      try {
        this.application = await setApplicationProfileSet(this.application.id, id);
      } catch (err) {
        console.warn('[Odos] Could not remember which details to use:', err);
      }
    }
    this.profile = applyProfileSet(this.data.profile, id);
    this.profileSetLabel = choices.find(choice => choice.id === id)?.label;
    return true;
  }

  /** Panel "Change": pick another set, then replace the answers on this step that came from it. */
  private async changeProfileSet(): Promise<void> {
    const page = this.currentPage;
    if (this.running || !page || !await this.chooseProfileSet(true)) return;
    this.running = true;
    try {
      this.showWorking('Updating your details…');
      for (const f of page.fill.fields) {
        if (!f.canonical || (f.source !== 'profile' && hasAnswer(f))) continue;
        const value = resolveCanonicalValue(f.canonical, this.profile, this.data.answers, { rowIndex: f.rowIndex, question: f.label, jobCountry: this.job.location });
        if (!value || value === f.matchedValue) continue;
        await this.fillFromPanel(f, value, false);
        if (f.source === 'manual') f.source = 'profile';
      }
    } finally {
      this.running = false;
    }
    this.stop(this.checkNavigation(page));
  }

  blockSubmitted(): string {
    if (this.lastStop?.reason === 'already_applied') return this.lastStop.message;
    this.cancel();
    if (!this.submissionRecorded && !this.recordingSubmission) {
      this.panel?.destroy();
      this.panel = null;
    }
    const message = describeStop('already_applied');
    this.lastStop = { action: 'stop', reason: 'already_applied', message };
    return message;
  }

  /** Panel "Continue": the user fixed the current page; re-check it and move on. */
  async resume(): Promise<string> {
    if (this.submissionRecorded || this.lastStop?.reason === 'already_applied') return this.blockSubmitted();
    if (this.running) return 'Already running.';
    this.cancelled = false;
    return this.loop({ fillFirst: false });
  }

  cancel(keepReceiptListener = false): void {
    this.cancelled = true;
    if (!keepReceiptListener) {
      this.stopConfirmation?.();
      this.stopFinalAction?.();
      this.stopSinglePageReview?.();
    }
    this.stopManualNext?.();
    this.stopWatchingEdits?.();
    this.stopBusyGuard?.();
    this.stopLearning?.();
    this.stopWatchingTyping?.();
    disarmContinuation();
  }

  private stoppedMessage(): string {
    return describeStop(this.lastStop?.reason === 'already_applied' ? 'already_applied' : 'cancelled');
  }

  private async loop(opts: { fillFirst: boolean }): Promise<string> {
    this.running = true;
    try {
      let fill = opts.fillFirst;
      // Interactive fill moves on only when asked: Continue allows one step, a new step none.
      let mayAdvance = !opts.fillFirst;
      const pageLimit = (opts.fillFirst ? 0 : this.pages.length) + this.data.settings.maxPagesPerRun;
      for (;;) {
        if (this.cancelled) return this.stoppedMessage();

        if (fill || !this.currentPage) await this.fillPage();
        else if (this.adapter.id === 'workday' || !this.adapter.navigation.multiPage) {
          const page = this.currentPage;
          for (const f of page.fill.fields) {
            if (f.statusReason === 'run_cancelled' && this.interactive && !hasAnswer(f)) {
              // Its card was never shown: Submit or Next ended the questions early. Ask it now.
              f.status = undefined;
              f.statusReason = 'question_added';
              continue;
            }
            if (f.status !== 'failed' && f.status !== 'skipped') continue;
            if (f.statusReason === 'existing_answer') continue;
            if (hasAnswer(f)) acceptCurrentAnswer(f);
            else if (!f.required) this.optionalReviewed.add(f);
          }
          await refreshCurrentPage(page.fill, this.fillInput());
        }
        fill = true;
        if (this.cancelled) return this.stoppedMessage();
        if (this.pageChanged) return this.endAfterPageChange();

        const page = this.currentPage!;
        const pageLimitReached = this.pages.length >= pageLimit;
        const interactive = this.interactive;
        // A question the applicant skipped on its card has been reviewed; it is not asked about again.
        if (interactive) for (const f of page.fill.fields) if (f.statusReason === 'applicant_skipped' && !f.required) this.optionalReviewed.add(f);
        let decision = decideNextStep(this.adapter, page, { autoAdvance: interactive || this.data.settings.autoAdvancePages, pageLimitReached, reviewed: this.optionalReviewed });
        if (interactive && decision.action === 'advance' && (!mayAdvance || this.interrupted)) {
          decision = { action: 'stop', reason: 'step_done', message: describeStop('step_done'), next: decision.next };
        }
        mayAdvance = false;
        if (this.interrupted) {
          decision = { ...decision, message: `Odos stopped asking because you pressed ${this.interrupted}. ${decision.message}` };
          this.interrupted = undefined;
        }

        if (decision.action === 'stop') {
          if ((decision.reason === 'manual_next' || decision.reason === 'step_done') && this.adapter.id !== 'workday') await armContinuation(this.continuationFor(page));
          if (this.cancelled) { disarmContinuation(); return this.stoppedMessage(); }
          return this.stop(decision);
        }

        const advanced = await this.advance(page, decision.next!);
        if (this.cancelled) return this.stoppedMessage();
        if (typeof advanced === 'object') return this.stop(advanced);
        if (!advanced) {
          const errors = this.adapter.navigation.validationErrors(document);
          return this.stop(
            errors.length > 0
              ? { action: 'stop', reason: 'validation_errors', message: describeStop('validation_errors', { errors }) }
              : { action: 'stop', reason: 'did_not_advance', message: describeStop('did_not_advance') }
          );
        }
      }
    } finally {
      this.running = false;
    }
  }

  private get answerContext(): AnswerContext {
    return { employer: this.job.company, applicationId: this.application.id, jobCountry: this.job.location };
  }

  private fillInput() {
    return {
      adapter: this.adapter,
      profile: this.profile,
      answers: this.data.answers,
      answerContext: this.answerContext,
      documentSelections: this.application.documentSelections,
      // A file chosen on a card changes the selection in the middle of a fill.
      currentDocumentSelections: () => this.application.documentSelections,
      documents: this.documents,
      resumeFile: this.documents.resume || null,
      semanticMatch: semanticMatch,
      confirm: this.interactive ? (proposal: Proposal) => this.confirmCard(proposal) : undefined,
      confirmRows: this.interactive ? (plan: RowPlan) => this.confirmRows(plan) : undefined
    };
  }

  /** Shows something that waits for the applicant, for as long as they take. */
  private async awaitApplicant<T>(show: (focus: boolean) => Promise<T>): Promise<T> {
    // A pick on the page while a card waits must not also be offered for saving.
    this.stopLearning?.();
    this.stopLearning = null;
    this.watchTyping();
    const nav = this.adapter.navigation;
    const before = nav.pageSignature(document);
    // Nothing else notices a step change during a fill; a card about the old step must not stay.
    const watcher = setInterval(() => {
      if (nav.pageSignature(document) === before) return;
      this.pageChanged = true;
      this.panel?.cancelCard();
    }, 400);
    this.awaitingCard = true;
    try {
      return await show(!this.typedInForm);
    } finally {
      this.awaitingCard = false;
      this.typedInForm = false;
      clearInterval(watcher);
    }
  }

  /** Interactive fill: asked before the form's Add button is pressed. A "no" holds for the step. */
  private async confirmRows(plan: RowPlan): Promise<boolean> {
    if (this.cancelled || this.interrupted || this.pageChanged || !this.panel) return false;
    const step = this.adapter.navigation.pageSignature(document);
    if (this.rowsDeclinedOn === step) return false;
    const answer = await this.awaitApplicant(focus => this.panel!.proposeRows(plan, { focus }));
    if (answer === false) this.rowsDeclinedOn = step;
    return answer === true;
  }

  /**
   * Interactive fill: the engine calls this after it has looked an answer up and before it
   * writes. The run waits here for as long as the applicant takes.
   */
  private async confirmCard(proposal: Proposal): Promise<CardDecision> {
    if (this.cancelled || this.interrupted || this.pageChanged || !this.panel) return { action: 'cancel' };
    const upload = proposal.kind === 'file' ? proposal.fields[0] : undefined;
    if (upload?.documentRole) {
      // The résumé step: every saved file of this kind can be chosen on the card.
      const role = upload.documentRole;
      const current = documentForRole(this.data.profile, this.application.documentSelections, role)?.id;
      proposal = { ...proposal, documents: this.data.profile.resumes.filter(doc => (doc.role ?? 'resume') === role)
        .map(doc => ({ id: doc.id, fileName: doc.fileName, current: doc.id === current })) };
    }
    let decision = await this.awaitApplicant(focus => this.panel!.propose(proposal, { focus }));
    if (decision.action === 'cancel') return decision;
    if (decision.action === 'fill' && decision.documentId && upload?.documentRole) {
      try {
        // Kept on the application, so a later step or a rerun attaches the same file.
        this.application = await setApplicationDocument(this.application.id, upload.documentRole, decision.documentId);
        await this.loadDocument(upload.documentRole);
      } catch (err) {
        console.warn('[Odos] Could not switch to the chosen file:', err);
        this.panel?.notify('Couldn’t use that file. Nothing was attached; choose it on the form.');
        decision = { action: 'skip' };
      }
    }
    const counts = this.cardCounts;
    if (proposal.fields.some(f => !f.element.isConnected)) counts.dropped++;
    else if (decision.action === 'skip') counts.skipped++;
    else if (decision.values.some((value, i) => value !== (proposal.values[i] ?? ''))) counts.edited++;
    else counts.approved++;
    return decision;
  }

  /**
   * Every answer the applicant gave that Odos did not already have: edits made on a card, on any
   * step, and answers typed straight into the form. Asked about once, after the application is submitted.
   */
  private applicantEdits(): ManualEdit[] {
    const typed = collectManualEdits(this.allFields, this.allSnapshots());
    const edits = new Map<FormField, ManualEdit>(typed.map(e => [e.field, e]));
    for (const field of this.allFields) {
      const decision = field.cardDecision;
      // Which file was attached is not an answer to remember.
      if (decision?.action !== 'edited' || field.type === 'file' || !field.label || field.label.length < 3) continue;
      // What is on the form now wins over what the card entered, if the applicant changed it again.
      edits.set(field, { field, value: edits.get(field)?.value || decision.value, ...(decision.was ? { was: decision.was } : {}) });
    }
    return [...edits.values()];
  }

  /** Withdraws the waiting card because the applicant pressed the form's own Submit or Next. */
  private interruptCard(pressed: 'Submit' | 'Next'): void {
    this.interrupted = pressed;
    this.panel?.cancelCard();
  }

  /** E2 focus rule: a new card must not take focus from an applicant who is typing in the form. */
  private watchTyping(): void {
    if (this.stopWatchingTyping) return;
    const onKey = (event: Event) => {
      if (event.isTrusted) this.typedInForm = (event.target as Element | null)?.id !== 'odos-review-panel-host';
    };
    document.addEventListener('keydown', onKey, true);
    this.stopWatchingTyping = () => {
      document.removeEventListener('keydown', onKey, true);
      this.stopWatchingTyping = undefined;
    };
  }

  /** The step changed under a waiting card. Its questions belong to a page that is gone. */
  private endAfterPageChange(): string {
    const message = 'The page changed while Odos was waiting for your answer. Press Fill again to carry on from here.';
    this.cancel(true);
    this.lastStop = { action: 'stop', reason: 'cancelled', message };
    this.openPanel([], [], { pageNumber: this.pageOffset + this.pages.length, title: this.adapter.navigation.pageTitle(document), message, working: false });
    return message;
  }

  private cardSummary(): string {
    const lines = this.pages.filter(p => p.cards && Object.values(p.cards).some(Boolean))
      .map(p => `  page ${p.index}: approved ${p.cards!.approved}, edited ${p.cards!.edited}, skipped ${p.cards!.skipped}, dropped ${p.cards!.dropped}`);
    return lines.length ? `\nCards (asked before filling)\n${lines.join('\n')}` : '';
  }

  private async fillPage(): Promise<void> {
    this.optionalReviewed.clear();
    this.stopLearning?.();
    this.stopWatchingEdits?.();
    this.showWorking(this.interactive ? 'Looking up your answers…' : 'Filling in your saved answers…');
    const cards = this.cardCounts = { approved: 0, edited: 0, skipped: 0, dropped: 0 };
    const index = this.pageOffset + this.pages.length + 1;
    const title = this.adapter.navigation.pageTitle(document);
    const fill = await fillCurrentPage(this.fillInput());
    const page: PageRecord = { index, title, fill, cards };
    this.pages.push(page);
    this.Panel.reportFields(fill.fields, this.adapter.id, true);
  }

  private continuationFor(page: PageRecord): RunContinuation {
    return {
      applicationId: this.application.id,
      jobId: this.application.jobId,
      pageIndex: page.index,
      adapterId: this.adapter.id,
      sourceUrl: window.location.href,
      submittedSoFar: { ...this.submittedSoFar, ...snapshotAnswers(page.fill.fields, page.index, page.title) }
    };
  }

  /** Clicks Next and waits for the step to change. A full page load ends this script; the armed
   *  continuation resumes the run on the new page. */
  private async advance(page: PageRecord, next: HTMLElement): Promise<boolean | Decision> {
    const nav = this.adapter.navigation;
    const before = nav.pageSignature(document);
    await armContinuation(this.continuationFor(page));
    if (this.cancelled) { disarmContinuation(); return false; }
    if (this.adapter.id === 'workday') {
      const decision = this.checkNavigation(page);
      if (decision.action === 'stop') { disarmContinuation(); return decision; }
      next = decision.next!;
    }
    this.submittedSoFar = this.continuationFor(page).submittedSoFar;
    this.panel?.setStatus({ pageNumber: page.index, title: page.title, message: `Saving "${page.title || 'this page'}" and moving to the next step…`, working: true });
    this.clickingNext = true;
    try { clickAdvanceButton(next); } finally { this.clickingNext = false; }
    return this.waitForNextPage(before);
  }

  private checkNavigation(page: PageRecord): Decision {
    checkBeforeNext(page.fill, this.fillInput());
    return decideNextStep(this.adapter, page, { autoAdvance: true, pageLimitReached: false, reviewed: this.optionalReviewed });
  }

  private reviewState(page: PageRecord, decision: Decision): string {
    return JSON.stringify([decision.reason, decision.message, ...[...page.fill.fields, ...(page.fill.removedAnswers || [])].map(f =>
      [f.questionKey, f.required, f.status, f.statusReason, f.confirmedOnForm, f.missingFromStep, f.removalReviewed,
       f.matchedValue, f.status === 'unverified' ? readFieldValue(f) : null])]);
  }

  private checkSinglePage(submitting: boolean, trusted = false): boolean {
    if (this.cancelled || this.submissionRecorded) return true;
    if (this.awaitingCard) {
      // This press is held: the card ends, the step is checked, and the summary says why.
      if (submitting && trusted) this.interruptCard('Submit');
      return false;
    }
    const page = this.currentPage;
    if (!page || this.running || this.recordingSubmission) return false;
    const decision = this.checkNavigation(page);
    const state = this.reviewState(page, decision);
    if (state !== this.displayedReview || (submitting && decision.reason !== 'single_page')) {
      this.lastStop = decision;
      this.displayedReview = state;
      this.panel?.refreshReview(page.fill.filledFields, page.fill.emptyFields, this.pageStatus(page, decision), submitting && decision.reason !== 'single_page');
      this.listenForAnswers(page);
    }
    return decision.reason === 'single_page';
  }

  private async waitForNextPage(before: string): Promise<boolean> {
    const changed = await waitForPageChange(this.adapter.navigation, document, before, PAGE_CHANGE_TIMEOUT_MS);
    disarmContinuation();
    if (changed) await waitForSettle(document.body, 600, 8000);
    return changed;
  }

  private stop(decision: Decision): string {
    this.lastStop = decision;
    const page = this.currentPage;
    this.renderPanel(decision);
    const filled = this.pages.reduce((n, p) => n + p.fill.fields.filter(f => f.status === 'verified' && f.source !== 'existing' && f.source !== 'manual').length, 0);
    const toCheck = this.pages.reduce((n, p) => n + p.fill.unverifiedCount, 0);
    const pagesText = this.pages.length > 1 ? ` across ${this.pages.length} pages` : '';
    const check = toCheck > 0 ? ` (${toCheck} to check)` : '';
    return `Odos filled ${filled} fields${pagesText}${check}. ${decision.message}${page?.title ? ` [${page.title}]` : ''}`;
  }

  /** The panel opens as soon as Odos starts on a page, so the applicant sees what is happening. */
  private showWorking(message: string): void {
    const status: PageStatus = { pageNumber: this.pageOffset + this.pages.length + 1, title: this.adapter.navigation.pageTitle(document), message, working: true };
    if (this.panel) this.panel.setStatus(status);
    else this.openPanel([], [], status);
  }

  private openPanel(filledFields: FormField[], emptyFields: FormField[], status: PageStatus): void {
    const options = {
      job: this.job,
      application: this.application,
      atsName: this.adapter.name,
      filledFields,
      emptyFields,
      captcha: this.adapter.detectCaptcha ? this.adapter.detectCaptcha(document) : detectPageCaptcha(document),
      isDuplicate: this.isDuplicate,
      pageStatus: status,
      onContinue: () => void this.resume(),
      onConfirmSubmitted: () => this.markSubmitted(false),
      onViewApplication: () => openSubmittedApplication(this.application.id),
      onUndoPrefill: () => this.undoCurrentPage(),
      documents: this.data.profile.resumes,
      onChooseDocument: (field: FormField, id: string | null) => this.chooseDocument(field, id),
      onFillField: (field: FormField, value: string, remember: boolean, scope?: 'personal' | 'employer' | 'application') => this.fillFromPanel(field, value, remember, scope),
      answerContext: this.answerContext,
      onAcceptCurrent: (field: FormField) => {
        if (field.missingFromStep) {
          field.removalReviewed = true;
          return true;
        }
        if (field.type === 'manual' && !manualStateReadable(field)) {
          field.confirmedOnForm = true;
          field.status = 'skipped';
          field.statusReason = 'confirmed_on_form';
          return true;
        }
        if (!field.required && !hasAnswer(field) && !hasPartialAnswer(field) && isValidAnswer(field)) {
          field.status = 'verified';
          field.source = 'manual';
          field.statusReason = 'left_blank';
          field.matchedValue = '';
          field.matchedChoices = [];
          return true;
        }
        return acceptCurrentAnswer(field);
      },
      getManualEdits: () => this.applicantEdits(),
      onSaveAnswers: async (edits: ManualEdit[]) => {
        let failed = 0;
        for (const e of edits) {
          if (!await saveAnswer({ question: e.field.label, answer: e.value, answerId: e.field.answerId, scope: scopeForQuestion(e.field.label, this.answerContext) })) failed++;
        }
        // E1: the panel says the save failed and offers to try again.
        if (failed) throw new Error(`${failed} answer(s) could not be saved`);
        this.data.answers = (await getPageData()).answers;
      },
      earlierAnswers: this.pages.slice(0, -1).flatMap(p => p.fill.fields.flatMap((f): { label: string; value: string; decision?: 'approved' | 'edited' | 'skipped'; step: string }[] => {
        const step = p.title || `Page ${p.index}`;
        const card = f.cardDecision;
        if (f.type === 'file' || !f.label) return [];
        if (f.status === 'verified' || f.status === 'unverified') {
          // A question skipped on its card and then answered on the form is an answer, not a skip.
          return [{ label: f.label, value: (card?.action === 'edited' && card.value) || f.matchedValue || 'Filled', decision: card?.action === 'skipped' ? undefined : card?.action, step }];
        }
        return card?.action === 'skipped' ? [{ label: f.label, value: 'Not answered', decision: 'skipped', step }] : [];
      })),
      profileSet: this.profileSetLabel ? { label: this.profileSetLabel, onChange: () => void this.changeProfileSet() } : undefined,
      onClose: () => { this.cancel(true); this.panel = null; },
      getDiagnostics: () => this.Panel.reportFields(this.allFields, this.adapter.id) + this.cardSummary(),
      buildId: BUILD_ID
    };
    // One panel for the whole run: rebuilding it at every stop reopened a minimized panel and
    // left the previous step's questions on screen while the next step was being filled.
    if (this.panel) this.panel.update(options);
    else {
      this.panel = new this.Panel(options);
      this.panel.render();
    }
  }

  private renderPanel(decision: Decision): void {
    const page = this.currentPage;
    if (!page) return;
    const status = this.pageStatus(page, decision);
    if (!this.adapter.navigation.multiPage) this.displayedReview = this.reviewState(page, decision);
    this.openPanel(page.fill.filledFields, page.fill.emptyFields, status);
    this.stopWatchingEdits?.();
    this.watchApplicantEdits(page);
    this.stopManualNext?.();
    if (this.adapter.id === 'workday' && (status.canContinue || decision.reason === 'manual_next' || decision.reason === 'auto_advance_off')) this.watchManualNext(page);

    this.listenForAnswers(page);
  }

  private pageStatus(page: PageRecord, decision: Decision): PageStatus {
    return {
      pageNumber: page.index,
      title: page.title,
      message: decision.message,
      readyToSubmit: decision.reason === 'single_page' || decision.reason === 'review_page',
      recheck: !this.adapter.navigation.multiPage,
      canContinue: !this.adapter.navigation.multiPage || ['needs_input', 'review_fields', 'validation_errors', 'did_not_advance', 'page_limit', 'step_done'].includes(decision.reason || ''),
      working: false
    };
  }

  private listenForAnswers(page: PageRecord): void {
    this.stopLearning?.();
    this.stopLearning = attachLearningListeners(
      [...page.fill.emptyFields, ...page.fill.filledFields.filter((f) => f.status === 'unverified')],
      (field, value) => this.panel?.proposeAnswer(field, value)
    );
  }

  private watchApplicantEdits(page: PageRecord) {
    const capture = (event: Event) => {
      if (!event.isTrusted || !(event.target instanceof HTMLElement)) return;
      const target = event.target;
      const field = page.fill.fields.find(f => f.element === target || f.groupElements?.some(el => el === target) ||
        Object.values(f.dateParts || {}).some(el => el === target));
      if (!field) return;
      if (!acceptCurrentAnswer(field) && field.source === 'manual' && !readFieldValue(field)) {
        field.status = 'failed';
        field.statusReason = 'cleared_on_form';
        field.matchedValue = undefined;
        field.matchedChoices = undefined;
      }
    };
    document.addEventListener('input', capture, true);
    document.addEventListener('change', capture, true);
    this.stopWatchingEdits = () => {
      document.removeEventListener('input', capture, true);
      document.removeEventListener('change', capture, true);
    };
  }

  private watchManualNext(page: PageRecord): void {
    const nav = this.adapter.navigation;
    const listener = async (event: MouseEvent) => {
      const next = nav.findNextButton(document);
      if (this.running || this.cancelled || !next || !event.composedPath().includes(next) ||
          nav.isFinalPage(document) || !NEXT_TEXT.test(controlText(next))) return;
      const decision = this.checkNavigation(page);
      if (decision.action !== 'advance' && decision.reason !== 'manual_next') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.stop(decision);
        return;
      }
      if (!this.data.settings.autoAdvancePages && !this.interactive) {
        this.stopManualNext?.();
        this.stopWatchingEdits?.();
        return;
      }
      const before = nav.pageSignature(document);
      this.submittedSoFar = this.continuationFor(page).submittedSoFar;
      this.running = true;
      try {
        await armContinuation(this.continuationFor(page));
        if (await this.waitForNextPage(before) && !this.cancelled) {
          this.stopManualNext?.();
          await this.loop({ fillFirst: true });
        }
      } finally {
        this.running = false;
      }
    };
    document.addEventListener('click', listener, true);
    this.stopManualNext = () => document.removeEventListener('click', listener, true);
  }

  private allSnapshots() {
    const merged = new Map<FormField, ReturnType<PageFillResult['snapshots']['get']> & object>();
    for (const p of this.pages) p.fill.snapshots.forEach((v, k) => merged.set(k, v));
    return merged;
  }

  private async loadDocuments(): Promise<void> {
    if (this.adapter.id === 'workday') return;
    const roles: DocumentRole[] = ['resume', 'cover_letter', 'other'];
    await Promise.all(roles.map(role => this.loadDocument(role)));
  }

  private async loadDocument(role: DocumentRole): Promise<void> {
    const meta = documentForRole(this.data.profile, this.application.documentSelections, role);
    delete this.documents[role];
    if (meta) {
      const binary = await getResumeFile(meta.id);
      if (binary) this.documents[role] = binary;
    }
  }

  private async chooseDocument(field: FormField, id: string | null): Promise<Application> {
    const role = roleForUpload(field);
    this.application = await setApplicationDocument(this.application.id, role, id);
    field.documentRole = role;
    field.documentFileName = documentForRole(this.data.profile, this.application.documentSelections, role)?.fileName;
    if (id && role !== 'other' && this.adapter.id !== 'workday') {
      await this.loadDocument(role);
      const outcome = attachApplicationDocument(field, { ...this.fillInput(), adapterId: this.adapter.id });
      field.status = outcome.status;
      field.statusReason = outcome.reason;
      field.matchedValue = outcome.value;
      if (outcome.status === 'verified') field.source = 'manual';
      else throw new Error('The form did not keep the selected file. Choose it directly on the form.');
    } else {
      if (!id) delete this.documents[role];
      field.status = 'skipped';
      field.statusReason = hasAnswer(field) ? 'existing_answer' :
        this.adapter.id === 'workday' ? 'workday_upload_requires_human' : 'document_requires_human';
      field.matchedValue = hasAnswer(field) ? readFieldValue(field) : undefined;
    }
    return this.application;
  }

  private async fillFromPanel(field: FormField, value: string, remember: boolean, scope?: 'personal' | 'employer' | 'application'): Promise<FillOutcome> {
    const outcome = await fillFieldWithValue(field, value, resolveDictionaryHint(field.canonical, undefined, field.label));
    field.status = outcome.status;
    field.statusReason = outcome.reason;
    if (outcome.status === 'verified' || outcome.status === 'unverified') {
      field.matchedValue = outcome.value;
      field.matchedChoices = outcome.choices;
      field.source = 'manual';
      field.suggestion = undefined;
    }
    if (remember && field.label && outcome.status === 'verified') {
      await saveAnswer({ question: field.label, answer: value, answerId: field.answerId, scope: scope ? scopeForKind(scope, this.answerContext) : scopeForQuestion(field.label, this.answerContext) });
      this.data.answers = (await getPageData()).answers;
    }
    return outcome;
  }

  /** Undo reverses the step on screen; earlier steps were already saved by the ATS. */
  private async undoCurrentPage(): Promise<void> {
    const page = this.currentPage;
    if (!page) return;
    this.cancel();
    for (const f of page.fill.filledFields) {
      if (f.source === 'existing' || f.statusReason === 'manual_answer_confirmed' || f.confirmedOnForm || !verifyFieldCommit(f)) continue;
      const snap = page.fill.snapshots.get(f);
      if (!snap) continue;
      try {
        await restoreField(f, snap);
        f.status = undefined;
        f.matchedValue = undefined;
      } catch (err) {
        console.warn('[Odos] Undo failed for field', f.label, err);
      }
    }
    this.panel?.destroy();
    this.panel = null;
  }

  async markSubmitted(auto: boolean): Promise<boolean> {
    if (this.submissionRecorded) return true;
    if (this.recordingSubmission || !this.application) return false;
    this.recordingSubmission = true;
    const attempt = auto ? this.submissionAttempt : undefined;
    await attempt?.saved;
    const saved = await logSubmission(attempt?.snapshot ?? this.submissionSnapshot());
    this.recordingSubmission = false;
    if (!saved) {
      this.panel?.setStatus({
        pageNumber: this.currentPage?.index || 1, title: this.currentPage?.title || '',
        message: 'Odos could not save this submission. Select “Already submitted? Record it” to retry, or update the status in your dashboard.'
      });
      return false;
    }
    this.stopConfirmation?.();
    this.stopFinalAction?.();
    this.submissionRecorded = true;
    if (this.panel) {
      if (auto) this.panel.showSubmittedNotice();
    } else if (auto) {
      // Panel closed but the application went through: keep hand-typed answers as drafts.
      const edits = this.applicantEdits();
      for (const e of edits) void saveAnswer({ question: e.field.label, answer: e.value, answerId: e.field.answerId, scope: scopeForQuestion(e.field.label, this.answerContext), autoFill: false });
      if (edits.length > 0) console.log(`[Odos] Saved ${edits.length} hand-typed answer(s) as drafts.`);
    }
    return true;
  }

  private submissionSnapshot(): SubmissionSnapshot {
    return {
      applicationId: this.application.id,
      submittedAnswers: { ...this.submittedSoFar, ...snapshotAnswers(this.currentPage?.fill.fields || [], this.currentPage?.index, this.currentPage?.title) },
      resumeId: documentForRole(this.data.profile, this.application.documentSelections, 'resume')?.id
    };
  }

  private captureSubmissionAttempt(): void {
    if (this.submissionRecorded || this.recordingSubmission ||
        this.adapter.confirmationDetected(new URL(location.href), document)) return;
    const snapshot = this.submissionSnapshot();
    const saved = armSubmission(snapshot, receiptSelectors[this.adapter.id]);
    this.submissionAttempt = { snapshot, saved };
    this.stopConfirmation?.();
    const stop = watchApplicationConfirmation(() => {
      if (this.adapter.confirmationDetected(new URL(location.href), document)) void this.markSubmitted(true);
    });
    const timer = setTimeout(stop, 120_000);
    this.stopConfirmation = () => { stop(); clearTimeout(timer); };
  }

  private watchFinalAction(startUrl: URL): void {
    const onAction = (event: Event) => {
      if (!event.isTrusted || event.defaultPrevented || (this.running && !this.awaitingCard) || !this.adapter.navigation.isFinalPage(document)) return;
      if (location.href !== startUrl.href && !isSameJobUrl(startUrl.href, location.href)) return;
      const button = event instanceof SubmitEvent ? event.submitter :
        event.target instanceof Element ? event.target.closest(ACTION_SELECTOR) : null;
      if (!button || !isFinalApplicationAction(button)) return;
      const root = this.adapter.applicationRoot?.(document);
      if (this.adapter.id !== 'workday' && root && !root.contains(button)) return;
      if (this.adapter.id === 'workday' &&
          !button.matches('[data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"]') &&
          !button.closest('[data-automation-id="form-page"]')) return;
      // A card was waiting: the applicant's Submit ends the questions and is recorded as usual.
      if (this.awaitingCard) this.interruptCard('Submit');
      this.captureSubmissionAttempt();
    };
    window.addEventListener('click', onAction, true);
    window.addEventListener('submit', onAction, true);
    this.stopFinalAction = () => {
      window.removeEventListener('click', onAction, true);
      window.removeEventListener('submit', onAction, true);
    };
  }

  /** For tests and diagnostics. */
  get stopDecision(): Decision | null {
    return this.lastStop;
  }
}
