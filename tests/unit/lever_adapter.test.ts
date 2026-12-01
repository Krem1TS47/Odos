import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { LeverAdapter } from '../../extension/src/content/adapters/lever';
import { acceptCurrentAnswer, hasAnswer, verifyFieldCommit } from '../../extension/src/content/run/fieldValues';
import { executeAutofill, fillFieldWithValue } from '../../extension/src/content/autofillEngine';
import { Profile, DEFAULT_PROFILE } from '../../extension/src/core/models';

describe('Lever Adapter & Autofill (Step 6)', () => {
  let adapter: LeverAdapter;
  let fixtureHtml: string;

  beforeEach(() => {
    adapter = new LeverAdapter();
    const fixturePath = path.resolve(__dirname, '../fixtures/lever/lever_application.html');
    fixtureHtml = fs.readFileSync(fixturePath, 'utf-8');
    document.documentElement.innerHTML = fixtureHtml;
  });

  it('matches Lever URL and vanity domains with Lever form markers', () => {
    const hostedUrl = new URL('https://jobs.lever.co/palantir/ac978161-6f46-4f6b-ad9e-a258e642751c/apply');
    expect(adapter.matches(hostedUrl, document)).toBe(true);

    const vanityUrl = new URL('https://careers.palantir.com/apply/ac978161');
    expect(adapter.matches(vanityUrl, document)).toBe(true);
  });

  it('extracts job details accurately from Lever fixture', () => {
    const url = new URL('https://jobs.lever.co/palantir/ac978161-6f46-4f6b-ad9e-a258e642751c/apply');
    const job = adapter.extractJob(document, url);

    expect(job.company).toContain('Palantir');
    expect(job.title).toContain('Administrative Business Partner');
    expect(job.location).toContain('London');
  });

  it('discovers standard fields, social URLs, and custom card questions', () => {
    const fields = adapter.discoverFields(document);
    expect(fields.length).toBeGreaterThanOrEqual(8);

    const names = fields.map(f => f.name);
    expect(names).toContain('name');
    expect(names).toContain('email');
    expect(names).toContain('phone');
    expect(names).toContain('org');
    expect(names).toContain('urls[LinkedIn]');
    expect(names).toContain('urls[GitHub]');
    expect(names).toContain('resume');

    // Custom card fields (cards[uuid][field...])
    const cardFields = fields.filter(f => f.isCustomQuestion);
    expect(cardFields.length).toBeGreaterThanOrEqual(1);

    // Invariant 1: No submit controls returned
    const submitControls = fields.filter(f => f.type as any === 'submit' || f.element.tagName === 'BUTTON');
    expect(submitControls.length).toBe(0);
  });

  it('executes autofill with full name mapping for Lever', async () => {
    const fields = adapter.discoverFields(document);

    const profile: Profile = {
      ...DEFAULT_PROFILE,
      contact: {
        ...DEFAULT_PROFILE.contact,
        firstName: 'Ada',
        lastName: 'Lovelace',
        fullName: 'Ada Lovelace',
        email: 'ada@lovelace.org',
        phone: '4155551212',
        location: 'London, UK',
        linkedin: 'https://linkedin.com/in/ada-lovelace',
        github: 'https://github.com/ada',
        website: 'https://adalovelace.org'
      },
      experience: [
        {
          id: 'exp-1',
          company: 'Babbage Analytical Engine Co.',
          title: 'Computing Pioneer',
          startDate: '1842-01',
          endDate: 'Present',
          summary: 'Created first computer algorithm',
          isCurrent: true
        }
      ]
    };

    const resumeBuffer = new TextEncoder().encode('%PDF-1.4 dummy resume').buffer;
    const result = await executeAutofill(fields, {
      profile,
      answers: [],
      resumeFile: {
        fileName: 'Ada_Lovelace_Resume.pdf',
        fileType: 'application/pdf',
        data: resumeBuffer
      }
    });

    expect(result.filledFields.length).toBeGreaterThanOrEqual(5);

    const nameInput = document.querySelector('input[name="name"]') as HTMLInputElement;
    const emailInput = document.querySelector('input[name="email"]') as HTMLInputElement;
    const orgInput = document.querySelector('input[name="org"]') as HTMLInputElement;
    const linkedinInput = document.querySelector('input[name="urls[LinkedIn]"]') as HTMLInputElement;

    expect(nameInput.value).toBe('Ada Lovelace');
    expect(emailInput.value).toBe('ada@lovelace.org');
    expect(orgInput.value).toBe('Babbage Analytical Engine Co.');
    expect(linkedinInput.value).toBe('https://linkedin.com/in/ada-lovelace');
  });

  it('detects confirmation in URL or DOM', () => {
    const activeUrl = new URL('https://jobs.lever.co/palantir/ac978161/apply');
    expect(adapter.confirmationDetected(activeUrl, document)).toBe(false);

    const confUrl = new URL('https://jobs.lever.co/palantir/ac978161/thanks');
    expect(adapter.confirmationDetected(confUrl, document)).toBe(true);
  });
});

describe('Lever question inventory and committed controls', () => {
  const adapter = new LeverAdapter();

  it('inventories the cards in the small employer replay without including its newsletter', () => {
    document.documentElement.innerHTML = fs.readFileSync(path.resolve(__dirname, '../fixtures/lever/review.html'), 'utf8');
    const fields = adapter.discoverFields(document);
    expect(adapter.applicationRoot(document)?.id).toBe('application-form');
    expect(fields.map(f => f.label)).toEqual(expect.arrayContaining(['Full name', 'Email', 'Which workshop would you lead?', 'Which office would you visit?']));
    expect(fields.filter(f => f.element.hasAttribute('data-test') && f.element.dataset.test === 'unrelated')).toHaveLength(0);
    expect(fields.find(f => f.label.includes('Confirm equipment training'))).toMatchObject({ required: true, type: 'manual' });
    expect(fields.find(f => f.element.dataset.test === 'extra')).toMatchObject({ required: true, type: 'select', isCustomQuestion: true });
    expect(fields).toHaveLength(5);
  });

  it('verifies a structured location against the selected city JSON after picking and after remount', async () => {
    const raw = fs.readFileSync(path.resolve(__dirname, '../fixtures/lever/lever_application.html'), 'utf8');
    const saved = new DOMParser().parseFromString(raw, 'text/html');
    const question = saved.querySelector('[data-qa="structured-contact-location-question"]')!;
    document.body.innerHTML = '<form id="application-form">' + question.outerHTML + '</form>';
    const [field] = adapter.discoverFields(document);
    const input = field.element as HTMLInputElement;
    const hidden = document.querySelector<HTMLInputElement>('[name="selectedLocation"]')!;
    const results = document.querySelector('.dropdown-results')!;
    const desired = 'London, Ontario, Canada';
    // Public Lever retrieveLocations.js starts its request on keydown and commits on mousedown.
    input.addEventListener('keydown', () => {
      results.innerHTML = ['London, England, United Kingdom', desired].map(city =>
        '<div class="dropdown-location">' + city + '</div>').join('');
    });
    results.addEventListener('mousedown', event => {
      input.value = (event.target as Element).textContent!;
      hidden.value = JSON.stringify({ name: input.value });
      results.replaceChildren();
    });
    const outcome = await fillFieldWithValue(field, desired);
    expect(outcome).toMatchObject({ status: 'verified', value: desired });
    expect(JSON.parse(String(new FormData(input.form!).get('selectedLocation'))).name).toBe(desired);
    expect(verifyFieldCommit({ ...field, matchedValue: desired })).toBe(true);
    const replacement = hidden.cloneNode() as HTMLInputElement;
    replacement.value = '';
    hidden.replaceWith(replacement);
    expect(verifyFieldCommit({ ...field, matchedValue: desired })).toBe(false);
    replacement.value = JSON.stringify({ name: desired });
    input.value = 'London';
    expect(hasAnswer(field)).toBe(false);
    expect(acceptCurrentAnswer(field)).toBe(false);
    document.body.innerHTML = '<form id="application-form">' + question.outerHTML + '</form>';
    const [replaced] = adapter.discoverFields(document);
    (replaced.element as HTMLInputElement).value = desired;
    expect(verifyFieldCommit({ ...replaced, matchedValue: desired })).toBe(false);
    document.querySelector<HTMLInputElement>('[name="selectedLocation"]')!.value = JSON.stringify({ name: desired });
    expect(verifyFieldCommit({ ...replaced, matchedValue: desired })).toBe(true);
  });

  it('respects checkbox validation on individual choices and keeps the card question separate from its options', () => {
    document.body.innerHTML = `<form id="application-form"><li class="application-question custom-question">
      <div class="application-label full-width multiple-select"><div class="text">Language Skill(s) (Check all that apply)<span class="required">✱</span></div></div>
      <div class="application-field full-width required-field"><ul data-qa="checkboxes">
        <li><label><input type="checkbox" name="cards[language][field0]" value="English" checked required><span class="application-answer-alternative">English</span></label></li>
        <li><label><input type="checkbox" name="cards[language][field0]" value="French" required><span class="application-answer-alternative">French</span></label></li>
      </ul></div></li></form>`;
    const [field] = adapter.discoverFields(document);
    expect(field).toMatchObject({ type: 'checkbox_group', label: 'Language Skill(s) (Check all that apply)', options: ['English', 'French'] });
    expect(acceptCurrentAnswer(field)).toBe(false);
    field.groupElements![1].required = false;
    expect(acceptCurrentAnswer(field)).toBe(true);
  });
});
