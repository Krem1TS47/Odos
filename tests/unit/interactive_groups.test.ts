import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { executeAutofill } from '../../extension/src/content/autofillEngine';
import { DEFAULT_PROFILE, Profile } from '../../extension/src/core/models';
import { GenericAdapter } from '../../extension/src/content/adapters/generic';
import { fillCurrentPage } from '../../extension/src/content/run/pageFill';
import { proposalUnits } from '../../extension/src/core/proposalUnits';
import { ReviewPanelController } from '../../extension/src/content/ui/panel';
import type { FormField } from '../../extension/src/content/adapters/types';
import type { Decision, Proposal } from '../../extension/src/content/proposal';

const profile: Profile = {
  ...DEFAULT_PROFILE,
  contact: {
    ...DEFAULT_PROFILE.contact, firstName: 'Ada', lastName: 'Lovelace', fullName: 'Ada Lovelace', email: 'ada@example.com',
    address: { line1: '12 St James Square', line2: '', city: 'Toronto', state: 'Ontario', postalCode: 'M5V 2T6', country: 'Canada' }
  }
};

const ADDRESS = `
  <label for="fn">First name</label><input id="fn" name="first_name" />
  <label for="a1">Address line 1</label><input id="a1" name="address_line1" />
  <label for="ci">City</label><input id="ci" name="city" />
  <label for="co">Country</label><select id="co" name="country"><option value=""></option><option>Canada</option><option>United States</option></select>
  <span id="state-slot"><label for="st">State</label><input id="st" name="state" /></span>
  <label for="zip">Postal code</label><input id="zip" name="postal_code" />
  <label for="em">Email</label><input id="em" name="email" type="email" />`;

const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
const approve = (p: Proposal): Decision => ({ action: 'fill', values: p.values.map((v) => v ?? '') });
const discover = () => new GenericAdapter().discoverFields(document);
const line = (p: Proposal, id: string) => p.fields.findIndex((f) => f.id === id);
const field = (over: Partial<FormField>): FormField => ({ id: 'x', name: 'x', label: 'x', type: 'text', element: document.createElement('input'), ...over } as FormField);

/** Choosing a country swaps the state box for a list of that country's provinces, as real forms do. */
function countryReplacesState(options = ['Ontario', 'Quebec']) {
  document.getElementById('co')!.addEventListener('change', () => {
    document.getElementById('state-slot')!.innerHTML =
      `<label for="st">State</label><select id="st" name="state"><option value=""></option>${options.map((o) => `<option>${o}</option>`).join('')}</select>`;
  });
}

describe('Interactive fill: which questions share a card', () => {
  it('the lines of one repeat row are one unit, placed where the row starts', () => {
    const fields = [
      field({ id: 'fn' }),
      field({ id: 'school0', repeatSection: 'education', repeatRowKey: 'education:1', rowIndex: 0 }),
      field({ id: 'school1', repeatSection: 'education', repeatRowKey: 'education:2', rowIndex: 1 }),
      field({ id: 'degree0', repeatSection: 'education', repeatRowKey: 'education:1', rowIndex: 0 }),
      field({ id: 'degree1', repeatSection: 'education', repeatRowKey: 'education:2', rowIndex: 1 })
    ];
    expect(proposalUnits(fields).map((u) => [u.title, u.fields.map((f) => f.id)])).toEqual([
      [undefined, ['fn']],
      ['Education 1', ['school0', 'degree0']],
      ['Education 2', ['school1', 'degree1']]
    ]);
  });

  it('adjacent address lines are one unit; a question in between starts a new one', () => {
    const fields = [
      field({ id: 'a1', canonical: 'address_line1' }), field({ id: 'ci', canonical: 'city' }), field({ id: 'st', canonical: 'state' }),
      field({ id: 'em', canonical: 'email' }),
      field({ id: 'co', canonical: 'country' })
    ];
    expect(proposalUnits(fields).map((u) => [u.title, u.fields.map((f) => f.id)])).toEqual([
      ['Address', ['a1', 'ci', 'st']],
      [undefined, ['em']],
      [undefined, ['co']]
    ]);
  });

  it('uploads, questions Odos cannot answer and a job\'s own city never join a group', () => {
    const fields = [
      field({ id: 'ci', canonical: 'city' }),
      field({ id: 'cv', type: 'file', canonical: 'state' }),
      field({ id: 'st', canonical: 'state', manualOnlyReason: 'unsupported_control' }),
      field({ id: 'jobcity', canonical: 'city', repeatSection: 'experience' }),
      field({ id: 'row', repeatSection: 'experience', repeatRowKey: 'experience:1', rowIndex: 0, type: 'manual' })
    ];
    expect(proposalUnits(fields).every((u) => u.fields.length === 1 && u.title === undefined)).toBe(true);
  });
});

describe('Interactive fill: one card for a group', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('asks about the address once, with every line, and writes nothing until it is approved', async () => {
    document.body.innerHTML = ADDRESS;
    const asked: Proposal[] = [];
    let before = '';
    const r = await executeAutofill(discover(), {
      profile, answers: [], confirm: async (p) => {
        asked.push(p);
        if (p.fields.length > 1) before = ['a1', 'ci', 'co', 'st', 'zip'].map(value).join('');
        return approve(p);
      }
    });
    expect(asked.map((p) => p.fields.map((f) => f.id))).toEqual([['fn'], ['a1', 'ci', 'co', 'st', 'zip'], ['em']]);
    expect(asked[1].title).toBe('Address');
    expect(asked[1].values).toEqual(['12 St James Square', 'Toronto', 'Canada', 'Ontario', 'M5V 2T6']);
    expect(asked[0].title).toBeUndefined();
    expect(before).toBe('');
    expect(['a1', 'ci', 'co', 'st', 'zip'].map(value)).toEqual(['12 St James Square', 'Toronto', 'Canada', 'Ontario', 'M5V 2T6']);
    expect(r.verifiedCount).toBe(7);
  });

  it('groups the address for adapters that do not tag fields at discovery (Workday, Greenhouse, Lever, Ashby)', async () => {
    document.body.innerHTML = ADDRESS;
    const fields = discover();
    for (const f of fields) delete f.canonical;
    const asked: Proposal[] = [];
    await executeAutofill(fields, { profile, answers: [], confirm: async (p) => { asked.push(p); return approve(p); } });
    expect(asked.map((p) => p.fields.map((f) => f.id))).toEqual([['fn'], ['a1', 'ci', 'co', 'st', 'zip'], ['em']]);
    expect(fields.find((f) => f.id === 'fn')!.canonical).not.toBe('address_line1');
  });

  it('approving the group gives the same form and counts as a run with no cards', async () => {
    document.body.innerHTML = ADDRESS;
    const plain = await executeAutofill(discover(), { profile, answers: [] });
    const plainValues = ['fn', 'a1', 'ci', 'co', 'st', 'zip', 'em'].map(value);
    document.body.innerHTML = ADDRESS;
    const carded = await executeAutofill(discover(), { profile, answers: [], confirm: async (p) => approve(p) });
    expect(['fn', 'a1', 'ci', 'co', 'st', 'zip', 'em'].map(value)).toEqual(plainValues);
    expect([carded.verifiedCount, carded.unverifiedCount, carded.filledFields.length, carded.emptyFields.length])
      .toEqual([plain.verifiedCount, plain.unverifiedCount, plain.filledFields.length, plain.emptyFields.length]);
  });

  it('a line left empty is skipped, an edited line is the applicant\'s own, the rest are written', async () => {
    document.body.innerHTML = ADDRESS;
    const r = await executeAutofill(discover(), {
      profile, answers: [], confirm: async (p) => {
        if (p.fields.length === 1) return approve(p);
        const values = p.values.map((v) => v ?? '');
        values[line(p, 'ci')] = '';
        values[line(p, 'zip')] = 'K1A 0B1';
        return { action: 'fill', values };
      }
    });
    expect(['a1', 'ci', 'zip'].map(value)).toEqual(['12 St James Square', '', 'K1A 0B1']);
    const city = r.emptyFields.find((f) => f.id === 'ci')!;
    expect([city.statusReason, city.suggestion?.text]).toEqual(['applicant_skipped', 'Toronto']);
    expect(r.filledFields.find((f) => f.id === 'zip')!.source).toBe('manual');
    expect(r.filledFields.find((f) => f.id === 'a1')!.source).not.toBe('manual');
  });

  it('a line with no saved answer is on the card with an empty value', async () => {
    document.body.innerHTML = ADDRESS;
    const bare = { ...profile, contact: { ...profile.contact, address: { ...profile.contact.address, postalCode: '' } } };
    let group: Proposal | undefined;
    await executeAutofill(discover(), {
      profile: bare, answers: [], confirm: async (p) => {
        if (p.fields.length === 1) return approve(p);
        group = p;
        const values = p.values.map((v) => v ?? '');
        values[line(p, 'zip')] = 'M4B 1B3';
        return { action: 'fill', values };
      }
    });
    expect(group!.values[line(group!, 'zip')]).toBeNull();
    expect(group!.sources[line(group!, 'zip')]).toBeUndefined();
    expect(value('zip')).toBe('M4B 1B3');
  });

  it('a line that already holds an answer is left off the card and left alone', async () => {
    document.body.innerHTML = ADDRESS;
    (document.getElementById('ci') as HTMLInputElement).value = 'Ottawa';
    let group: Proposal | undefined;
    await executeAutofill(discover(), { profile, answers: [], confirm: async (p) => { if (p.fields.length > 1) group = p; return approve(p); } });
    expect(group!.fields.map((f) => f.id)).toEqual(['a1', 'co', 'st', 'zip']);
    expect(value('ci')).toBe('Ottawa');
  });

  it('a group with one unanswered line is asked as an ordinary single card', async () => {
    document.body.innerHTML = ADDRESS;
    for (const id of ['a1', 'ci', 'st', 'zip']) (document.getElementById(id) as HTMLInputElement).value = 'kept';
    const asked: Proposal[] = [];
    await executeAutofill(discover(), { profile, answers: [], confirm: async (p) => { asked.push(p); return approve(p); } });
    expect(asked.map((p) => [p.fields.map((f) => f.id), p.title])).toEqual([[['fn'], undefined], [['co'], undefined], [['em'], undefined]]);
    expect(value('co')).toBe('Canada');
  });

  it('skip leaves every line empty with its suggestion, and the run goes on', async () => {
    document.body.innerHTML = ADDRESS;
    const r = await executeAutofill(discover(), { profile, answers: [], confirm: async (p) => (p.fields.length > 1 ? { action: 'skip' } : approve(p)) });
    expect(['a1', 'ci', 'co', 'st', 'zip'].map(value)).toEqual(['', '', '', '', '']);
    expect(r.emptyFields.filter((f) => f.statusReason === 'applicant_skipped').map((f) => f.suggestion?.text))
      .toEqual(['12 St James Square', 'Toronto', 'Canada', 'Ontario', 'M5V 2T6']);
    expect(value('em')).toBe('ada@example.com');
  });

  it('cancel writes no line of the group and nothing after it', async () => {
    document.body.innerHTML = ADDRESS;
    const asked: Proposal[] = [];
    const r = await executeAutofill(discover(), {
      profile, answers: [], confirm: async (p) => { asked.push(p); return p.fields.length > 1 ? { action: 'cancel' } : approve(p); }
    });
    expect(r.cancelled).toBe(true);
    expect(asked).toHaveLength(2);
    expect(['a1', 'ci', 'co', 'st', 'zip', 'em'].map(value)).toEqual(['', '', '', '', '', '']);
    expect(r.emptyFields.filter((f) => f.statusReason === 'run_cancelled').map((f) => f.id)).toEqual(['a1', 'ci', 'co', 'st', 'zip', 'em']);
    expect(new Set(r.emptyFields).size).toBe(r.emptyFields.length);
  });

  it('writes the lines in form order', async () => {
    document.body.innerHTML = ADDRESS;
    const order: string[] = [];
    document.body.addEventListener('input', (e) => order.push((e.target as HTMLElement).id));
    document.body.addEventListener('change', (e) => { if ((e.target as HTMLElement).id === 'co') order.push('co'); });
    await executeAutofill(discover(), { profile, answers: [], confirm: async (p) => approve(p) });
    expect(order.filter((id, i) => order.indexOf(id) === i)).toEqual(['fn', 'a1', 'ci', 'co', 'st', 'zip', 'em']);
  });

  it('keeps what the applicant typed on the form into one line while the group card was open', async () => {
    document.body.innerHTML = ADDRESS;
    const r = await executeAutofill(discover(), {
      profile, answers: [], confirm: async (p) => {
        if (p.fields.length > 1) (document.getElementById('ci') as HTMLInputElement).value = 'Ottawa';
        return approve(p);
      }
    });
    expect(['a1', 'ci', 'zip'].map(value)).toEqual(['12 St James Square', 'Ottawa', 'M5V 2T6']);
    expect(r.filledFields.concat(r.emptyFields).find((f) => f.id === 'ci')!.statusReason).not.toBe('applicant_skipped');
  });

  it('a line whose control an earlier line replaced is not written into the old control; its approval is carried', async () => {
    document.body.innerHTML = ADDRESS;
    countryReplacesState();
    const old = document.getElementById('st') as HTMLInputElement;
    const fields = discover();
    fields.forEach((f, i) => { f.questionKey = 'q' + i; });
    const carried = new Map<string, string>();
    const r = await executeAutofill(fields, { profile, answers: [], carried, confirm: async (p) => approve(p) });
    expect(old.value).toBe('');
    expect(r.emptyFields.find((f) => f.id === 'st')!.statusReason).toBe('control_replaced');
    expect([...carried.values()]).toEqual(['Ontario']);
    expect(value('zip')).toBe('M5V 2T6');
  });
});

describe('Interactive fill: a group approval carries over to the next pass', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  const fill = (confirm: (p: Proposal) => Promise<Decision>) => fillCurrentPage({ adapter: new GenericAdapter(), profile, answers: [], resumeFile: null, confirm });

  it('writes the approved value into the replacement control without a second card', async () => {
    document.body.innerHTML = `<form>${ADDRESS}</form>`;
    countryReplacesState();
    const asked: Proposal[] = [];
    const page = await fill(async (p) => { asked.push(p); return approve(p); });
    expect(value('st')).toBe('Ontario');
    expect(document.getElementById('st')!.tagName).toBe('SELECT');
    expect(asked.filter((p) => p.fields.some((f) => f.id === 'st'))).toHaveLength(1);
    expect(page.fields.find((f) => f.id === 'st')!.status).toBe('verified');
  });

  it('carries the applicant\'s own edit, not the saved answer', async () => {
    document.body.innerHTML = `<form>${ADDRESS}</form>`;
    countryReplacesState();
    const asked: Proposal[] = [];
    await fill(async (p) => {
      asked.push(p);
      if (p.fields.length === 1) return approve(p);
      const values = p.values.map((v) => v ?? '');
      values[line(p, 'st')] = 'Quebec';
      return { action: 'fill', values };
    });
    expect(value('st')).toBe('Quebec');
    expect(asked.filter((p) => p.fields.some((f) => f.id === 'st'))).toHaveLength(1);
  });

  it('asks again when the replacement control does not offer the approved value', async () => {
    document.body.innerHTML = `<form>${ADDRESS}</form>`;
    countryReplacesState(['Quebec', 'Manitoba']);
    const asked: Proposal[] = [];
    await fill(async (p) => {
      asked.push(p);
      if (p.fields.length > 1) {
        const values = p.values.map((v) => v ?? '');
        values[line(p, 'st')] = 'Upper Canada';
        return { action: 'fill', values };
      }
      return p.fields[0].id === 'st' ? { action: 'fill', values: ['Manitoba'] } : approve(p);
    });
    const about = asked.filter((p) => p.fields.some((f) => f.id === 'st'));
    expect(about.map((p) => p.fields.length)).toEqual([5, 1]);
    expect(about[1].fields[0].options).toContain('Manitoba');
    expect(value('st')).toBe('Manitoba');
  });

  it('a skipped group carries nothing', async () => {
    document.body.innerHTML = `<form>${ADDRESS}</form>`;
    countryReplacesState();
    await fill(async (p) => (p.fields.length > 1 ? { action: 'skip' } : approve(p)));
    expect(value('st')).toBe('');
  });
});

describe('Review panel: group card', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.getElementById('odos-review-panel-host')?.remove();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the group title and one line per question; Edit opens every line, and Approve returns them all', async () => {
    vi.spyOn(ReviewPanelController.prototype as any, 'trusted').mockReturnValue(true);
    document.body.innerHTML = ADDRESS;
    const fields = discover().filter((f) => ['a1', 'ci', 'zip'].includes(f.id));
    const panel = new ReviewPanelController({ job: {}, filledFields: [], emptyFields: [], onConfirmSubmitted: vi.fn() });
    panel.render();
    const shadow = (panel as any).shadow as ShadowRoot;
    const answer = panel.propose({ fields, values: ['12 St James Square', 'Toronto', null], sources: ['profile', 'profile', undefined], kind: 'answer', title: 'Address <b>' });
    await Promise.resolve();
    const heading = shadow.querySelector('#review-heading')!;
    expect(heading.tagName).toBe('H2');
    expect(heading.textContent).toBe('Address <b>');
    expect(shadow.querySelectorAll('#review-heading')).toHaveLength(1);
    expect([...shadow.querySelectorAll('.card-line h3')].map((h) => h.textContent!.trim())).toEqual(['Address line 1', 'City', 'Postal code']);
    // Read first: each line shows its answer, and the one Odos has nothing for says so.
    expect([...shadow.querySelectorAll('.card-line .card-value')].map((v) => v.textContent)).toEqual(['12 St James Square', 'Toronto', 'No answer yet']);
    expect([...shadow.querySelectorAll('.card-actions [data-card]')].map((b) => b.textContent)).toEqual(['Approve', 'Edit', 'Skip']);
    shadow.querySelector<HTMLElement>('[data-card="edit"]')!.click();
    const controls = [...shadow.querySelectorAll<HTMLInputElement>('.card-line input')];
    expect(controls.map((c) => c.value)).toEqual(['12 St James Square', 'Toronto', '']);
    controls[2].value = 'M5V 2T6';
    controls[2].dispatchEvent(new Event('input', { bubbles: true }));
    shadow.querySelector<HTMLElement>('[data-card="approve"]')!.click();
    const decision = await answer;
    expect(decision.action === 'fill' && decision.values).toEqual(['12 St James Square', 'Toronto', 'M5V 2T6']);
    panel.destroy();
  });
});
