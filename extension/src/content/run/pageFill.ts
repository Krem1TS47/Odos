import { AtsAdapter, FormField } from '../adapters/types';
import { executeAutofill, FillResult } from '../autofillEngine';
import { captureFieldSnapshot, FieldSnapshot } from '../../core/filler';
import { processDynamicAdditions } from '../../core/repeatableManager';
import { waitForSettle } from '../../core/dom';
import { Profile, StoredAnswer } from '../../core/models';
import { SemanticMatchFn } from '../../core/semantic/types';
import { ResumeFile } from './messaging';

export interface PageFillInput {
  adapter: AtsAdapter;
  profile: Profile;
  answers: StoredAnswer[];
  resumeFile: ResumeFile | null;
  semanticMatch?: SemanticMatchFn;
  doc?: Document;
}

export interface PageFillResult extends FillResult {
  fields: FormField[];
  snapshots: Map<FormField, FieldSnapshot>;
}

function emptyPage(): PageFillResult {
  return { fields: [], snapshots: new Map(), filledFields: [], emptyFields: [], verifiedCount: 0, unverifiedCount: 0, fieldValuesSnapshot: {} };
}

/** Rescan after a fill or a manual edit. Keep existing controls and their original Undo state. */
export async function refreshCurrentPage(page: PageFillResult, input: PageFillInput): Promise<void> {
  const doc = input.doc ?? document;
  for (let pass = 0; pass < 5; pass++) {
    await waitForSettle(doc.body, 400, 3000);
    const known = new Map(page.fields.map(f => [f.element, f]));
    const added: FormField[] = [];
    page.fields = input.adapter.discoverFields(doc).map(f => {
      const existing = known.get(f.element);
      if (existing && existing.label === f.label && existing.type === f.type) {
        Object.assign(existing, f);
        return existing;
      }
      page.snapshots.set(f, captureFieldSnapshot(f));
      added.push(f);
      return f;
    });
    if (!added.length) break;
    const result = await executeAutofill(added, { ...input, adapterId: input.adapter.id });
    Object.assign(page.fieldValuesSnapshot, result.fieldValuesSnapshot);
  }
  page.filledFields = page.fields.filter(f => f.status === 'verified' || f.status === 'unverified');
  page.emptyFields = page.fields.filter(f => f.status !== 'verified' && f.status !== 'unverified');
  page.unverifiedCount = page.filledFields.filter(f => f.status === 'unverified').length;
  page.verifiedCount = page.filledFields.length - page.unverifiedCount;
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
