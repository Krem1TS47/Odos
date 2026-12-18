import { FormField } from '../adapters/types';
import type { Job, Application, Profile, ResumeMetadata } from '../../core/models';
import { profileSetChoices, suggestedSetId } from '../../core/profileSets';
import { CaptchaDetection } from '../captcha';
import { detectAts, type DetectionResult } from '../../detect';
import { FillOutcome } from '../../core/filler';
import { buildDiagnostics, diagnosticsToText, logDiagnostics } from '../../core/diagnostics';
import { PANEL_CSS } from './panel.styles';
import { roleForUpload, documentRoleLabel, documentForRole } from '../../core/applicationDocuments';
import { hasAnswer, readFieldValue, type ManualEdit } from '../run/fieldValues';
import { manualStateReadable } from '../adapters/questionInventory';
import { scopeForQuestion, type AnswerContext, type AnswerScopeKind } from '../../core/answerPolicy';
import type { Decision, Proposal, RowPlan } from '../proposal';

export type { ManualEdit };

/** Where a multi-page run stands, shown above the field list. */
export interface PageStatus {
  pageNumber: number;
  title: string;
  message: string;
  /** Show "Continue" (resume after the user fixed this page). */
  canContinue?: boolean;
  recheck?: boolean;
  /** The navigation check accepted this page for final applicant review. */
  readyToSubmit?: boolean;
  /** Advancing right now. */
  working?: boolean;
}

export interface ReviewPanelOptions {
  job: Partial<Job>;
  application?: Application;
  detection?: DetectionResult;
  atsName?: string;
  filledFields: FormField[];
  emptyFields: FormField[];
  failedFields?: FormField[];
  captcha?: CaptchaDetection;
  initialSnapshot?: Record<string, string>;
  isDuplicate?: boolean;
  onConfirmSubmitted: () => boolean | void | Promise<boolean | void>;
  /** Open the specific application in the dashboard once its submission is saved. */
  onViewApplication?: () => void | Promise<void>;
  onUndoPrefill?: () => void | Promise<void>;
  /** Fills a field from the panel (same filler as autofill); `remember` stores the answer. */
  answerContext?: AnswerContext;
  documents?: ResumeMetadata[];
  onChooseDocument?: (field: FormField, id: string | null) => Promise<Application>;
  onAcceptCurrent?: (field: FormField) => boolean;
  onFillField?: (field: FormField, value: string, remember: boolean, scope?: AnswerScopeKind) => Promise<FillOutcome>;
  /** Fields the user filled by hand since discovery (offered for saving on submit). */
  getManualEdits?: () => ManualEdit[];
  /** Answers entered on earlier steps of a step-by-step application, for the review before submitting. */
  earlierAnswers?: { label: string; value: string; decision?: 'approved' | 'edited' | 'skipped'; step: string }[];
  onSaveAnswers?: (edits: ManualEdit[]) => Promise<void>;
  /** Returns the run diagnostics as text for the "Copy diagnostics" action. */
  getDiagnostics?: () => string;
  /** Build identifier available under Review tools. */
  buildId?: string;
  /** Multi-page run status. */
  pageStatus?: PageStatus;
  /** Resume a multi-page run after the user fixed the current page. */
  onContinue?: () => void;
  /** The set of country-specific details this application is filled from. */
  profileSet?: { label: string; onChange?: () => void };
  /** The user dismissed the panel (also cancels a run in progress). */
  onClose?: () => void;
}

function escapeHtml(text: string | undefined | null): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SOURCE_TEXT: Record<string, string> = {
  profile: 'From your profile',
  answer: 'From a saved answer',
  resume: 'From your résumé',
  heuristic: 'Odos’s closest match from your information',
  ai: 'Suggested draft',
  existing: 'Already on the form',
  manual: 'Your answer'
};

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** One proposal waiting for the applicant's decision (interactive fill). */
interface WaitingCard {
  proposal: Proposal;
  number: number;
  focus: boolean;
  /** The applicant chose to answer a custom dropdown on the page; holds the value it had then. */
  picking?: string;
  rendered?: boolean;
  /** The applicant pressed Edit (true) or cancelled the edit (false). Unset: read mode when there is an answer. */
  editing?: boolean;
  /** A card about adding rows rather than about an answer: its question, already worded. */
  rows?: string;
  resolve: (decision: Decision) => void;
}

/** A question Odos needs answered before it can go on, such as which details to fill from. */
export interface PanelQuestion {
  title: string;
  message?: string;
  choices: Array<{ id: string; label: string; detail?: string; suggested?: boolean }>;
}

/** How the applicant decided a question's card, shown beside the answer in the review. */
const decisionTag = (decision?: 'approved' | 'edited' | 'skipped') =>
  decision ? ` <span class="answer-tag" data-decision="${decision}">${decision === 'approved' ? 'Approved' : decision === 'edited' ? 'Edited by you' : 'Skipped'}</span>` : '';

type CharacterState = 'idle' | 'asking' | 'done' | 'problem';

/** The header character: a small plum spark (eight rounded rays) with a face. Decoration only; CSS draws and moves it. */
const character = (state: CharacterState) => `<span class="odos-character" data-state="${state}" aria-hidden="true"><span><b></b><b></b><b></b><b></b></span><i></i></span>`;

/** What the character "says": the card's own question, never a comment on the answer. */
export function bubbleText({ fields, values, kind, title }: Proposal): string {
  if (fields.length > 1) return `${title || 'These answers'}: all correct?`;
  // Two short lines at most, and the proposed value is the part that must stay readable.
  const short = (text: string, max: number) => {
    if (text.length <= max) return text;
    const cut = text.slice(0, max - 1);
    // Cut between words where there are any.
    return (/\s/.test(text[max - 1]) || !/\s/.test(cut) ? cut : cut.replace(/\s+\S*$/, '')).trimEnd() + '…';
  };
  const label = short((fields[0].label || fields[0].name || 'This question').replace(/[\s?:*]+$/, ''), values[0] ? 44 : 70);
  const value = values[0] && short(values[0], 30);
  if (kind === 'file') return `${label}: attach ${value}?`;
  return value ? `${label}: ${value}?` : `${label}?`;
}

export class ReviewPanelController {
  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private options: ReviewPanelOptions;
  private isExpanded: boolean = true;
  private receiptVisible = false;
  private readonly fieldKeys = new WeakMap<FormField, number>();
  private nextFieldKey = 0;
  private searchQuery: string = '';
  private question: (PanelQuestion & { resolve: (id: string | null) => void }) | null = null;
  private proposals: Array<{ field: FormField; value: string; state: 'pending' | 'saved' | 'dismissed' }> = [];
  private card: WaitingCard | null = null;
  private cardNumber = 0;
  private pickTimer: ReturnType<typeof setInterval> | undefined;
  private notice = '';

  static reportFields(fields: FormField[], adapterId: string, log = false): string {
    const report = buildDiagnostics({ fields, adapterId, url: location.href, version: chrome.runtime?.getManifest?.().version });
    if (log) logDiagnostics(report);
    return diagnosticsToText(report);
  }

  /** The "which details?" question for an applicant who keeps more than one set, else null. */
  static profileSetQuestion(profile: Profile, job: Partial<Job>): PanelQuestion | null {
    const choices = profileSetChoices(profile);
    if (choices.length < 2) return null;
    const suggested = suggestedSetId(choices, job.location);
    return {
      title: 'Which profile should Odos use?',
      message: [job.title, job.location].filter(Boolean).join(' · '),
      choices: choices.map(choice => ({ ...choice, suggested: choice.id === suggested }))
    };
  }

  constructor(options: ReviewPanelOptions) {
    this.options = this.withDefaults(options);
  }

  private withDefaults(options: ReviewPanelOptions): ReviewPanelOptions {
    return {
      ...options,
      emptyFields: options.failedFields?.length
        ? [...new Set([...options.emptyFields, ...options.failedFields])].filter(field => !options.filledFields.includes(field))
        : options.emptyFields,
      detection: options.detection ?? this.options?.detection ?? detectAts(window.location.href, document)
    };
  }

  /**
   * Shows another page's review in the panel that is already open. One panel lives for the whole
   * run: a minimized panel stays minimized and nothing is torn down between steps.
   */
  update(options: ReviewPanelOptions): void {
    this.options = this.withDefaults(options);
    this.proposals = [];
    // Cards are numbered within a step; the summary of a step ends its count.
    if (!this.card) this.cardNumber = 0;
    if (!this.host) this.render();
    else this.updateUI();
  }

  /**
   * Asks the applicant to pick one of the choices and waits for the answer. Nothing is chosen
   * for them: a suggestion is only marked. Resolves null when the panel is closed instead.
   */
  ask(question: PanelQuestion): Promise<string | null> {
    this.assertNothingWaiting();
    return new Promise(resolve => {
      this.question = { ...question, resolve };
      // A question blocks the run, so it must not wait unseen behind a minimized panel.
      this.isExpanded = true;
      if (!this.host) this.render();
      else this.updateUI();
    });
  }

  /** Two things cannot wait for the applicant at once; answering one for them would be a silent decision. */
  private assertNothingWaiting(): void {
    if (this.question || this.card) throw new Error('Odos panel: another question is still waiting for the applicant');
  }

  /**
   * Interactive fill: shows what Odos is about to enter and waits for Approve, an edited value,
   * Skip, or the panel being closed (cancel). The card stays on screen, with whatever has been
   * typed into it, until it is answered: status and review updates do not replace it.
   * `focus: false` leaves focus where it is, for an applicant who is typing in the form.
   */
  propose(proposal: Proposal, opts: { focus?: boolean } = {}): Promise<Decision> {
    this.assertNothingWaiting();
    return new Promise(resolve => {
      this.card = { proposal, number: ++this.cardNumber, focus: opts.focus !== false, resolve };
      this.isExpanded = true;
      if (!this.host) this.render();
      else this.updateUI();
    });
  }

  /**
   * Interactive fill: asks before Odos presses the form's Add button. True to add, false to
   * leave the section as it is, null when the card was withdrawn or the panel closed.
   */
  proposeRows(plan: RowPlan, opts: { focus?: boolean } = {}): Promise<boolean | null> {
    this.assertNothingWaiting();
    const part = (n: number, one: string, many: string) => n > 0 ? `up to ${n} ${n === 1 ? one : many}` : '';
    const parts = [part(plan.experience, 'work experience entry', 'work experience entries'),
      part(plan.education, 'education entry', 'education entries'), part(plan.websites, 'website', 'websites')].filter(Boolean);
    const rows = `Add ${parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0]}?`;
    return new Promise(resolve => {
      this.card = {
        proposal: { fields: [], values: [], sources: [], kind: 'answer' }, rows, number: ++this.cardNumber, focus: opts.focus !== false,
        resolve: decision => resolve(decision.action === 'cancel' ? null : decision.action === 'fill')
      };
      this.isExpanded = true;
      if (!this.host) this.render();
      else this.updateUI();
    });
  }

  /** The run withdraws a waiting card: the page changed, or the applicant pressed Submit or Next. */
  cancelCard(): void {
    this.resolveCard({ action: 'cancel' });
  }

  /** Something the applicant asked for did not happen (E1), such as an answer that could not be saved. */
  notify(message: string): void {
    this.notice = message;
    const line = this.shadow?.querySelector<HTMLElement>('.card-notice');
    if (line) {
      line.textContent = message;
      line.hidden = !message;
    }
  }

  /** E3: only the applicant's own clicks and key presses decide a card. */
  private trusted(event: Event): boolean {
    return event.isTrusted;
  }

  /**
   * The editor for one question on a card, matching the kind of control the form uses: a list of
   * radio buttons or tick boxes, a dropdown, a date, a long-answer box, or a typed line.
   */
  private cardEditor(f: FormField, value: string, i: number): string {
    const options = f.options || [];
    const wanted = (f.multiple || f.type === 'checkbox_group' ? value.split(';') : [value]).map(v => v.trim()).filter(Boolean);
    const chosen = (o: string) => wanted.some(v => sameText(v, o));
    const many = f.multiple || f.type === 'checkbox_group';
    const choice = (type: 'radio' | 'checkbox', text: string, val: string, on: boolean) =>
      `<label><input type="${type}" name="card-line-${i}" value="${escapeHtml(val)}" ${on ? 'checked' : ''}> <span>${escapeHtml(text)}</span></label>`;
    const choices = (list: string[], type: 'radio' | 'checkbox') => `<div class="card-choices" data-choices role="${type === 'radio' ? 'radiogroup' : 'group'}" aria-label="Answer">
      ${list.map(o => choice(type, o, o, chosen(o))).join('')}</div>`;
    // A single tick box: ticking it is the answer, and "No" leaves it alone (an empty line is a skip).
    if (!options.length && (f.type === 'checkbox' || f.type === 'radio')) {
      return `<div class="card-choices" data-choices role="radiogroup" aria-label="Answer">${choice('radio', 'Yes', value || 'Yes', Boolean(value))}${choice('radio', 'No', '', !value)}</div>`;
    }
    if (options.length && many && f.type !== 'select') return choices(options, 'checkbox');
    if (options.length && (f.type === 'radio' || f.type === 'radio_group' || f.type === 'button_group') && options.length <= 8) return choices(options, 'radio');
    if (options.length) {
      const opts = options.map(o => `<option value="${escapeHtml(o)}" ${chosen(o) ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('');
      // A proposal that is not one of the form's choices selects nothing, and says what it was.
      const first = many || options.some(chosen) ? '' : `<option value="" selected>${value ? 'Closest choice to “' + escapeHtml(value) + '”' : 'Choose…'}</option>`;
      return `<select ${many ? 'multiple aria-label="Choose one or more answers"' : 'aria-label="Choose an answer"'}>${first}${opts}</select>`;
    }
    if (f.type === 'textarea') return `<textarea aria-label="Answer" rows="4">${escapeHtml(value)}</textarea>`;
    const format = f.dateParts ? (f.dateParts.day ? 'date' : f.dateParts.month ? 'month' : 'text') : f.element.getAttribute('type');
    const type = format === 'date' || format === 'month' ? format : f.type === 'email' || f.type === 'tel' || f.type === 'url' ? f.type : 'text';
    return `<input type="${type}" placeholder="${f.dateParts && type === 'text' ? 'Enter the year' : 'Type an answer'}" value="${escapeHtml(value)}" aria-label="Answer" />`;
  }

  /** A custom dropdown whose choices Odos cannot list is answered on the form, not in the card. */
  private static onPageOnly(f: FormField): boolean {
    return f.type === 'combobox' && !f.options?.length;
  }

  private cardLine(field: FormField, value: string | null, source: string | undefined, i: number, heading: string, editing: boolean): string {
    const label = escapeHtml(field.label || field.name || 'Application question');
    const { kind } = this.card!.proposal;
    const onPage = ReviewPanelController.onPageOnly(field);
    let control: string;
    const files = this.card!.proposal.documents || [];
    // Choosing another saved file: one radio button per file, the proposed one selected.
    if (kind === 'file' && editing) control = `<div class="card-choices" data-choices role="radiogroup" aria-label="Saved files">${files.map(doc =>
      `<label><input type="radio" name="card-line-${i}" value="${escapeHtml(doc.id)}" ${doc.current ? 'checked' : ''}> <span>${escapeHtml(doc.fileName)}</span></label>`).join('')}</div>`;
    else if (kind === 'file') control = `<p class="card-value">${escapeHtml(value || 'No file chosen')}</p>`;
    else if (editing && !onPage) control = this.cardEditor(field, value || '', i);
    else control = value ? `<p class="card-value">${escapeHtml(value)}</p>` : '<p class="card-value card-empty">No answer yet</p>';
    const from = kind === 'file' ? 'From your saved documents' :
      value ? SOURCE_TEXT[source || ''] || '' : onPage ? 'Odos has no saved answer. Choose one on the page.' : 'Odos has no saved answer for this.';
    return `<div class="card-line" data-line="${i}">
      <${heading} class="field-title"${i === 0 && heading === 'h2' ? ' id="review-heading" tabindex="-1"' : ''}>${kind === 'file' ? 'Attach: ' : ''}${label}</${heading}>
      ${control}
      ${from ? `<p class="field-meta">${escapeHtml(from)}</p>` : ''}
    </div>`;
  }

  /**
   * One card: the answer Odos would enter, then Approve, Edit or Skip. Edit swaps the answer for
   * an editor of the question's own kind. A question with no answer opens in the editor.
   */
  private showCard(): void {
    const card = this.card!;
    // Already on screen: leave it exactly as it is, including what was typed and where focus is.
    if (card.rendered && this.shadow!.querySelector('.proposal-card')) return;
    const { fields, values, sources, kind } = card.proposal;
    const step = `Question ${card.number}`;
    const custom = fields.length === 1 && ReviewPanelController.onPageOnly(fields[0]) && kind === 'answer';
    const hasValue = values.some(Boolean);
    const required = fields.some(f => f.required);
    const picking = card.picking !== undefined;
    const answer = kind === 'answer' && !card.rows;
    // A file card can swap the proposed file for another saved one of the same kind.
    const otherFiles = kind === 'file' && (card.proposal.documents?.length ?? 0) > 1;
    const editing = otherFiles ? card.editing === true : answer && !custom && !picking && (card.editing ?? !hasValue);
    const primary = card.rows ? 'Add' : kind === 'file' ? 'Attach' : custom && !hasValue ? '' : !hasValue ? 'Fill' : editing ? 'Use this answer' : 'Approve';
    const bubble = card.rows || bubbleText(card.proposal);
    this.shadow!.innerHTML = `
      <style>${PANEL_CSS}</style>
      <aside class="odos-panel" aria-label="Odos application review">
        <header class="odos-header">
          <span class="odos-wordmark">Odos</span>
          ${character('asking')}
          <span class="panel-context odos-bubble" aria-hidden="true" data-step="${escapeHtml(bubble)}" data-summary="${step}: waiting for you">${escapeHtml(bubble)}</span>
          <div class="header-actions">
            <button type="button" class="icon-btn" id="btn-toggle-expand" aria-controls="panel-content"></button>
            <button type="button" class="icon-btn" id="btn-close-panel" aria-label="Close review and stop Odos" title="Close review and stop Odos">&times;</button>
          </div>
        </header>
        <div id="panel-content">
          <div class="odos-body proposal-card" data-mode="${editing ? 'edit' : 'read'}">
            <p class="card-notice" role="status" ${this.notice ? '' : 'hidden'}>${escapeHtml(this.notice)}</p>
            <p class="question-kind ${required ? '' : 'optional-kind'}">${step}${card.rows ? '' : required ? ' · Required' : ' · Optional'}</p>
            ${card.rows ? `<h2 id="review-heading" tabindex="-1" class="field-title">${escapeHtml(card.rows)}</h2>
              <p class="field-meta">Odos presses the form’s Add button and then asks about each new line. The form decides how many appear.</p>` : ''}
            ${fields.length > 1 ? `<h2 id="review-heading" tabindex="-1" class="field-title">${escapeHtml(card.proposal.title || 'These answers')}</h2>` : ''}
            ${fields.map((f, i) => this.cardLine(f, values[i], sources[i], i, fields.length === 1 ? 'h2' : 'h3', editing)).join('')}
            ${picking ? '<p class="field-meta" role="status">Choose your answer on the page. Odos carries on once you have.</p>' : ''}
            <div class="fill-actions card-actions">
              ${primary && !picking ? `<button type="button" data-card="approve">${primary}</button>` : ''}
              ${answer && hasValue && !editing && !picking ? '<button type="button" class="secondary" data-card="edit">Edit</button>' : ''}
              ${otherFiles && !editing ? '<button type="button" class="secondary" data-card="edit">Choose another</button>' : ''}
              ${custom && !hasValue && !picking ? '<button type="button" data-card="pick">Choose on the page</button>' : ''}
              <button type="button" class="secondary" data-card="skip">${card.rows ? 'Don’t add' : 'Skip'}</button>
            </div>
            ${editing && hasValue ? `<button type="button" class="text-btn" data-card="back">${kind === 'file' ? 'Cancel' : 'Cancel edit'}</button>` : ''}
          </div>
        </div>
      </aside>`;
    card.rendered = true;
    this.bindHeader();
    const panel = this.shadow!.querySelector<HTMLElement>('.odos-panel')!;
    const lines = Array.from(panel.querySelectorAll<HTMLElement>('.card-line'));
    /** What a line's editor holds now, or null when the line is not being edited. */
    const read = (line: HTMLElement): string | null => {
      const list = line.querySelector('[data-choices]');
      if (list) return Array.from(list.querySelectorAll<HTMLInputElement>('input:checked'), box => box.value).join('; ');
      const control = line.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea');
      if (!control) return null;
      return control instanceof HTMLSelectElement && control.multiple ? Array.from(control.selectedOptions, o => o.value).join('; ') : control.value.trim();
    };
    const initial = lines.map(read);
    // An untouched editor stands for the proposal itself, so its source is kept when written.
    const valueOf = (i: number) => {
      const now = read(lines[i]);
      return now === null || now === initial[i] ? values[i] ?? '' : now;
    };
    const approve = () => {
      if (kind === 'file') {
        const chosen = card.proposal.documents?.find(doc => doc.id === read(lines[0]));
        // The file already proposed needs no change; another one is named by its id.
        return this.resolveCard(chosen && !chosen.current ? { action: 'fill', values: [chosen.fileName], documentId: chosen.id } : { action: 'fill', values: [values[0] ?? ''] });
      }
      const filled = fields.map((_, i) => valueOf(i));
      // Approving an answer with nothing in it is leaving the question alone.
      if (answer && filled.every(value => !value)) return this.resolveCard({ action: 'skip' });
      this.resolveCard({ action: 'fill', values: filled });
    };
    const redraw = (edit: boolean) => {
      card.editing = edit;
      card.rendered = false;
      // The applicant is working in the panel now, so the editor (or Approve) takes focus.
      card.focus = true;
      this.showCard();
    };
    panel.addEventListener('click', event => {
      const action = (event.target as Element).closest<HTMLElement>('[data-card]')?.dataset.card;
      if (!action || !this.trusted(event) || this.card !== card) return;
      if (action === 'approve') approve();
      else if (action === 'skip') this.resolveCard({ action: 'skip' });
      else if (action === 'back') redraw(false);
      else if (action === 'pick' || custom) this.pickOnPage(card);
      else redraw(true);
    });
    panel.addEventListener('keydown', event => {
      if (!this.trusted(event) || event.repeat || this.card !== card || event.isComposing) return;
      const target = event.target as Element;
      if (event.key === 'Escape') {
        // The key belongs to the card: the page must not also close a dialog on it.
        event.preventDefault();
        event.stopPropagation();
        // While editing an answer Odos had, Escape puts that answer back; otherwise it skips.
        if (editing && hasValue) redraw(false);
        else this.resolveCard({ action: 'skip' });
      } else if (event.key === 'Enter' && !event.shiftKey && !picking && primary && !target.closest('button, select, textarea, summary')) {
        event.preventDefault();
        event.stopPropagation();
        approve();
      }
    });
    if (fields[0]) this.revealOnPage(fields[0]);
    if (card.focus) {
      const editor = editing ? panel.querySelector<HTMLElement>('.card-line input:checked, .card-line input, .card-line select, .card-line textarea') : null;
      (editor || panel.querySelector<HTMLElement>('[data-card]'))?.focus({ preventScroll: true });
    }
  }

  /** Custom dropdowns are answered on the form itself: wait there for the applicant's pick. */
  private pickOnPage(card: WaitingCard): void {
    const field = card.proposal.fields[0];
    card.picking = readFieldValue(field);
    card.rendered = false;
    this.showCard();
    this.pickTimer = setInterval(() => {
      if (this.card !== card) return clearInterval(this.pickTimer);
      const now = field.element.isConnected ? readFieldValue(field) : null;
      // The engine re-reads the field after any decision and keeps what the applicant chose.
      if (now === null || (now && now !== card.picking)) this.resolveCard({ action: 'skip' });
    }, 250);
  }

  private resolveCard(decision: Decision): void {
    const card = this.card;
    if (!card) return;
    this.card = null;
    clearInterval(this.pickTimer);
    this.notice = '';
    // Until the run reports what it does next, the answered card must not stay clickable.
    if (decision.action !== 'cancel' && this.shadow) {
      this.showWorking({ pageNumber: this.options.pageStatus?.pageNumber ?? 1, title: this.options.pageStatus?.title ?? '', message: decision.action === 'fill' ? 'Filling…' : 'Moving on…', working: true });
    }
    card.resolve(decision);
  }

  private showQuestion(): void {
    const { title, message, choices } = this.question!;
    this.shadow!.innerHTML = `
      <style>${PANEL_CSS}</style>
      <aside class="odos-panel" aria-label="Odos application review">
        <header class="odos-header">
          <span class="odos-wordmark">Odos</span>
          ${character('asking')}
          <span class="panel-context" data-step="Before filling" data-summary="${escapeHtml(title)}">Before filling</span>
          <div class="header-actions">
            <button type="button" class="icon-btn" id="btn-toggle-expand" aria-controls="panel-content"></button>
            <button type="button" class="icon-btn" id="btn-close-panel" aria-label="Close review and stop Odos" title="Close review and stop Odos">&times;</button>
          </div>
        </header>
        <div id="panel-content">
          <div class="odos-body">
            <h2 id="review-heading" tabindex="-1">${escapeHtml(title)}</h2>
            ${message ? `<p class="review-count">${escapeHtml(message)}</p>` : ''}
            <ul class="choice-list" aria-labelledby="review-heading">${choices.map(choice => `
              <li><button type="button" class="choice-btn" data-choice="${escapeHtml(choice.id)}">
                <span class="field-title">${escapeHtml(choice.label)}${choice.suggested ? ' <span class="choice-hint">Matches this job’s location</span>' : ''}</span>
                ${choice.detail ? `<span class="verified-value">${escapeHtml(choice.detail)}</span>` : ''}
              </button></li>`).join('')}</ul>
          </div>
        </div>
      </aside>`;
    this.bindHeader();
    this.shadow!.querySelectorAll<HTMLElement>('[data-choice]').forEach(button => button.addEventListener('click', () => {
      const answer = this.question;
      this.question = null;
      // The run shows what it does next; until then the choices must not stay clickable.
      this.showWorking({ pageNumber: this.options.pageStatus?.pageNumber ?? 1, title: this.options.pageStatus?.title ?? '', message: 'Starting…', working: true });
      answer?.resolve(button.dataset.choice!);
    }));
  }

  render(): void {
    // Remove existing panel if present
    const existing = document.getElementById('odos-review-panel-host');
    if (existing) existing.remove();

    this.host = document.createElement('div');
    this.host.id = 'odos-review-panel-host';
    // Closed Shadow DOM isolation to prevent host page CSS interference
    this.shadow = this.host.attachShadow({ mode: 'closed' });

    this.updateUI();
    document.body.appendChild(this.host);
  }

  refreshReview(filled: FormField[], empty: FormField[], status: PageStatus, showIssues = false): void {
    if (showIssues) {
      this.isExpanded = true;
      this.searchQuery = '';
    }
    this.options.filledFields = filled;
    this.options.emptyFields = empty;
    this.options.pageStatus = status;
    this.updateUI();
    if (showIssues && this.shadow) {
      const body = this.shadow.querySelector('.odos-body');
      if (body) body.scrollTop = 0;
      this.shadow.getElementById('review-heading')?.focus({ preventScroll: true });
    }
  }

  private fieldKey(field: FormField): number {
    if (!this.fieldKeys.has(field)) this.fieldKeys.set(field, ++this.nextFieldKey);
    return this.fieldKeys.get(field)!;
  }

  /** Employer updates can arrive while someone types in the panel. Keep drafts,
   * disclosure state and focus associated with the same question across a repaint. */
  private rememberView(): () => void {
    const shadow = this.shadow!;
    const controls = () => Array.from(shadow.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      '.inline-answer input,.inline-answer select,.inline-answer textarea'
    ));
    const key = (el: HTMLElement) => el.id || [
      el.closest<HTMLElement>('[data-field-key]')?.dataset.fieldKey || el.closest('details')?.id, el.tagName,
      el.getAttribute('data-document'), el.getAttribute('data-action'), el.hasAttribute('data-answer-scope'), el.hasAttribute('data-accept'), el.hasAttribute('data-go')
    ].join('/');
    const drafts = new Map(controls().map(input => [key(input), {
      value: input.value,
      selected: input instanceof HTMLSelectElement && input.multiple ? Array.from(input.selectedOptions, o => o.value) : undefined,
      start: input instanceof HTMLSelectElement ? null : input.selectionStart,
      end: input instanceof HTMLSelectElement ? null : input.selectionEnd
    }]));
    const opened = new Set(Array.from(shadow.querySelectorAll('details[open]'), el => el.id));
    const active = shadow.activeElement instanceof HTMLElement ? key(shadow.activeElement) : null;
    const scroll = shadow.querySelector('.odos-body')?.scrollTop || 0;
    return () => {
      for (const id of opened) {
        const details = shadow.getElementById(id);
        if (details instanceof HTMLDetailsElement) details.open = true;
      }
      for (const input of controls()) {
        const draft = drafts.get(key(input));
        if (!draft) continue;
        if (input instanceof HTMLSelectElement && draft.selected) {
          for (const option of input.options) option.selected = draft.selected.includes(option.value);
        } else input.value = draft.value;
        if (active === key(input) && draft.start !== null && draft.end !== null && !(input instanceof HTMLSelectElement)) {
          input.setSelectionRange(draft.start, draft.end);
        }
      }
      if (active) {
        const target = Array.from(shadow.querySelectorAll<HTMLElement>('button,summary,input,select,textarea,[tabindex]')).find(el => key(el) === active);
        (target || shadow.getElementById('review-heading'))?.focus({ preventScroll: true });
      }
      const body = shadow.querySelector('.odos-body');
      if (body) body.scrollTop = scroll;
    };
  }

  private updateUI(): void {
    if (!this.shadow || this.receiptVisible) return;
    // A single-page application can replace the whole body between steps.
    if (this.host && !this.host.isConnected && document.body) document.body.appendChild(this.host);
    if (this.question) return this.showQuestion();
    if (this.card) return this.showCard();
    if (this.options.pageStatus?.working) return this.showWorking(this.options.pageStatus);
    const restore = this.rememberView();
    const { job, atsName, detection, filledFields, emptyFields, captcha, pageStatus, profileSet } = this.options;
    const verified = filledFields.filter(field => field.status !== 'unverified');
    const total = filledFields.length + emptyFields.length;
    const reviewCount = total - verified.length;
    // Interactive fill: every answer went through a card, so the summary is the review of those decisions.
    const asked = [...filledFields, ...emptyFields].some(f => f.cardDecision) || Boolean(this.options.earlierAnswers?.some(a => a.decision));
    const earlier = pageStatus?.readyToSubmit ? this.options.earlierAnswers || [] : [];
    const heading = pageStatus?.readyToSubmit ? (asked ? 'Review before you submit' : 'Ready to submit') :
      reviewCount ? `${reviewCount} ${reviewCount === 1 ? 'question needs' : 'questions need'} review` : 'Review your application';
    const verifiedOnly = verified.every(f => !f.confirmedOnForm && f.statusReason !== 'left_blank');
    const countedAs = verifiedOnly ? 'verified' : 'reviewed';
    const count = `${verified.length} of ${total} ${total === 1 ? 'answer' : 'answers'} ${countedAs}`;
    const documents = this.renderDocumentChoices();
    const recordAction = '<button type="button" id="btn-mark-submitted" class="text-btn record-btn">Already submitted? Record it</button>';
    const step = pageStatus && !pageStatus.recheck ? `Page ${pageStatus.pageNumber}${pageStatus.title ? ' · ' + pageStatus.title : ''}` : 'Application review';
    const context = [job.title, job.company, atsName || detection?.ats].filter(Boolean).map(escapeHtml).join(' · ');
    const mismatchRows = filledFields.map((f, i) => f.status === 'unverified' ? this.renderReviewRow(f, i, 'filled') : '').join('');
    const unanswered = emptyFields.map((f, i) => ({f, i})).sort((a, b) => Number(b.f.required) - Number(a.f.required));
    const verifiedRows = filledFields.map((f, i) => {
      if (f.status === 'unverified') return '';
      const label = escapeHtml(f.label || f.name || 'Application question');
      const value = f.confirmedOnForm ? 'Confirmed on the form' : f.statusReason === 'left_blank' ? 'Left blank by you' :
        (f.matchedValue || readFieldValue(f) || 'Filled');
      return `<li class="field-item verified-row" data-type="filled" data-index="${i}" data-field-key="${this.fieldKey(f)}">
        <button type="button" data-go aria-label="Go to question: ${label}"><span class="field-title">${label}${decisionTag(f.cardDecision?.action === 'skipped' ? undefined : f.cardDecision?.action)}</span>
        <span class="verified-value">${escapeHtml(value)}</span></button></li>`;
    }).join('');
    this.shadow.innerHTML = `
      <style>${PANEL_CSS}</style>
      <aside class="odos-panel" aria-label="Odos application review">
        <header class="odos-header">
          <span class="odos-wordmark">Odos</span>
          ${character(reviewCount ? 'problem' : 'done')}
          <span class="panel-context" data-step="${escapeHtml(step)}" data-summary="${escapeHtml(heading)}">${escapeHtml(step)}</span>
          <div class="header-actions">
            <button type="button" class="icon-btn" id="btn-toggle-expand" aria-controls="panel-content"></button>
            <button type="button" class="icon-btn" id="btn-close-panel" aria-label="Close review and stop Odos" title="Close review and stop Odos">&times;</button>
          </div>
        </header>
        <div id="panel-content">
          <div class="odos-body">
            <h2 id="review-heading" tabindex="-1">${heading}</h2>
            ${this.notice ? `<p class="card-notice" role="status">${escapeHtml(this.notice)}</p>` : ''}
            ${total ? `<progress value="${verified.length}" max="${total}" aria-label="${count}"></progress>
              <p class="review-count">${count}</p>` : ''}
            ${profileSet ? `<p class="review-count set-line">Profile: <strong>${escapeHtml(profileSet.label)}</strong>
              ${profileSet.onChange ? '<button type="button" id="btn-change-set" class="text-btn">Change</button>' : ''}</p>` : ''}
            ${captcha?.present ? `<p class="captcha-alert" role="status">Complete the ${escapeHtml(captcha.type || '')} CAPTCHA on the form before submitting.</p>` : ''}
            <ul class="field-list review-list">${mismatchRows}${unanswered.map(({f, i}) => this.renderReviewRow(f, i, 'empty')).join('')}</ul>
            <p id="no-search-results" hidden>No matching questions.</p>
            ${verified.length ? `<details id="verified-answers" ${asked ? 'open' : ''}><summary>${asked ? 'Your' : 'View'} ${verified.length} ${countedAs} ${verified.length === 1 ? 'answer' : 'answers'}</summary>
              <ul class="field-list">${verifiedRows}</ul></details>` : ''}
            ${earlier.length ? `<details id="earlier-answers" open><summary>${earlier.length} ${earlier.length === 1 ? 'answer' : 'answers'} from earlier steps</summary>
              <ul class="field-list">${earlier.map(a => `<li class="field-item earlier-row"><span class="field-title">${escapeHtml(a.label)}${decisionTag(a.decision)}</span>
                <span class="verified-value">${escapeHtml(a.value)}</span><span class="field-meta">${escapeHtml(a.step)}</span></li>`).join('')}</ul></details>` : ''}
            ${documents ? `<details id="application-documents"><summary>Application documents</summary>${documents}</details>` : ''}
            ${this.renderProposals()}
            <details id="review-tools"><summary>Review tools</summary>
              ${total ? `<label class="search-label">Find a question<input type="search" id="field-search-input" value="${escapeHtml(this.searchQuery)}" autocomplete="off"></label>` : ''}
              <div class="tools-actions">
                ${this.options.onUndoPrefill ? '<button type="button" id="btn-undo" class="text-btn">Undo prefill</button>' : ''}
                ${this.options.getDiagnostics ? '<button type="button" id="btn-copy-diagnostics" class="text-btn">Copy diagnostics</button>' : ''}
              </div>
              ${!pageStatus?.readyToSubmit ? recordAction : ''}
              <p class="tool-meta">${context}${this.options.buildId ? ' · build ' + escapeHtml(this.options.buildId) : ''}</p>
            </details>
          </div>
          <footer class="panel-footer">
            ${pageStatus ? `<p class="page-status-msg" role="status">${escapeHtml(pageStatus.message)}</p>` : ''}
            ${pageStatus?.canContinue && this.options.onContinue ? `<button type="button" id="btn-continue" class="primary-btn" ${pageStatus.working ? 'disabled' : ''}>${pageStatus.recheck ? 'Recheck answers' : 'Continue'}</button>` : ''}
            ${pageStatus?.readyToSubmit ? recordAction : ''}
          </footer>
        </div>
      </aside>`;

    this.bindHeader();
    this.shadow.getElementById('btn-change-set')?.addEventListener('click', () => profileSet?.onChange?.());
    restore();
    this.bindReviewActions(filledFields, emptyFields);
  }

  private bindHeader(): void {
    this.setExpanded(this.isExpanded);
    this.shadow!.getElementById('btn-toggle-expand')!.addEventListener('click', () => this.setExpanded(!this.isExpanded));
    this.shadow!.getElementById('btn-close-panel')!.addEventListener('click', () => {
      this.options.onClose?.();
      this.destroy();
    });
  }

  /** While Odos is filling or changing step there is nothing to review yet: show what it is
   * doing and keep the previous step's questions off screen. */
  private showWorking(status: PageStatus): void {
    const step = `Page ${status.pageNumber}${status.title ? ' · ' + status.title : ''}`;
    this.shadow!.innerHTML = `
      <style>${PANEL_CSS}</style>
      <aside class="odos-panel" aria-label="Odos application review" aria-busy="true">
        <header class="odos-header">
          <span class="odos-wordmark">Odos</span>
          ${character('idle')}
          <span class="panel-context" data-step="${escapeHtml(step)}" data-summary="Working…">${escapeHtml(step)}</span>
          <div class="header-actions">
            <button type="button" class="icon-btn" id="btn-toggle-expand" aria-controls="panel-content"></button>
            <button type="button" class="icon-btn" id="btn-close-panel" aria-label="Close review and stop Odos" title="Close review and stop Odos">&times;</button>
          </div>
        </header>
        <div id="panel-content">
          <div class="odos-body">
            <h2 id="review-heading" tabindex="-1">Working on this page</h2>
            <progress aria-label="Working"></progress>
            <p class="review-count" role="status">${escapeHtml(status.message)}</p>
          </div>
        </div>
      </aside>`;
    this.bindHeader();
  }

  private bindReviewActions(filledFields: FormField[], emptyFields: FormField[]): void {
    if (!this.shadow) return;
    const searchInput = this.shadow.getElementById('field-search-input') as HTMLInputElement | null;
    searchInput?.addEventListener('input', (e) => {
      this.searchQuery = (e.target as HTMLInputElement).value;
      this.filterFieldsBySearch(this.searchQuery);
    });

    // If we had a search query before re-render, apply it
    if (this.searchQuery) {
      this.filterFieldsBySearch(this.searchQuery);
    }

    const markSubmittedBtn = this.shadow.querySelector<HTMLButtonElement>('#btn-mark-submitted');
    markSubmittedBtn?.addEventListener('click', async () => {
      markSubmittedBtn.disabled = true;
      try {
        if (await this.options.onConfirmSubmitted() !== false) this.showSubmittedNotice();
      } finally {
        markSubmittedBtn.disabled = false;
      }
    });

    this.shadow.querySelectorAll<HTMLButtonElement>('button[data-learn]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const p = this.proposals[Number(btn.getAttribute('data-proposal'))];
        if (!p) return;
        if (btn.getAttribute('data-learn') === 'dismiss') {
          p.state = 'dismissed';
          this.updateUI();
          return;
        }
        btn.disabled = true;
        try {
          await this.options.onSaveAnswers?.([{ field: p.field, value: p.value }]);
          p.state = 'saved';
        } catch {
          btn.disabled = false;
        }
        this.updateUI();
      });
    });

    const continueBtn = this.shadow.getElementById('btn-continue') as HTMLButtonElement | null;
    continueBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      continueBtn.disabled = true;
      continueBtn.textContent = this.options.pageStatus?.recheck ? 'Checking…' : 'Continuing…';
      this.options.onContinue?.();
    });

    const diagBtn = this.shadow.getElementById('btn-copy-diagnostics') as HTMLButtonElement | null;
    diagBtn?.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!this.options.getDiagnostics) return;
      const text = this.options.getDiagnostics();
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          diagBtn.textContent = 'Copied';
        } else {
          throw new Error('clipboard unavailable');
        }
      } catch {
        console.log('[Odos] diagnostics\n' + text);
        diagBtn.textContent = 'Printed to console';
      }
      setTimeout(() => {
        diagBtn.textContent = 'Copy diagnostics';
      }, 2000);
    });

    const undoBtn = this.shadow.getElementById('btn-undo');
    undoBtn?.addEventListener('click', () => {
      if (this.options.onUndoPrefill) {
        this.options.onUndoPrefill();
      }
    });

    for (const button of this.shadow.querySelectorAll<HTMLButtonElement>('button[data-go]')) {
      button.addEventListener('click', () => {
        const row = button.closest<HTMLElement>('.field-item')!;
        const fields = row.dataset.type === 'filled' ? filledFields : emptyFields;
        this.goToQuestion(fields[Number(row.dataset.index)]);
      });
    }

    for (const btn of this.shadow.querySelectorAll<HTMLButtonElement>('button[data-accept]')) {
      btn.addEventListener('click', () => {
        const row = btn.closest<HTMLElement>('[data-index]')!;
        const field = (row.dataset.type === 'filled' ? filledFields : emptyFields)[Number(row.dataset.index)];
        if (this.options.onAcceptCurrent?.(field)) {
          this.applyOutcome(field, { status: 'verified', reason: 'confirmed_by_applicant', value: field.matchedValue });
          this.updateUI();
        } else {
          btn.textContent = 'Complete the answer on the form first';
        }
      });
    }

    for (const select of this.shadow.querySelectorAll<HTMLSelectElement>('[data-document]')) {
      select.addEventListener('change', async () => {
        const file = [...filledFields, ...emptyFields].filter(f => f.type === 'file')[Number(select.dataset.document)];
        const notice = select.parentElement?.querySelector('[role="status"]');
        select.disabled = true;
        try {
          this.options.application = await this.options.onChooseDocument!(file, select.value || null);
          this.applyOutcome(file, { status: file.status || 'skipped', reason: file.statusReason || '' });
          this.updateUI();
        } catch (error) {
          select.disabled = false;
          if (notice) notice.textContent = error instanceof Error ? error.message : 'Could not change the document.';
        }
      });
    }

    // Inline Fill / Fill & remember
    this.shadow.querySelectorAll<HTMLElement>('.inline-answer').forEach((box) => {
      const idx = Number(box.getAttribute('data-index'));
      const list = box.getAttribute('data-type') === 'empty' ? emptyFields : filledFields;
      const field = list[idx];
      const input = box.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, select:not([data-answer-scope]), textarea');
      const fillBtn = box.querySelector<HTMLButtonElement>('button[data-action="fill"]');
      const rememberBtn = box.querySelector<HTMLButtonElement>('button[data-action="remember"]');
      const run = async (remember: boolean) => {
        if (!field || !input || !this.options.onFillField) return;
        const value = input instanceof HTMLSelectElement && input.multiple
          ? Array.from(input.selectedOptions, o => o.value).join('; ') : input.value.trim();
        if (!value) return;
        if (fillBtn) fillBtn.disabled = true;
        if (rememberBtn) rememberBtn.disabled = true;
        try {
          const scope = box.querySelector<HTMLSelectElement>('[data-answer-scope]')?.value as AnswerScopeKind | undefined;
          const outcome = remember && scope ? await this.options.onFillField(field, value, remember, scope) :
            await this.options.onFillField(field, value, remember);
          this.applyOutcome(field, outcome);
        } finally {
          this.updateUI();
        }
      };
      fillBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        run(false);
      });
      rememberBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        run(true);
      });
      input?.addEventListener('click', (e) => e.stopPropagation());
      input?.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Enter' && !(input instanceof HTMLTextAreaElement)) {
          e.preventDefault();
          e.stopPropagation();
          run(false);
        }
      });
    });
  }

  /**
   * Learning loop: the user answered a field Odos could not fill. Offer to remember it.
   * The latest answer per field wins; dismissed proposals stay dismissed.
   */
  proposeAnswer(field: FormField, value: string): void {
    const v = value.trim();
    if (!v) return;
    const existing = this.proposals.find((p) => p.field === field);
    if (existing) {
      if (existing.state === 'dismissed' || (existing.state === 'saved' && existing.value === v)) return;
      existing.value = v;
      existing.state = 'pending';
    } else {
      this.proposals.push({ field, value: v, state: 'pending' });
    }
    if (this.shadow) this.updateUI();
  }

  getPendingProposals(): ManualEdit[] {
    return this.proposals.filter((p) => p.state === 'pending').map((p) => ({ field: p.field, value: p.value }));
  }

  /** Updates the multi-page status line in place (e.g. "moving to the next step…"). */
  setStatus(status: PageStatus): void {
    this.options.pageStatus = status;
    if (this.shadow) this.updateUI();
  }

  private setExpanded(expanded: boolean): void {
    this.isExpanded = expanded;
    if (!this.shadow) return;
    this.shadow.getElementById('panel-content')!.hidden = !expanded;
    this.shadow.querySelector('.odos-panel')!.classList.toggle('odos-panel-collapsed', !expanded);
    const button = this.shadow.getElementById('btn-toggle-expand')!;
    button.textContent = expanded ? '−' : '+';
    button.setAttribute('aria-expanded', String(expanded));
    const label = expanded ? 'Minimize review' : 'Expand review';
    button.setAttribute('aria-label', label);
    button.title = label;
    // Minimized, the header carries the outcome so a step that needs attention is still visible.
    const context = this.shadow.querySelector<HTMLElement>('.panel-context');
    if (context) context.textContent = (expanded ? context.dataset.step : context.dataset.summary) || '';
  }

  /** Brings the question a card is about into view and outlines it. Never focuses it. */
  private revealOnPage(field: FormField): void {
    const target = this.questionTarget(field);
    if (!target) return;
    target.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    this.outline(target);
  }

  private outline(target: HTMLElement): void {
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      target.animate?.([{ outline: '3px solid #653a6a' }, { outline: '3px solid transparent' }], { duration: 1400 });
    }
  }

  private questionTarget(field: FormField): HTMLElement | undefined {
    if (!field?.element.isConnected || field.missingFromStep) return;
    const visible = (el: HTMLElement | undefined | null): el is HTMLElement => {
      if (!el?.isConnected || el.closest('[hidden],[inert],:disabled,[aria-hidden="true"],input[type="hidden"]')) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const candidates = [field.element, field.trigger, ...(field.manualControls || []), ...(field.groupElements || []), ...(field.groupButtons || [])];
    if (field.element instanceof HTMLInputElement) candidates.push(...Array.from(field.element.labels || []));
    const targets = candidates.filter(visible);
    return targets.find(el => el.tabIndex >= 0) || targets[0];
  }

  private goToQuestion(field: FormField): void {
    const target = this.questionTarget(field);
    if (!target) return;
    if (window.innerWidth <= 790) this.setExpanded(false);
    if (target.tabIndex < 0 && !target.hasAttribute('tabindex')) {
      target.tabIndex = -1;
      target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true });
    }
    target.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    const fieldRect = target.getBoundingClientRect();
    const panelRect = this.host?.getBoundingClientRect();
    if (panelRect && fieldRect.left < panelRect.right && fieldRect.right > panelRect.left &&
        fieldRect.top < panelRect.bottom && fieldRect.bottom > panelRect.top) this.setExpanded(false);
    // Focusing a custom dropdown opens its menu over the form; scrolling to it is enough.
    if (field.type !== 'combobox') target.focus({ preventScroll: true });
    this.outline(target);
  }

  private renderDocumentChoices(): string {
    const { documents, onChooseDocument, application, filledFields, emptyFields } = this.options;
    if (!documents?.length || !onChooseDocument) return '';
    const files = [...filledFields, ...emptyFields].filter(f => f.type === 'file');
    return files.map((f, i) => {
      const role = roleForUpload(f);
      const matching = documents.filter(d => (d.role || 'resume') === role);
      if (!matching.length) return '';
      const chosen = documentForRole({ resumes: documents }, application?.documentSelections, role)?.id;
      return `<label class="document-choice">${escapeHtml(f.label || documentRoleLabel(role))}
        <select data-document="${i}" aria-label="Document for ${escapeHtml(f.label)}">
          <option value="">Choose a file on the form</option>
          ${matching.map(d => `<option value="${escapeHtml(d.id)}" ${d.id === chosen ? 'selected' : ''}>${escapeHtml(d.fileName)}</option>`).join('')}
        </select><span role="status"></span></label>`;
    }).join('');
  }

  private renderProposals(): string {
    const visible = this.proposals.filter((p) => p.state !== 'dismissed');
    if (visible.length === 0 || !this.options.onSaveAnswers) return '';
    return `
      <div class="learn-box">
        <div class="learn-title">Remember for next time?</div>
        ${visible
          .map((p, i) => {
            const idx = this.proposals.indexOf(p);
            return `
          <div class="learn-row" data-proposal="${idx}">
            <div class="learn-text"><div class="learn-q">${escapeHtml(p.field.label)}</div><div class="learn-a">${escapeHtml(p.value)}</div></div>
            ${
              p.state === 'saved'
                ? '<span class="learn-saved">Saved</span>'
                : `<button type="button" class="learn-btn" data-learn="save" data-proposal="${idx}" title="Save this answer">✓</button>
                   <button type="button" class="learn-btn secondary" data-learn="dismiss" data-proposal="${idx}" title="Don't save">✕</button>`
            }
          </div>`.replace(/\s+$/, '') + (i < visible.length - 1 ? '' : '');
          })
          .join('')}
      </div>`;
  }

  /**
   * The control an answer is typed or chosen in: a text box, the form's real choices, or a typed
   * input. On a card (`forCard`) a proposal that is not word for word one of the choices selects
   * nothing: the first entry says which choice Odos would look for, and leaving it means that.
   */
  private answerControl(f: FormField, preset: string): string {
    if (f.type === 'textarea') return `<textarea aria-label="Answer" rows="3">${escapeHtml(preset)}</textarea>`;
    if (f.options && f.options.length > 0) {
      const opts = f.options
        .map((o) => `<option value="${escapeHtml(o)}" ${o === preset ? 'selected' : ''}>${escapeHtml(o)}</option>`)
        .join('');
      const first = preset || f.multiple ? '' : '<option value="">Choose…</option>';
      return `<select ${f.multiple ? 'multiple aria-label="Choose one or more answers"' : 'aria-label="Choose an answer"'}>${first}${opts}</select>`;
    }
    const format = f.dateParts ? (f.dateParts.day ? 'date' : f.dateParts.month ? 'month' : 'text') : f.element.getAttribute('type');
    const type = format === 'date' || format === 'month' ? format : 'text';
    const placeholder = f.multiple ? 'Separate answers with semicolons' : f.dateParts ? 'Enter the year' : 'Type an answer';
    return `<input type="${type}" placeholder="${placeholder}" value="${escapeHtml(preset)}" aria-label="Answer" />`;
  }

  /**
   * Row for a field that needs human attention: failed/skipped (empty list) or unverified
   * (filled list). Shows the closest candidate and an inline answer control.
   */
  private renderReviewRow(f: FormField, i: number, listType: 'empty' | 'filled'): string {
    const isUnverified = f.status === 'unverified';
    const isSkipped = f.status === 'skipped';
    const suggestion = f.suggestion;
    const canFill = Boolean(this.options.onFillField) && f.type !== 'file' && f.type !== 'manual' && !f.manualOnlyReason && !f.missingFromStep;
    const opaque = f.type === 'manual' && !manualStateReadable(f);
    const canAccept = this.options.onAcceptCurrent && (f.missingFromStep || (f.statusReason !== 'document_mismatch' && (opaque || isUnverified && (hasAnswer(f) || !f.required))));
    const current = readFieldValue(f);

    let meta: string;
    if (f.missingFromStep) {
      meta = escapeHtml(this.options.atsName || 'The form') + ' removed this question before the step was saved. Check that it no longer applies.';
    } else if (f.statusReason === 'document_mismatch') {
      meta = 'The form shows ' + escapeHtml(current) + '. Choose ' + escapeHtml(f.documentFileName) + ' or change the document selection.';
    } else if (f.statusReason === 'review_draft') {
      meta = 'Draft from your saved information. Review and edit it before choosing Fill.';
    } else if (f.statusReason === 'value_not_retained') {
      meta = '';
    } else if (f.manualOnlyReason === 'ambiguous_repeat_row' || f.manualOnlyReason === 'unmatched_repeat_row') {
      meta = 'Check which record this row belongs to and answer it on the form.';
    } else if (f.type === 'manual') {
      meta = 'Answer this question directly on the form.';
    } else if (f.statusReason === 'answer_requires_review') {
      meta = 'You chose to review this saved answer before using it.';
    } else if (isUnverified) {
      meta = 'Selected, but the page did not confirm it. Check the field.';
    } else if (f.statusReason === 'applicant_skipped') {
      meta = 'You skipped this question.' + (suggestion ? ` Odos suggested: ${escapeHtml(suggestion.text)}` : '');
    } else if (isSkipped) {
      meta = f.type === 'file' ? 'Choose ' + escapeHtml(f.documentFileName || 'the file') + ' on the form.' : 'Review this question on the form.';
    } else if (f.statusReason === 'date_format_or_precision') {
      meta = 'The saved date is incomplete or has a different format. Enter the requested date.';
    } else if (suggestion) {
      meta = `Closest match: ${escapeHtml(suggestion.text)}`;
    } else {
      meta = 'Odos couldn’t find a saved answer.';
    }

    const control = canFill ? this.answerControl(f, suggestion?.text || '') : '';

    const context = this.options.answerContext;
    const defaultScope = context && (scopeForQuestion(f.label, context)?.kind || 'personal');
    const scopeSelector = context ? `<label>Remember for <select data-answer-scope aria-label="Where to reuse this answer">
      <option value="application" ${defaultScope === 'application' ? 'selected' : ''}>This application</option>
      ${context.employer && !/^unknown( company)?$/i.test(context.employer) ? `<option value="employer" ${defaultScope === 'employer' ? 'selected' : ''}>This employer</option>` : ''}
      <option value="personal" ${defaultScope === 'personal' ? 'selected' : ''}>All applications</option></select></label>` : '';
    const label = escapeHtml(f.label || f.name || 'Application question');
    const key = this.fieldKey(f);
    const changed = f.statusReason === 'value_not_retained' || f.statusReason === 'document_mismatch';
    const kind = f.missingFromStep ? 'Question removed' : changed ? 'The form changed this answer' :
      isUnverified ? 'Check this answer' : f.required ? 'Required answer' : 'Optional question';
    const expectedLabel = f.source === 'existing' ? 'Previously on the form' : f.source === 'manual' ? 'Your answer' : 'Odos entered';
    const compare = !f.missingFromStep && (isUnverified || changed) && f.matchedValue !== undefined;
    const acceptLabel = f.missingFromStep ? 'This question no longer applies' : opaque ? 'I answered this on the form' :
      hasAnswer(f) ? f.type === 'file' ? 'Use the attached file' : 'Use the current answer' : 'Leave this blank';
    return `
      <li class="field-item ${listType === 'empty' ? 'field-item-empty' : 'field-item-unverified'}" data-type="${listType}" data-index="${i}" data-field-key="${key}">
        <p class="question-kind ${kind === 'Optional question' ? 'optional-kind' : ''}">${kind}</p>
        <h3 class="field-title">${label}</h3>
        ${meta ? `<p class="field-meta">${meta}</p>` : ''}
        ${compare ? `<dl class="answer-comparison">
          <div><dt>${expectedLabel}</dt><dd>${escapeHtml(f.matchedValue || 'Blank')}</dd></div>
          <div><dt>On the form</dt><dd>${escapeHtml(current || 'Blank')}</dd></div>
        </dl>` : ''}
        <div class="question-actions">
          ${!f.missingFromStep ? `<button type="button" data-go class="text-btn go-btn" aria-label="Go to question: ${label}">Go to question <span aria-hidden="true">↗</span></button>` : ''}
          ${canAccept ? `<button type="button" class="text-btn" data-accept>${acceptLabel}</button>` : ''}
        </div>
        ${canFill ? `<details id="answer-editor-${key}" class="answer-editor"><summary>${f.statusReason === 'review_draft' ? 'Edit suggested draft' : 'Answer in Odos'}</summary>
          <div class="inline-answer" data-type="${listType}" data-index="${i}">
            ${control}
            <div class="fill-actions">
              <button type="button" data-action="fill">Fill</button>
              <button type="button" class="secondary" data-action="remember">Fill &amp; remember</button>
            </div>
            ${scopeSelector}
          </div></details>` : ''}
      </li>`;

  }

  /**
   * Moves a field between the review/filled lists after an inline fill.
   */
  private applyOutcome(field: FormField, outcome: FillOutcome): void {
    const { filledFields, emptyFields } = this.options;
    const removeFrom = (list: FormField[]) => {
      const idx = list.indexOf(field);
      if (idx >= 0) list.splice(idx, 1);
    };
    if (field.removalReviewed) {
      removeFrom(emptyFields);
      removeFrom(filledFields);
    } else if (outcome.status === 'verified' || outcome.status === 'unverified') {
      removeFrom(emptyFields);
      if (!filledFields.includes(field)) filledFields.push(field);
    } else {
      removeFrom(filledFields);
      if (!emptyFields.includes(field)) emptyFields.push(field);
    }
  }

  private filterFieldsBySearch(query: string): void {
    if (!this.shadow) return;
    const cleanQuery = query.toLowerCase().trim();
    const items = this.shadow.querySelectorAll<HTMLElement>('.field-item');
    let matched = 0;
    items.forEach(item => {
      item.hidden = !(item.textContent || '').toLowerCase().includes(cleanQuery);
      if (!item.hidden) matched++;
    });
    const verified = this.shadow.querySelector<HTMLDetailsElement>('#verified-answers');
    if (verified && cleanQuery && verified.querySelector('.field-item:not([hidden])')) verified.open = true;
    const noResults = this.shadow.getElementById('no-search-results');
    if (noResults) noResults.hidden = !cleanQuery || matched > 0;
  }

  showSubmittedNotice(): void {
    if (!this.shadow || this.receiptVisible) return;
    const body = this.shadow.querySelector('.odos-body');
    if (!body) return;
    this.receiptVisible = true;
    this.host?.setAttribute('data-odos-receipt', '');
    this.setExpanded(true);
    const footer = this.shadow.querySelector<HTMLElement>('.panel-footer');
    if (footer) footer.hidden = true;

    const handled = new Set(this.proposals.filter((p) => p.state !== 'pending').map((p) => p.field));
    const edits = (this.options.getManualEdits ? this.options.getManualEdits() : []).filter((e) => !handled.has(e.field));
    const offer =
      edits.length > 0 && this.options.onSaveAnswers
        ? `
        <div class="save-offer" id="save-offer">
          <strong>You changed or wrote ${edits.length} answer${edits.length === 1 ? '' : 's'}. Remember ${edits.length === 1 ? 'it' : 'them'} for next time?</strong>
          ${edits
            .map(
              (e, i) => `
            <label><input type="checkbox" data-edit-index="${i}" checked />
              <span><span class="offer-q">${escapeHtml(e.field.label)}</span><br/><span class="offer-a">${escapeHtml(e.value)}</span>
                ${e.was ? `<br/><span class="offer-was">Odos suggested: ${escapeHtml(e.was)}</span>` : ''}</span>
            </label>`
            )
            .join('')}
          <button type="button" id="btn-save-answers" class="primary-btn">Save selected</button>
        </div>`
        : '';

    body.innerHTML = `
      <div class="receipt">
        <span class="receipt-check" aria-hidden="true">✓</span>
        <h2 role="status">Application recorded</h2>
        <p>Your submission is saved in your dashboard.</p>
        ${offer}
        <div class="receipt-actions">
          ${this.options.onViewApplication ? '<button type="button" id="btn-view-application" class="primary-btn">View application</button>' : ''}
          <button type="button" id="btn-submitted-close" class="secondary">Close</button>
        </div>
        <p id="receipt-status" role="status"></p>
      </div>
    `;

    const saveBtn = this.shadow.getElementById('btn-save-answers') as HTMLButtonElement | null;
    saveBtn?.addEventListener('click', async () => {
      if (!this.options.onSaveAnswers || !this.shadow) return;
      const boxes = Array.from(this.shadow.querySelectorAll<HTMLInputElement>('#save-offer input[type="checkbox"]'));
      const selected = boxes.filter((b) => b.checked).map((b) => edits[Number(b.getAttribute('data-edit-index'))]).filter(Boolean);
      saveBtn.disabled = true;
      try {
        await this.options.onSaveAnswers(selected);
        saveBtn.textContent = `Saved ${selected.length}`;
      } catch {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Retry save';
      }
    });

    const viewButton = this.shadow.querySelector<HTMLButtonElement>('#btn-view-application');
    viewButton?.addEventListener('click', async () => {
      viewButton.disabled = true;
      const status = body.querySelector<HTMLElement>('#receipt-status')!;
      status.textContent = '';
      try {
        await this.options.onViewApplication?.();
      } catch {
        status.textContent = 'Couldn’t open this application. Try again.';
      } finally {
        viewButton.disabled = false;
      }
    });
    const closeBtn = this.shadow.getElementById('btn-submitted-close');
    closeBtn?.addEventListener('click', () => {
      this.options.onClose?.();
      this.destroy();
    });
  }

  destroy(): void {
    this.question?.resolve(null);
    this.question = null;
    // Closing the panel while a card waits stops the run: nothing further is written.
    this.resolveCard({ action: 'cancel' });
    if (this.host) {
      this.host.remove();
      this.host = null;
      this.shadow = null;
    }
  }
}
