import { describe, it, expect, beforeEach } from 'vitest';
import { executeAutofill } from '../../extension/src/content/autofillEngine';
import { DEFAULT_PROFILE, Profile, StoredAnswer } from '../../extension/src/core/models';
import { GenericAdapter } from '../../extension/src/content/adapters/generic';
import { fillCurrentPage } from '../../extension/src/content/run/pageFill';
import type { Decision, Proposal } from '../../extension/src/content/proposal';

const profile: Profile = {
  ...DEFAULT_PROFILE,
  contact: { ...DEFAULT_PROFILE.contact, firstName: 'Ada', lastName: 'Lovelace', fullName: 'Ada Lovelace', email: 'ada@example.com' }
};

const FORM = `
  <label for="fn">First name</label><input id="fn" name="first_name" />
  <label for="ln">Last name</label><input id="ln" name="last_name" />
  <label for="em">Email</label><input id="em" name="email" type="email" />`;

const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
const approve = (p: Proposal): Decision => ({ action: 'fill', values: p.values.map((v) => v ?? '') });

/** Strip the per-run details that differ between two discoveries of the same form. */
const shape = (r: Awaited<ReturnType<typeof executeAutofill>>) => ({
  filled: r.filledFields.map((f) => [f.id, f.status, f.statusReason, f.source]),
  empty: r.emptyFields.map((f) => [f.id, f.status, f.statusReason, f.source]),
  snapshot: r.fieldValuesSnapshot,
  verified: r.verifiedCount,
  unverified: r.unverifiedCount,
  cancelled: r.cancelled
});

describe('Interactive fill: the engine asks before it writes', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('approving every card gives the same result as a run with no cards', async () => {
    document.body.innerHTML = FORM;
    const plain = shape(await executeAutofill(new GenericAdapter().discoverFields(document), { profile, answers: [] }));
    const plainValues = ['fn', 'ln', 'em'].map(value);

    document.body.innerHTML = FORM;
    const asked: Proposal[] = [];
    const withCards = shape(await executeAutofill(new GenericAdapter().discoverFields(document), {
      profile, answers: [], confirm: async (p) => { asked.push(p); return approve(p); }
    }));

    expect(withCards).toEqual(plain);
    expect(['fn', 'ln', 'em'].map(value)).toEqual(plainValues);
    expect(asked.map((p) => p.values[0])).toEqual(['Ada', 'Lovelace', 'ada@example.com']);
    expect(asked.every((p) => p.fields.length === 1 && p.kind === 'answer' && p.sources[0] !== undefined)).toBe(true);
  });

  it('nothing is written until the card is answered', async () => {
    document.body.innerHTML = FORM;
    let seen = '';
    await executeAutofill(new GenericAdapter().discoverFields(document), {
      profile, answers: [], confirm: async (p) => { if (p.fields[0].id === 'fn') seen = value('fn'); return approve(p); }
    });
    expect(seen).toBe('');
    expect(value('fn')).toBe('Ada');
  });

  it('an edited value is written as the applicant\'s own answer', async () => {
    document.body.innerHTML = FORM;
    const r = await executeAutofill(new GenericAdapter().discoverFields(document), {
      profile, answers: [], confirm: async (p) => (p.fields[0].id === 'fn' ? { action: 'fill', values: ['Augusta'] } : approve(p))
    });
    expect(value('fn')).toBe('Augusta');
    const fn = r.filledFields.find((f) => f.id === 'fn')!;
    expect(fn.status).toBe('verified');
    expect(fn.source).toBe('manual');
    expect(r.filledFields.find((f) => f.id === 'ln')!.source).not.toBe('manual');
    expect(r.verifiedCount).toBe(3);
  });

  it('skip writes nothing, keeps the proposal as a suggestion and moves on', async () => {
    document.body.innerHTML = FORM;
    const r = await executeAutofill(new GenericAdapter().discoverFields(document), {
      profile, answers: [], confirm: async (p) => (p.fields[0].id === 'fn' ? { action: 'skip' } : approve(p))
    });
    expect(value('fn')).toBe('');
    const fn = r.emptyFields.find((f) => f.id === 'fn')!;
    expect([fn.status, fn.statusReason, fn.suggestion?.text]).toEqual(['skipped', 'applicant_skipped', 'Ada']);
    expect(value('ln')).toBe('Lovelace');
    expect(r.cancelled).toBeUndefined();
  });

  it('cancel writes nothing for that field or any later one and asks no more', async () => {
    document.body.innerHTML = FORM;
    let asked = 0;
    const r = await executeAutofill(new GenericAdapter().discoverFields(document), {
      profile, answers: [], confirm: async (p) => { asked++; return p.fields[0].id === 'ln' ? { action: 'cancel' } : approve(p); }
    });
    expect([value('fn'), value('ln'), value('em')]).toEqual(['Ada', '', '']);
    expect(asked).toBe(2);
    expect(r.cancelled).toBe(true);
    expect(r.emptyFields.map((f) => [f.id, f.statusReason])).toEqual([['ln', 'run_cancelled'], ['em', 'run_cancelled']]);
  });

  it('keeps what the applicant typed on the form while the card was open', async () => {
    document.body.innerHTML = FORM;
    const r = await executeAutofill(new GenericAdapter().discoverFields(document), {
      profile, answers: [], confirm: async (p) => {
        if (p.fields[0].id === 'fn') (document.getElementById('fn') as HTMLInputElement).value = 'Typed';
        return approve(p);
      }
    });
    expect(value('fn')).toBe('Typed');
    const fn = [...r.filledFields, ...r.emptyFields].find((f) => f.id === 'fn')!;
    expect(fn.statusReason).toBe('existing_answer');
    expect(fn.source).not.toBe('profile');
  });

  it('a control that is replaced while the card is open is not written', async () => {
    document.body.innerHTML = FORM;
    const r = await executeAutofill(new GenericAdapter().discoverFields(document), {
      profile, answers: [], confirm: async (p) => {
        if (p.fields[0].id === 'fn') document.getElementById('fn')!.replaceWith(Object.assign(document.createElement('input'), { id: 'fn' }));
        return approve(p);
      }
    });
    expect(value('fn')).toBe('');
    const fn = r.emptyFields.find((f) => f.id === 'fn')!;
    expect([fn.status, fn.statusReason]).toEqual(['skipped', 'control_replaced']);
    expect(value('ln')).toBe('Lovelace');
  });

  it('a question with no saved answer is asked with an empty card; a typed answer is written', async () => {
    document.body.innerHTML = `
      <label for="q1">What is your favourite compiler?</label><input id="q1" name="q1" />
      <label for="q2">What is your favourite linker?</label><input id="q2" name="q2" />`;
    const asked: (string | null)[] = [];
    const r = await executeAutofill(new GenericAdapter().discoverFields(document), {
      profile, answers: [], confirm: async (p) => {
        asked.push(p.values[0]);
        return { action: 'fill', values: [p.fields[0].id === 'q1' ? 'rustc' : ''] };
      }
    });
    expect(asked).toEqual([null, null]);
    expect(value('q1')).toBe('rustc');
    expect(r.filledFields.map((f) => [f.id, f.source])).toEqual([['q1', 'manual']]);
    // Approving an empty card is the same as skipping it.
    expect(r.emptyFields.map((f) => [f.id, f.statusReason])).toEqual([['q2', 'applicant_skipped']]);
  });

  it('a review-only answer is proposed, and written only once approved', async () => {
    document.body.innerHTML = `<label for="q">Why do you want to work here?</label><textarea id="q" name="q"></textarea>`;
    const answers: StoredAnswer[] = [{ id: 'w', questionPatterns: ['Why do you want to work here?'], category: 'motivation', answer: 'Because of the engines.', autoFill: false }];
    const asked: Proposal[] = [];
    const r = await executeAutofill(new GenericAdapter().discoverFields(document), {
      profile, answers, confirm: async (p) => { asked.push(p); return approve(p); }
    });
    expect(asked).toHaveLength(1);
    expect(asked[0].values[0]).toBe('Because of the engines.');
    expect((document.getElementById('q') as HTMLTextAreaElement).value).toBe('Because of the engines.');
    expect(r.filledFields).toHaveLength(1);
  });

  it('asks before attaching a file and leaves the upload empty on skip', async () => {
    const resumeFile = { fileName: 'r.pdf', fileType: 'application/pdf', data: new TextEncoder().encode('%PDF-1.4').buffer };
    document.body.innerHTML = `<label for="r">Resume</label><input id="r" name="resume" type="file" />`;
    const asked: Proposal[] = [];
    let r = await executeAutofill(new GenericAdapter().discoverFields(document), {
      profile, answers: [], adapterId: 'generic', resumeFile, confirm: async (p) => { asked.push(p); return { action: 'skip' }; }
    });
    expect(asked.map((p) => [p.kind, p.values[0]])).toEqual([['file', 'r.pdf']]);
    expect((document.getElementById('r') as HTMLInputElement).files?.length ?? 0).toBe(0);
    expect(r.emptyFields[0].statusReason).toBe('applicant_skipped');

    document.body.innerHTML = `<label for="r">Resume</label><input id="r" name="resume" type="file" />`;
    r = await executeAutofill(new GenericAdapter().discoverFields(document), { profile, answers: [], adapterId: 'generic', resumeFile, confirm: async (p) => approve(p) });
    expect((document.getElementById('r') as HTMLInputElement).files?.length).toBe(1);
    expect(r.filledFields).toHaveLength(1);
  });

  it('a cancelled page fill stops making passes and reports it', async () => {
    document.body.innerHTML = FORM;
    let asked = 0;
    const page = await fillCurrentPage({
      adapter: new GenericAdapter(), profile, answers: [], resumeFile: null,
      confirm: async () => { asked++; return { action: 'cancel' }; }
    });
    expect(asked).toBe(1);
    expect(page.cancelled).toBe(true);
    expect([value('fn'), value('ln'), value('em')]).toEqual(['', '', '']);
  });
});
