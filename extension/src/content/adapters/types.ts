import { Application, DocumentRole, Job, Profile, StoredAnswer } from '../../core/models';
import { CanonicalField } from '../../core/fieldSchema';
import { CaptchaDetection } from '../captcha';
import { PageNavigator } from '../../core/navigation';

export type FormFieldType =
  | 'text'
  | 'email'
  | 'tel'
  | 'url'
  | 'select'
  | 'combobox'
  | 'textarea'
  | 'file'
  | 'radio'
  | 'checkbox'
  | 'radio_group'
  | 'checkbox_group'
  | 'manual'
  | 'button_group';

/** How a dropdown is driven (eng review R2). */
export type DropdownVariant = 'native' | 'searchable' | 'listbox-button' | 'datalist';

/** Outcome of a fill attempt (eng review R1). */
export type FillStatus = 'verified' | 'unverified' | 'failed' | 'skipped';

export type FillSource = 'profile' | 'answer' | 'heuristic' | 'ai' | 'resume' | 'manual' | 'existing';

export interface FillSuggestion {
  text: string;
  score: number;
  source: 'option' | 'answer';
}

export type ConfidenceLevel = 'high' | 'medium' | 'low' | 'unmatched';

export interface FormField {
  /** A provider widget whose submission value differs from the visible input. */
  committedControl?: { read(): string; write(value: string): Promise<import('../../core/filler').FillOutcome> };
  /** Identifies the logical question within a step, including its repeated record. */
  questionKey?: string;
  /** The applicant explicitly confirmed an opaque control on this rendering. */
  confirmedOnForm?: boolean;
  missingFromStep?: boolean;
  removalReviewed?: boolean;
  id: string;
  name: string;
  label: string;
  type: FormFieldType;
  element: HTMLElement;
  required: boolean;
  /** Workday renders a single date as separate numeric inputs. */
  dateParts?: Partial<Record<'year' | 'month' | 'day', HTMLInputElement>>;
  multiple?: boolean;
  /** Visible option texts for select/combobox/radio_group/checkbox_group. */
  options?: string[];
  /** Option values aligned with `options` (radio/checkbox groups, native selects). */
  optionValues?: string[];
  /** Dropdown driving strategy. */
  dropdownVariant?: DropdownVariant;
  /** Wrapper/trigger element that opens the popup (may equal `element`). */
  trigger?: HTMLElement;
  /** Listbox/menu node the control owns, when resolvable at discovery time. */
  optionSource?: Element | null;
  /** All inputs in a radio/checkbox group. */
  groupElements?: HTMLInputElement[];
  /** Toggle buttons of a Yes/No style button group (Ashby). */
  groupButtons?: HTMLElement[];
  /** Index of the repeatable row (education/experience) this field belongs to. */
  rowIndex?: number;
  /** Which repeatable section the field sits in, when detected. */
  repeatSection?: 'education' | 'experience' | 'website';
  /** Profile record matched to this row independently of the DOM ordering. */
  profileRowIndex?: number;
  repeatRowElement?: Element;
  repeatRowKey?: string;
  manualOnlyReason?: 'unsupported_control' | 'ambiguous_repeat_row' | 'unmatched_repeat_row';
  /** Elements that expose the answer to an otherwise unsupported question. */
  manualControls?: HTMLElement[];
  documentRole?: DocumentRole;
  documentFileName?: string;
  /** Workday can retain uploaded files in the widget after clearing its picker. */
  workdayUpload?: Element;
  matchedValue?: string;
  /** Metadata of every file retained by the native input at verification. */
  fileSignature?: string;
  /** Canonical option labels selected by a multi-choice writer, including punctuation. */
  matchedChoices?: string[];
  confidence?: ConfidenceLevel | number;
  matchedReason?: string;
  canonical?: CanonicalField;
  isCustomQuestion?: boolean;
  /** Fill outcome. */
  status?: FillStatus;
  statusReason?: string;
  source?: FillSource;
  /** Closest candidate when nothing was auto-selected. */
  suggestion?: FillSuggestion;
  /**
   * Interactive fill: what the applicant decided on this question's card. For an edit, `was` is
   * what Odos proposed ('' when it had nothing) and `value` is what the applicant entered.
   */
  cardDecision?: { action: 'approved' | 'skipped' } | { action: 'edited'; was: string; value: string };
  /** Stored answer that supplied the value, when any (used by Fill & remember). */
  answerId?: string;
}

export interface AutofillPayload {
  profile: Profile;
  answers: StoredAnswer[];
  /** Adapter that discovered the fields (e.g. 'workday'); drives ATS-specific invariants. */
  adapterId?: string;
  resumeFile?: DocumentBinary | null;
  documents?: Partial<Record<DocumentRole, DocumentBinary>>;
  documentSelections?: Application['documentSelections'];
}

export interface DocumentBinary {
  id?: string;
  fileName: string;
  fileType: string;
  data: ArrayBuffer | Blob;
}

export interface FillReportItem {
  field: FormField;
  status: 'filled' | 'needs_review' | 'skipped' | 'failed';
  value?: string;
  confidence: number;
  reason: string;
}

export interface FillReport {
  adapterId: string;
  items: FillReportItem[];
  filledCount: number;
  needsReviewCount: number;
  failedCount: number;
  captchaDetected?: CaptchaDetection;
  snapshot: Record<string, string>;
}

export interface AtsAdapter {
  id: string;
  name: string;
  matches(url: URL, doc: Document): boolean;
  extractJob(doc: Document, url: URL): Partial<Job>;
  /** The visible application surface, excluding unrelated forms or the listing. */
  applicationRoot?(doc: Document): Element | null;
  discoverFields(doc: Document): FormField[];
  confirmationDetected(url: URL, doc: Document): boolean;
  detectCaptcha?(doc: Document): CaptchaDetection;
  /** How this ATS moves between application steps. */
  readonly navigation: PageNavigator;
}
