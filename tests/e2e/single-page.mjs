import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startFromToolbar, verifySubmittedLinks } from './extension-surfaces.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const contact = { firstName: 'Ada', lastName: 'Example', fullName: 'Ada Example', email: 'ada@example.test' };
const editedEmail = 'applicant.correction@example.test';
const restoredEmail = 'framework.restored@example.test';
const lastMomentEmail = 'last.moment@example.test';
const workshop = 'Testing environmental sensors';
const lateAnswer = 'North laboratory';
const existingAnswer = 'My own planning notebook';
const startDate = '2027-06-07';
const READY = /^Review your answers and submit when ready\.$/i;
const workdayUrl = 'https://odosfixture.wd1.myworkdayjobs.com/External/job/Engineer_R100/apply';
const experience = [
  { company: 'Example Research', title: 'Data Intern' },
  { company: 'Example Labs', title: 'Lab Assistant' }
];
const providers = [
  { id: 'greenhouse', url: 'https://job-boards.greenhouse.io/odosfixture/jobs/101', question: 'Which programming languages do you use?', answer: 'Python; SQL', committed: ['Python', 'SQL'], name: contact.firstName },
  { id: 'lever', url: 'https://jobs.lever.co/odosfixture/10000000-0000-4000-8000-000000000002/apply', receiptUrl: 'https://jobs.lever.co/odosfixture/10000000-0000-4000-8000-000000000002/thanks', question: 'Which office would you visit?', answer: 'Boston', committed: ['Boston'], name: contact.fullName },
  { id: 'ashby', url: 'https://jobs.ashbyhq.com/odosfixture/10000000-0000-4000-8000-000000000003/application', question: 'Can you attend the orientation?', answer: 'Yes', committed: ['Yes'], name: contact.fullName }
];

const control = (page, name) => page.locator(`[data-test="${name}"]`);

async function setUpApplicant(context, worker) {
  const page = await context.newPage();
  const hub = new URL('dashboard.html', worker.url());
  const answers = providers.map(({ question, answer }) => ({ question, answer }));
  answers.push({ question: 'Which planning tool do you prefer?', answer: 'Profile calendar' });
  try {
    await page.goto(hub.href + '#profile');
    const email = page.getByLabel('Email Address');
    assert.equal(await email.inputValue(), '', 'a fresh install should start with a blank profile');
    await page.getByLabel('First Name').fill(contact.firstName);
    await page.getByLabel('Last Name').fill(contact.lastName);
    await email.fill(contact.email);
    await page.getByText('Availability & Preferences', { exact: true }).click();
    await page.getByLabel('Earliest Start / Availability').fill(startDate);
    await page.getByText('Experience', { exact: true }).click();
    for (const [index, role] of experience.entries()) {
      await page.getByRole('button', { name: 'Add Experience' }).click();
      await page.getByText('Company', { exact: true }).nth(index).locator('..').getByRole('textbox').fill(role.company);
      await page.getByText('Title', { exact: true }).nth(index).locator('..').getByRole('textbox').fill(role.title);
    }
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByText('Profile saved successfully').waitFor();
    await page.getByRole('link', { name: 'Saved answers', exact: true }).click();
    for (const { question, answer } of answers) {
      await page.getByRole('button', { name: 'Add Answer' }).click();
      await page.getByLabel('Question Patterns (one per line)').fill(question);
      await page.getByLabel('Stored Answer').fill(answer);
      await page.getByLabel('Auto-fill without requiring manual review').check();
      await page.getByRole('button', { name: 'Save Answer', exact: true }).click();
      await page.getByRole('button', { name: 'Edit ' + question }).waitFor();
    }
    await page.reload();
    await page.getByRole('link', { name: 'Profile', exact: true }).click();
    assert.equal(await email.inputValue(), contact.email);
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    // These flows cover fill-then-review, which is no longer the default.
    await page.getByLabel('Fill the page, then show me what was entered').check();
    await page.reload();
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('input[name="fill-mode"]')].some(radio => radio.checked && radio.closest('label').textContent.includes('Fill the page')));
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export All Data (JSON)' }).click();
    const download = await downloadEvent;
    assert.match(download.suggestedFilename(), /^odos-backup-.*\.json$/);
    const backup = JSON.parse(await readFile(await download.path(), 'utf8'));
    assert.equal(backup.profile.contact.email, contact.email);
    assert.equal(backup.answers.length, answers.length);
    for (const { question, answer } of answers) {
      assert.ok(backup.answers.some(saved => saved.questionPatterns.includes(question) && saved.answer === answer && saved.autoFill));
    }
    console.log('PASS hub: profile and saved answers entered directly in the Hub, then verified through JSON export.');
  } finally {
    await page.close();
  }
}

/** Read the production panel's closed shadow root without changing extension code. */
async function panelAction(cdp, action = 'read') {
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  function findPanel(node) {
    if (node.attributes?.includes('odos-review-panel-host')) return node.shadowRoots?.[0]?.backendNodeId;
    for (const child of node.children || []) {
      const found = findPanel(child);
      if (found) return found;
    }
  }
  const backendNodeId = findPanel(root);
  if (!backendNodeId) return '';
  const { object } = await cdp.send('DOM.resolveNode', { backendNodeId });
  try {
    const { result } = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId, arguments: [{ value: action }], returnByValue: true,
      functionDeclaration: `function(action) {
        if (action === 'go-to-unknown') {
          const row = Array.from(this.querySelectorAll('.review-list .field-item')).find(item =>
            item.querySelector('.field-title')?.textContent.includes('Which workshop would you lead'));
          const jump = row?.querySelector('[data-go]');
          if (!jump || !jump.getClientRects().length) return false;
          jump.click();
          return true;
        }
        if (action === 'minimize') {
          const button = this.getElementById('btn-toggle-expand');
          if (button?.getAttribute('aria-expanded') === 'true') button.click();
          return button?.getAttribute('aria-expanded') === 'false';
        }
        if (action === 'open-record' || action === 'close-receipt') {
          const button = this.getElementById(action === 'open-record' ? 'btn-view-application' : 'btn-submitted-close');
          if (!button || button.disabled) return false;
          button.click();
          return true;
        }
        if (action === 'recheck') {
          const button = this.querySelector('#btn-continue');
          if (button && !button.disabled) { button.click(); return true; }
          return false;
        }
        if (action === 'email-review') {
          return Array.from(this.querySelectorAll('.field-item')).find(row =>
            row.querySelector('.field-title')?.textContent.trim() === 'Email')?.innerText || '';
        }
        return this.querySelector(action === 'status' ? '.page-status-msg' : '.odos-panel')?.innerText || '';
      }`
    });
    return result.value;
  } finally {
    await cdp.send('Runtime.releaseObject', { objectId: object.objectId });
  }
}

async function waitPanel(cdp, expected, action = 'read') {
  const deadline = Date.now() + 15_000;
  let text = '';
  do {
    text = await panelAction(cdp, action);
    if (expected.test(text)) return text;
    await new Promise(resolve => setTimeout(resolve, 80));
  } while (Date.now() < deadline);
  throw new Error(`Review panel did not show ${expected}. Visible text: ${text}`);
}

/** Simulate only the employer, using its real controls, provider interaction handlers and
 * native form-submit event (Ashby's fixture uses its standalone SPA submit button). */
async function installEmployer(page, provider) {
  await page.evaluate(({ id, receiptUrl, email, restoredEmail, lastMomentEmail }) => {
    const get = name => document.querySelector(`[data-test="${name}"]`);
    const extra = () => {
      const widget = get('extra');
      if (widget instanceof HTMLSelectElement) return [...widget.selectedOptions].map(option => option.value);
      // Ashby mirrors the answer from the pressed button into a hidden checkbox.
      return widget.checked ? [widget.value] : [];
    };
    const read = () => ({
      name: get('name').value, email: get('email').value, workshop: get('unknown').value,
      training: get('consent').getAttribute('aria-checked'), extra: extra(), existing: get('existing').value,
      startDate: get('startDate').value, late: get('late')?.value || ''
    });
    const state = window.employer = { saves: [], writtenEmails: [], unrelatedSubmits: 0, read };
    const submit = get('submit');
    const capture = event => {
      event.preventDefault();
      if (state.rejectSubmission) return;
      state.saves.push(read());
      if (receiptUrl) {
        sessionStorage.setItem('fixture-submissions', JSON.stringify(state.saves));
        location.assign(receiptUrl);
        return;
      }
      const receipt = document.createElement('h2');
      receipt.textContent = 'Your application has been received';
      document.body.appendChild(receipt);
    };
    if (submit.form) {
      // Test the extension's barrier even when browser constraint validation is disabled.
      submit.form.noValidate = true;
      submit.form.addEventListener('submit', capture);
      // A native requestSubmit path exercises the submit guard without first clicking
      // the application's normal submit button. Create the test control before discovery.
      const nativeSubmit = document.createElement('button');
      nativeSubmit.type = 'button';
      nativeSubmit.dataset.test = 'native-submit';
      nativeSubmit.textContent = 'Use native submission';
      nativeSubmit.addEventListener('click', () => {
        get('email').value = lastMomentEmail;
        submit.form.requestSubmit(submit);
      });
      document.body.appendChild(nativeSubmit);
    } else submit.addEventListener('click', capture);
    const unrelated = get('unrelated').closest('form');
    unrelated.addEventListener('submit', event => { event.preventDefault(); state.unrelatedSubmits++; });
    const otherSubmit = document.createElement('button');
    otherSubmit.type = 'submit';
    otherSubmit.dataset.test = 'unrelated-submit';
    otherSubmit.textContent = 'Subscribe';
    unrelated.appendChild(otherSubmit);
    const consent = get('consent');
    consent.style.cssText += ';display:inline-block;min-width:24px;min-height:24px';
    // Lever's saved-markup reproduction already has its own click handler.
    if (id !== 'lever') consent.addEventListener('click', () => {
      consent.setAttribute('aria-checked', String(consent.getAttribute('aria-checked') !== 'true'));
    });
    const input = get('email');
    input.addEventListener('input', () => {
      state.writtenEmails.push(input.value);
      if (input.value !== email) return;
      setTimeout(() => {
        if (!input.isConnected) return;
        const replacement = input.cloneNode(true);
        replacement.value = restoredEmail;
        input.replaceWith(replacement);
      }, 180);
    });
  }, { id: provider.id, receiptUrl: provider.receiptUrl, email: contact.email, restoredEmail, lastMomentEmail });
}

async function insertQuestion(page, key, question, initialValue = '', inputType) {
  await page.evaluate(({ key, question, initialValue, inputType }) => {
    const source = document.querySelector('[data-test="unknown"]');
    const group = source.closest('.field-wrapper,.application-question,[data-field-path]');
    const copy = group.cloneNode(true);
    copy.removeAttribute('id');
    if (copy.hasAttribute('data-field-path')) copy.setAttribute('data-field-path', key);
    const original = copy.querySelector('[data-test="unknown"]');
    const field = inputType ? document.createElement('input') : original;
    if (inputType) {
      field.type = inputType;
      field.required = true;
      original.replaceWith(field);
    }
    field.id = key;
    field.name = key;
    field.dataset.test = key;
    field.value = initialValue;
    const label = copy.querySelector('.application-label .text,label');
    label.textContent = question;
    if (label.tagName === 'LABEL') label.htmlFor = field.id;
    group.after(copy);
  }, { key, question, initialValue, inputType });
}

function readRecord(worker, url) {
  return worker.evaluate(async url => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('OdosDB');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const read = name => new Promise((resolve, reject) => {
      const request = db.transaction(name).objectStore(name).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const [jobs, applications] = await Promise.all([read('jobs'), read('applications')]);
      const job = jobs.find(job => job.url === url);
      return applications.find(app => app.jobId === job?.id);
    } finally { db.close(); }
  }, url);
}

async function runProvider(context, worker, provider) {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const saved = () => page.evaluate(() => window.employer?.saves ?? JSON.parse(sessionStorage.getItem('fixture-submissions') || '[]'));
  const editedName = 'Applicant edited name';
  const browserErrors = [];
  page.on('pageerror', error => browserErrors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') browserErrors.push(msg.text()); });
  try {
    await page.goto(provider.url);
    await insertQuestion(page, 'existing', 'Which planning tool do you prefer?', existingAnswer);
    await insertQuestion(page, 'startDate', 'Earliest start date', '', 'date');
    await installEmployer(page, provider);
    if (provider.id === 'greenhouse') {
      await startFromToolbar(context, worker, page);
    } else {
      const response = await worker.evaluate(async url => {
        const [tab] = await chrome.tabs.query({ url });
        return chrome.tabs.sendMessage(tab.id, { type: 'RUN_ODOS' });
      }, provider.url);
      assert.equal(response?.success, true, JSON.stringify(response));
    }

    const panel = await waitPanel(cdp, /form changed this answer/i);
    assert.match(panel, /Which workshop would you lead/i);
    assert.match(panel, /Confirm equipment training/i);
    assert.ok(panel.includes(restoredEmail) && panel.includes(contact.email), 'panel must show actual and expected email');
    assert.ok(await panelAction(cdp, 'go-to-unknown'), 'the unfamiliar question should offer a visible jump to its field');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.test), 'unknown');
    assert.equal(await control(page, 'name').inputValue(), provider.name);
    assert.equal(await control(page, 'email').inputValue(), restoredEmail);
    assert.equal(await control(page, 'existing').inputValue(), existingAnswer);
    assert.equal(await control(page, 'startDate').inputValue(), startDate);
    assert.ok((await page.evaluate(() => window.employer.writtenEmails)).includes(contact.email));
    assert.deepEqual(await page.evaluate(() => window.employer.read().extra), provider.committed);
    assert.deepEqual(await saved(), [], 'Odos must never submit a form');
    assert.equal(await control(page, 'unrelated').inputValue(), '');
    await control(page, 'unrelated-submit').click();
    assert.equal(await page.evaluate(() => window.employer.unrelatedSubmits), 1);

    assert.ok(await panelAction(cdp, 'minimize'));
    await control(page, 'submit').click();
    assert.deepEqual(await saved(), [], 'unanswered requirements must block submission');
    await waitPanel(cdp, /Which workshop would you lead/i);
    await control(page, 'name').fill(editedName);
    await control(page, 'unknown').fill(workshop);
    await control(page, 'consent').click();
    await control(page, 'submit').click();
    assert.deepEqual(await saved(), [], 'a nonempty, rolled-back email must still block submission');
    await control(page, 'email').fill(editedEmail);
    assert.equal(await panelAction(cdp, 'recheck'), true);
    await waitPanel(cdp, READY, 'status');
    assert.equal(await control(page, 'name').inputValue(), editedName);
    assert.equal(await control(page, 'email').inputValue(), editedEmail);
    assert.deepEqual(await saved(), []);

    await insertQuestion(page, 'late', 'Which laboratory can you visit?');
    await control(page, 'submit').click();
    assert.deepEqual(await saved(), [], 'a question inserted after review must block submission');
    await waitPanel(cdp, /Which laboratory can you visit/i);
    await control(page, 'late').fill(lateAnswer);
    assert.equal(await panelAction(cdp, 'recheck'), true);
    await waitPanel(cdp, READY, 'status');
    assert.deepEqual(await saved(), []);
    if (await control(page, 'native-submit').count()) {
      await control(page, 'native-submit').click();
    } else {
      // Ashby submits from a standalone button. A property write during the applicant's
      // pointerdown changes neither attributes nor the DOM and dispatches no input event.
      await control(page, 'submit').evaluate((button, changedEmail) => {
        button.addEventListener('pointerdown', () => {
          document.querySelector('[data-test="email"]').value = changedEmail;
        }, { once: true });
      }, lastMomentEmail);
      await control(page, 'submit').click();
    }
    assert.equal(await control(page, 'email').inputValue(), lastMomentEmail);
    assert.deepEqual(await saved(), [], 'submission must re-read an eventless value change even after readiness');
    const changedRow = await waitPanel(cdp, /form changed this answer/i, 'email-review');
    assert.ok(changedRow.includes(lastMomentEmail) && changedRow.includes(editedEmail),
      'the email review row must identify the changed and previously accepted values');
    await control(page, 'email').fill(editedEmail);
    assert.equal(await panelAction(cdp, 'recheck'), true);
    await waitPanel(cdp, READY, 'status');
    assert.deepEqual(await saved(), []);
    const prefilled = await readRecord(worker, provider.url);
    assert.equal(prefilled?.status, 'prefilled', 'seeing Submit must leave the application prefilled');
    if (provider.receiptUrl) {
      await page.evaluate(() => { window.employer.rejectSubmission = true; });
      await control(page, 'submit').click();
      assert.equal((await readRecord(worker, provider.url)).status, 'prefilled', 'a submit attempt without a receipt must leave the record prefilled');
      await page.evaluate(() => { window.employer.rejectSubmission = false; });
    }
    await control(page, 'submit').click();
    if (provider.receiptUrl) await page.waitForURL(provider.receiptUrl);
    assert.deepEqual(await saved(), [{
      name: editedName, email: editedEmail, workshop, training: 'true', extra: provider.committed, existing: existingAnswer,
      startDate, late: lateAnswer
    }], `${provider.id}: the corrected application did not reach the employer. ${await panelAction(cdp)}`);
    if (!provider.receiptUrl) await waitPanel(cdp, /Application recorded/i);
    let record = await readRecord(worker, provider.url);
    for (let attempt = 0; record?.status !== 'submitted' && attempt < 60; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      record = await readRecord(worker, provider.url);
    }
    assert.equal(record?.id, prefilled.id, 'the receipt must update the original record');
    assert.equal(record?.status, 'submitted');
    assert.ok(Object.values(record.submittedAnswers).includes(editedEmail), 'the record must keep answers entered before the redirect');
    if (provider.id === 'greenhouse') {
      const applicationId = record.id;
      const checkTarget = async activate => {
        const opened = context.waitForEvent('page');
        await activate();
        const dashboard = await opened;
        try {
          await dashboard.waitForURL('**/dashboard.html?**');
          assert.equal(new URL(dashboard.url()).searchParams.get('applicationId'), applicationId);
          const row = dashboard.locator('[data-application-id="' + applicationId + '"]');
          await row.locator('button[aria-expanded="true"]').first().waitFor();
        } finally { await dashboard.close(); }
      };
      await checkTarget(() => panelAction(cdp, 'open-record'));
      await panelAction(cdp, 'close-receipt');
      const marker = page.locator('#odos-submitted-marker');
      await marker.waitFor();
      await checkTarget(() => marker.getByRole('button', { name: 'View application' }).click());
      await verifySubmittedLinks(context, worker, page, applicationId);
    }
    console.log(`PASS ${provider.id}: the applicant submitted one correct fixture payload after review.`);
  } catch (error) {
    if (browserErrors.length) console.error(provider.id, browserErrors);
    throw error;
  } finally {
    await page.close();
  }
}

async function runWorkday(context, worker) {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  try {
    await page.goto(workdayUrl);
    const response = await worker.evaluate(async url => {
      const [tab] = await chrome.tabs.query({ url });
      return chrome.tabs.sendMessage(tab.id, { type: 'RUN_ODOS' });
    }, workdayUrl);
    assert.equal(response?.success, true, JSON.stringify(response));
    await waitPanel(cdp, /Resume/);
    assert.deepEqual(await page.locator('input[name="company"]').evaluateAll(inputs => inputs.map(el => el.value)), experience.map(role => role.company));
    assert.deepEqual(await page.locator('input[name="jobTitle"]').evaluateAll(inputs => inputs.map(el => el.value)), experience.map(role => role.title));
    const fileName = 'applicant-resume.pdf';
    await control(page, 'resume').setInputFiles({ name: fileName, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fixture') });
    assert.equal(await panelAction(cdp, 'recheck'), true);
    await waitPanel(cdp, /Ready to submit/);
    const before = await readRecord(worker, workdayUrl);
    assert.equal(before?.status, 'prefilled');
    await control(page, 'submit').click();
    await waitPanel(cdp, /Application recorded/);
    const after = await readRecord(worker, workdayUrl);
    assert.equal(after?.id, before.id);
    assert.equal(after?.status, 'submitted');
    assert.ok(Object.values(after.submittedAnswers).includes(fileName), 'the uploaded file should be recorded even after the picker resets');
    for (const role of experience) assert.ok(Object.values(after.submittedAnswers).includes(role.company));
    console.log('PASS workday: optional experience rows autofilled and the applicant’s upload survived Continue and submission.');
  } finally {
    await page.close();
  }
}

const temp = await mkdtemp(path.join(tmpdir(), 'odos-single-page-'));
let browser;
try {
  const ext = path.join(temp, 'extension');
  await cp(path.join(root, 'extension/dist'), ext, { recursive: true });
  const fixtures = new Map(await Promise.all(providers.map(async provider => [
    provider.url, await readFile(path.join(root, 'tests/fixtures', provider.id, 'review.html'), 'utf8')
  ])));
  for (const provider of providers) {
    if (provider.receiptUrl) fixtures.set(provider.receiptUrl, '<h1>Thank you for applying</h1>');
  }
  fixtures.set(workdayUrl, `
    <h1 data-automation-id="jobTitle">Engineer</h1>
    <main data-automation-id="form-page">
      <h2 data-automation-id="progressBarActiveStep">My Experience</h2>
      <section data-automation-id="workExperienceSection" hidden><button type="button" data-automation-id="Add">Add</button></section>
      <section id="experience">
        <h3>Work Experience (optional)</h3>
        <button type="button" id="add-experience">Add</button>
      </section>
      <div data-automation-id="formField-resume" aria-required="true">
        <label for="resume">Resume</label>
        <input id="resume" data-test="resume" data-automation-id="file-upload-input-ref" type="file" required hidden>
        <div data-automation-id="file-upload-progress" hidden>Uploading</div>
        <span data-automation-id="file-upload-file-name" hidden></span>
      </div>
    </main>
    <button type="button" data-automation-id="pageFooterNextButton" data-test="submit">Save and Continue</button>
    <h2 data-automation-id="applicationConfirmation" hidden>Confirmation</h2>
    <script>
      const add = document.getElementById('add-experience');
      let rows = 0;
      add.addEventListener('click', () => {
        add.insertAdjacentHTML('beforebegin', '<div data-automation-id="work-experience-item-' + (++rows) + '">' +
          '<label>Company<input name="company" required></label><label>Job Title<input name="jobTitle" required></label></div>');
      });
      const picker = document.getElementById('resume');
      const progress = document.querySelector('[data-automation-id="file-upload-progress"]');
      const filename = document.querySelector('[data-automation-id="file-upload-file-name"]');
      picker.addEventListener('change', () => {
        const name = picker.files[0].name;
        const replacement = picker.cloneNode();
        replacement.value = '';
        picker.replaceWith(replacement);
        progress.hidden = false;
        setTimeout(() => {
          filename.textContent = name;
          filename.hidden = false;
          progress.hidden = true;
        }, 550);
      });
      const footer = document.querySelector('[data-automation-id="pageFooterNextButton"]');
      footer.addEventListener('click', () => {
        if (footer.textContent === 'Submit') {
          document.querySelector('[data-automation-id="applicationConfirmation"]').hidden = false;
        } else if (!filename.hidden && rows === 2) {
          document.querySelector('main').innerHTML = '<h2 data-automation-id="progressBarActiveStep">Review</h2>';
          footer.textContent = 'Submit';
        }
      });
    </script>
  `);
  browser = await chromium.launchPersistentContext(path.join(temp, 'profile'), {
    channel: 'chromium', headless: true, viewport: { width: 1440, height: 1024 },
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext,
      '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND']
  });
  await browser.route('**/*', route => {
    if (route.request().url().startsWith('chrome-extension://')) return route.continue();
    const html = fixtures.get(route.request().url());
    return html && route.request().method() === 'GET' && route.request().isNavigationRequest() ?
      route.fulfill({ contentType: 'text/html', body: html }) : route.abort();
  });
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker', { timeout: 15_000 });
  await setUpApplicant(browser, worker);
  for (const provider of providers) await runProvider(browser, worker, provider);
  await runWorkday(browser, worker);
} finally {
  await browser?.close();
  await rm(temp, { recursive: true, force: true });
}
