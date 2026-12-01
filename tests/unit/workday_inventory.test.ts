import { beforeEach, describe, expect, it } from 'vitest';
import { WorkdayAdapter } from '../../extension/src/content/adapters/workday';
import { manualStateReadable, readManualControl } from '../../extension/src/content/adapters/questionInventory';
import { looksLikeApplicationForm } from '../../extension/src/content/run/frameGate';
import { executeAutofill } from '../../extension/src/content/autofillEngine';
import { decideNextStep } from '../../extension/src/content/run/applicationRun';
import { fillCurrentPage } from '../../extension/src/content/run/pageFill';
import { ProfileSchema } from '../../extension/src/core/models';

const adapter = new WorkdayAdapter();

describe('Workday visible question inventory', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('keeps unknown questions actionable, counts visible groups once, and reads only actual selections', async () => {
    document.body.innerHTML = `<main data-automation-id="form-page">
      <div data-automation-id="formField-first"><label>First Name<input></label></div>
      <div data-automation-id="formField-ack"><label>I have read the terms *</label>
        <button role="checkbox" aria-checked="false" type="button">Acknowledge terms</button></div>
      <fieldset aria-required="true"><legend>Shift preference</legend><div><span role="radio" aria-checked="false">Morning</span></div>
        <div><span role="radio" aria-checked="false">Evening</span></div></fieldset>
      <div data-automation-id="formField-signature" aria-required="true"><label>Draw your signature</label>
        <canvas tabindex="0"></canvas></div>
      <button aria-required="true" role="switch" aria-checked="false" aria-label="Receive updates"></button>
      <div data-automation-id="formField-collapsed" hidden><label>Hidden exam</label><canvas></canvas></div>
      <div data-automation-id="formField-account"><label for="pass">Password</label><input id="pass" type="password"></div>
      <div data-automation-id="formField-disabled"><label>Old option</label><button disabled>Old</button></div>
      <button>Continue</button></main>`;
    const fields = adapter.discoverFields(document);
    expect(looksLikeApplicationForm(document)).toBe(true);
    expect(fields.map(f => f.label)).toEqual(['First Name', 'I have read the terms', 'Shift preference', 'Draw your signature', 'Receive updates']);
    for (const f of fields.slice(1)) {
      expect(f.required).toBe(true);
      expect(f.type).toBe('manual');
      expect(readManualControl(f)).toBe('');
    }
    const [, terms, shift, signature] = fields;
    expect(terms.element.tagName).toBe('BUTTON');
    expect(signature.element.tagName).toBe('CANVAS');
    expect(manualStateReadable(terms)).toBe(true);
    expect(manualStateReadable(signature)).toBe(false);
    const result = await executeAutofill(fields, { profile: ProfileSchema.parse({ contact: { firstName: 'Ada' } }), answers: [] });
    expect(result.emptyFields.map(f => f.label)).toContain('I have read the terms');
    terms.element.setAttribute('aria-checked', 'true');
    document.querySelectorAll('[role="radio"]')[1].setAttribute('aria-checked', 'true');
    expect(readManualControl(terms)).toBe('Yes');
    expect(readManualControl(shift)).toBe('Evening');
    expect(readManualControl(signature)).toBe('');
  });

  it('counts an unrecognized labelled widget even without a Workday wrapper and isolates repeated native question names', () => {
    document.body.innerHTML = `<main data-automation-id="form-page">
      <label for="draw">Portfolio sample *</label><canvas id="draw" tabindex="0"></canvas>
      <div data-automation-id="formField-one"><label><input type="checkbox" name="selection">Morning shifts</label></div>
      <div data-automation-id="formField-two"><label><input type="checkbox" name="selection">Evening shifts</label></div></main>`;
    const fields = adapter.discoverFields(document);
    expect(fields.map(f => [f.label, f.type])).toEqual([
      ['Portfolio sample', 'manual'], ['Morning shifts', 'checkbox'], ['Evening shifts', 'checkbox']
    ]);
    expect(fields[0].required).toBe(true);
  });

  it('accepts short applicant forms while ignoring hidden fields, unrelated signups and separate forms', () => {
    const fields = '<label>First name<input name="firstName"></label><label>Email<input type="email"></label>';
    document.body.innerHTML = '<form>' + fields + '</form>';
    expect(looksLikeApplicationForm(document)).toBe(true);
    document.body.innerHTML = '<form id="newsletter">' + fields + '</form>';
    expect(looksLikeApplicationForm(document)).toBe(false);
    document.body.innerHTML = '<form><input name="firstName"></form><form><input type="email"></form>';
    expect(looksLikeApplicationForm(document)).toBe(false);
    document.body.innerHTML = '<form hidden>' + fields + '<input type="file"></form>';
    expect(looksLikeApplicationForm(document)).toBe(false);
  });

  it('uses the upload question to distinguish document roles and keeps unknown upload roles generic', () => {
    document.body.innerHTML = `<main data-automation-id="form-page"><fieldset><legend>Cover letter</legend>
      <input type="file" data-automation-id="file-upload-input-ref"></fieldset>
      <div><input type="file" data-automation-id="file-upload-input-ref"></div></main>`;
    expect(adapter.discoverFields(document).map(f => f.label)).toEqual(['Cover letter', 'Upload document']);
  });

  it('blocks Next for a novel required control until the employer widget records the answer', async () => {
    document.body.innerHTML = `<main data-automation-id="form-page"><div data-automation-id="formField-consent">
      <label>Confirm training *</label><button type="button" role="checkbox" aria-checked="false">Acknowledge</button>
      </div></main><button type="button" data-automation-id="pageFooterNextButton">Next</button>`;
    const fill = await fillCurrentPage({ adapter, profile: ProfileSchema.parse({}), answers: [], resumeFile: null });
    const page = { title: 'Qualifications', index: 0, fill };
    const options = { autoAdvance: true, pageLimitReached: false, reviewed: new Set(fill.fields) };
    expect(fill.fields.map(f => f.label)).toEqual(['Confirm training']);
    expect(decideNextStep(adapter, page, options).reason).toBe('needs_input');
    document.querySelector('[role="checkbox"]')!.setAttribute('aria-checked', 'true');
    const decision = decideNextStep(adapter, page, options);
    expect(decision.action, decision.reason).toBe('advance');
  });
});
