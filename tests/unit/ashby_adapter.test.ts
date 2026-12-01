import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { AshbyAdapter } from '../../extension/src/content/adapters/ashby';
import { executeAutofill, fillFieldWithValue } from '../../extension/src/content/autofillEngine';
import { Profile, DEFAULT_PROFILE } from '../../extension/src/core/models';

describe('Ashby Adapter & Autofill (Step 7)', () => {
  let adapter: AshbyAdapter;
  let fixtureHtml: string;

  beforeEach(() => {
    adapter = new AshbyAdapter();
    const fixturePath = path.resolve(__dirname, '../fixtures/ashby/ashby_application.html');
    fixtureHtml = fs.readFileSync(fixturePath, 'utf-8');
    document.documentElement.innerHTML = fixtureHtml;
  });

  it('matches Ashby hosted URL and vanity domains with Ashby markers', () => {
    const hostedUrl = new URL('https://jobs.ashbyhq.com/openai/94313f87-1234/application');
    expect(adapter.matches(hostedUrl, document)).toBe(true);

    const vanityUrl = new URL('https://careers.example.com/apply?ashby_jid=123');
    expect(adapter.matches(vanityUrl, document)).toBe(true);
    document.body.innerHTML = '<div class="ashby-application-form-container"><div data-field-path="custom" data-field-entry-id="job_custom"></div></div>';
    expect(adapter.matches(new URL('https://careers.example.org/roles/123'), document)).toBe(true);
    document.body.replaceChildren();
    expect(adapter.matches(new URL('https://jobs.ashbyhq.com.example.org/roles/123'), document)).toBe(false);
  });

  it('extracts job details accurately from Ashby fixture', () => {
    const url = new URL('https://jobs.ashbyhq.com/openai/94313f87-1234/application');
    const job = adapter.extractJob(document, url);

    expect(job.company).toBeTruthy();
    expect(job.title).toBeTruthy();
    expect(job.url).toBe(url.href);
  });

  it('discovers system fields and custom UUID questions without selecting by CSS module class names', () => {
    const fields = adapter.discoverFields(document);
    expect(fields.length).toBeGreaterThanOrEqual(5);

    const idsAndNames = fields.map(f => f.id || f.name);

    // System fields
    expect(idsAndNames).toContain('_systemfield_name');
    expect(idsAndNames).toContain('_systemfield_email');
    expect(idsAndNames).toContain('_systemfield_resume');

    // Custom UUID questions
    const customQuestions = fields.filter(f => f.isCustomQuestion);
    expect(customQuestions.length).toBeGreaterThanOrEqual(1);

    // Invariant 1: No submit controls returned
    // Yes/No toggle buttons (button_group) are answer controls, not submit controls.
    const submitControls = fields.filter(f => f.type !== 'button_group' && (f.type as any === 'submit' || f.element.tagName === 'BUTTON'));
    expect(submitControls.length).toBe(0);
  });

  it('inventories exactly the 16 saved Ashby question wrappers in both application sections', () => {
    const fields = adapter.discoverFields(document);
    const questions = [...document.querySelectorAll<HTMLElement>('[data-field-path]')];
    expect(questions).toHaveLength(16);
    expect(fields.map(f => f.id)).toEqual(questions.map(q => q.dataset.fieldPath));
    for (const [i, question] of questions.entries()) {
      const title = question.querySelector('.ashby-application-form-question-title')!;
      expect(fields[i].label).toBe(title.textContent!.replace(/\s+/g, ' ').trim());
      expect(fields[i].required).toBe([...title.classList].some(token => token.startsWith('_required_')));
    }
    const location = fields.find(f => f.id === '_systemfield_location')!;
    expect(location).toMatchObject({ required: true, type: 'combobox', isCustomQuestion: false });
    expect(fields.filter(f => f.type === 'button_group').map(f => f.options)).toEqual([['Yes', 'No'], ['Yes', 'No']]);
    expect(fields.filter(f => f.type === 'checkbox_group').map(f => f.options?.length)).toEqual([8, 7]);
    expect(fields.some(f => f.element.closest('.ashby-application-form-autofill-uploader'))).toBe(false);
  });

  it('targets the active application, keeps foreign menus out and surfaces unsupported required controls', () => {
    document.body.innerHTML = `<form aria-label="Newsletter"><input type="email" name="newsletter"></form>
      <div hidden role="tabpanel" id="form"><input id="ghost"></div>
      <div role="tabpanel" aria-labelledby="job-application-form">
        <button aria-haspopup="menu" type="button">More job details</button>
        <div class="ashby-application-form-container">
          <nav><button aria-haspopup="menu" type="button">Settings</button></nav>
          <div data-field-path="consent"><label class="ashby-application-form-question-title _required_abc" id="ct">Confirm training</label>
            <button type="button" aria-labelledby="ct" role="checkbox" aria-checked="false">Confirm</button></div>
          <div data-field-path="rating"><label for="risk">Risk score</label><input type="range" id="risk"></div>
          <div data-field-path="note"><label for="note">Additional comments</label><textarea id="note"></textarea></div>
        </div></div>`;
    expect(adapter.applicationRoot(document)?.getAttribute('aria-labelledby')).toBe('job-application-form');
    const found = adapter.discoverFields(document);
    expect(found.map(f => f.label).sort()).toEqual(['Additional comments', 'Confirm training', 'Risk score']);
    expect(found.find(f => f.label === 'Confirm training')).toMatchObject({ required: true, type: 'manual', manualOnlyReason: 'unsupported_control' });
    expect(found.find(f => f.label === 'Risk score')?.type).toBe('manual');
    document.body.innerHTML = '<main><h1>Find jobs</h1><form aria-label="Newsletter"><label>Email<input type="email"></label></form></main>';
    expect(adapter.applicationRoot(document)).toBeNull();
    expect(adapter.discoverFields(document)).toEqual([]);
  });

  it('fills a UUID question’s menu without clicking a neighboring navigation menu', async () => {
    document.body.innerHTML = `<form id="application">
      <button type="button" aria-haspopup="menu" id="help">Help</button>
      <div data-field-path="shift">
        <label class="ashby-application-form-question-title" id="shift-label">Preferred shift</label>
        <button type="button" aria-haspopup="menu" id="explain">Help with shifts</button>
        <button type="button" id="choose" aria-labelledby="shift-label" aria-haspopup="listbox" aria-controls="shift-options" aria-expanded="false">Select an option</button>
      </div>
      <div role="listbox" id="shift-options" hidden><div role="option">Day</div><div role="option">Night</div></div>
    </form>`;
    const trigger = document.querySelector('#choose')!, popup = document.querySelector<HTMLElement>('#shift-options')!;
    let helpClicks = 0;
    document.querySelector('#help')!.addEventListener('click', () => helpClicks++);
    trigger.addEventListener('click', () => { popup.hidden = false; trigger.setAttribute('aria-expanded', 'true'); });
    popup.addEventListener('click', e => {
      trigger.textContent = (e.target as HTMLElement).textContent;
      trigger.setAttribute('aria-expanded', 'false');
      popup.hidden = true;
    });
    const fields = adapter.discoverFields(document);
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({ type: 'combobox', label: 'Preferred shift' });
    expect((await fillFieldWithValue(fields[0], 'Night')).status).toBe('verified');
    expect(trigger.textContent).toBe('Night');
    expect(helpClicks).toBe(0);
  });

  it('executes autofill on Ashby system fields using profile and resume', async () => {
    const fields = adapter.discoverFields(document);

    const profile: Profile = {
      ...DEFAULT_PROFILE,
      contact: {
        ...DEFAULT_PROFILE.contact,
        firstName: 'Grace',
        lastName: 'Hopper',
        fullName: 'Grace Hopper',
        email: 'grace.hopper@navy.mil',
        phone: '2025550100',
        location: 'Arlington, VA'
      }
    };

    const resumeBuffer = new TextEncoder().encode('%PDF-1.4 dummy resume content').buffer;
    const result = await executeAutofill(fields, {
      profile,
      answers: [],
      resumeFile: {
        fileName: 'Grace_Hopper_Resume.pdf',
        fileType: 'application/pdf',
        data: resumeBuffer
      }
    });

    expect(result.filledFields.length).toBeGreaterThanOrEqual(3);

    const nameInput = document.getElementById('_systemfield_name') as HTMLInputElement;
    const emailInput = document.getElementById('_systemfield_email') as HTMLInputElement;
    const resumeInput = document.getElementById('_systemfield_resume') as HTMLInputElement;

    expect(nameInput.value).toBe('Grace Hopper');
    expect(emailInput.value).toBe('grace.hopper@navy.mil');
    expect(resumeInput.files?.length).toBe(1);

    // Open-ended / UUID questions with low confidence remain empty
    expect(result.emptyFields.length).toBeGreaterThanOrEqual(1);
  });

  it('detects confirmation in URL or DOM', () => {
    const activeUrl = new URL('https://jobs.ashbyhq.com/openai/123/application');
    expect(adapter.confirmationDetected(activeUrl, document)).toBe(false);

    const confUrl = new URL('https://jobs.ashbyhq.com/openai/123/application/confirmation');
    expect(adapter.confirmationDetected(confUrl, document)).toBe(true);
  });
});
