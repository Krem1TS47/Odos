import type { FillSource, FormField } from './adapters/types';

/**
 * Interactive fill (docs/design/interactive-fill-plan.md): what the engine is about to enter,
 * shown to the applicant before anything is written.
 */
export interface Proposal {
  /** One field today; the lines of one group once grouping lands. */
  fields: FormField[];
  /** The value for each field, or null when Odos has no answer and the applicant is asked. */
  values: (string | null)[];
  /** Where each value came from; undefined when there is no value. */
  sources: (FillSource | undefined)[];
  kind: 'answer' | 'file';
  /** Heading of a group card ("Work experience 2", "Address"). */
  title?: string;
  /** A file card: every saved file of this kind, so the applicant can attach a different one. */
  documents?: { id: string; fileName: string; current: boolean }[];
}

export type Decision =
  /** Enter these values. A value that differs from the proposal is the applicant's own. */
  | { action: 'fill'; values: string[]; /** A file card: the saved file chosen instead of the proposed one. */ documentId?: string }
  /** Leave the field alone and move on. */
  | { action: 'skip' }
  /** The panel was closed or the page changed: write nothing more in this run. */
  | { action: 'cancel' };

export type ConfirmFn = (proposal: Proposal) => Promise<Decision>;

/** How many rows Odos would add to each repeatable section, at most: the form decides how many appear. */
export interface RowPlan { education: number; experience: number; websites: number }

/** Asked before Odos presses a form's Add button. False: no rows are added. */
export type ConfirmRowsFn = (plan: RowPlan) => Promise<boolean>;
