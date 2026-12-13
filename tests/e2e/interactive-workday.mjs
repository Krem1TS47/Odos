/**
 * Interactive fill on a multi-step Workday application, in a real browser: single cards, the
 * address group (where choosing the country replaces the state control), the question before
 * rows are added, one card per job, and both ways to the next step (the panel's Continue and
 * the site's own Next). Every decision is a real pointer or key event from Playwright.
 */
import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { clickInPanel, readPanel, startFill, waitCard, waitPanel, waitSummary } from './lib/panel.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const url = 'https://odosfixture.wd1.myworkdayjobs.com/External/job/Analyst_R200/apply';
const contact = { firstName: 'Ada', lastName: 'Example', email: 'ada@example.test' };
const address = { line1: '12 Example Square', city: 'Toronto', state: 'Ontario', postal: 'M5V 2T6', country: 'Canada' };
const editedPostal = 'K1A 0B1';
const experience = [
  { company: 'Example Research', title: 'Data Intern' },
  { company: 'Example Labs', title: 'Lab Assistant' }
];
const tool = 'A paper calendar';
const STEP_DONE = /This step is done/;

const fixture = `
  <h1 data-automation-id="jobTitle">Analyst</h1>
  <h2 data-automation-id="progressBarActiveStep"></h2>
  <main data-automation-id="form-page"></main>
  <button type="button" data-automation-id="pageFooterNextButton" data-test="next">Save and Continue</button>
  <h2 data-automation-id="applicationConfirmation" hidden>Confirmation</h2>
  <script>
    const titles = ['My Information', 'My Experience', 'Application Questions', 'Review'];
    const pages = [
      '<label>First Name<input name="firstName" required data-automation-id="legalNameSection_firstName"></label>' +
      '<label>Last Name<input name="lastName" required data-automation-id="legalNameSection_lastName"></label>' +
      '<label>Email<input name="email" type="email" required></label>' +
      '<label>Address Line 1<input name="addressLine1" required data-automation-id="addressSection_addressLine1"></label>' +
      '<label>City<input name="city" required data-automation-id="addressSection_city"></label>' +
      '<label>Country<select name="country" required><option value="">Select One</option><option>Canada</option><option>United States</option></select></label>' +
      '<span id="region"><label>State<input name="state" required></label></span>' +
      '<label>Postal Code<input name="postalCode" required data-automation-id="addressSection_postalCode"></label>',
      '<section data-automation-id="workExperienceSection" hidden><button type="button" data-automation-id="Add">Add</button></section>' +
      '<section id="experience"><h3>Work Experience (optional)</h3><button type="button" id="add-experience">Add</button></section>',
      '<label>Which planning tool do you prefer?<input name="tool"></label>',
      ''
    ];
    const employer = window.employer = { step: 0, saved: [], submissions: 0, rows: 0, addPresses: 0 };
    const main = document.querySelector('main');
    const footer = document.querySelector('[data-automation-id="pageFooterNextButton"]');
    function render() {
      document.querySelector('[data-automation-id="progressBarActiveStep"]').textContent = titles[employer.step];
      main.innerHTML = pages[employer.step];
      footer.textContent = employer.step === pages.length - 1 ? 'Submit' : 'Save and Continue';
      // Choosing a country replaces the free-text state box with that country's list.
      main.querySelector('[name="country"]')?.addEventListener('change', () => {
        document.getElementById('region').innerHTML = '<label>State<select name="state" required><option value="">Select One</option>' +
          '<option>Ontario</option><option>Quebec</option></select></label>';
      });
      const add = document.getElementById('add-experience');
      add?.addEventListener('click', () => {
        employer.addPresses++;
        add.insertAdjacentHTML('beforebegin', '<div data-automation-id="work-experience-item-' + (++employer.rows) + '">' +
          '<label>Company<input name="company" required></label><label>Job Title<input name="jobTitle" required></label></div>');
      });
    }
    footer.addEventListener('click', () => {
      if (footer.textContent === 'Submit') {
        employer.submissions++;
        document.querySelector('[data-automation-id="applicationConfirmation"]').hidden = false;
        return;
      }
      const fields = [...main.querySelectorAll('input, select')];
      if (fields.some(el => !el.validity.valid)) return;
      employer.saved.push(fields.map(el => [el.name, el.value]));
      employer.step++;
      // The next step arrives a moment later, as it does on the real site.
      setTimeout(render, 150);
    });
    render();
  </script>`;

async function setUpApplicant(context, worker) {
  const page = await context.newPage();
  try {
    await page.goto(new URL('dashboard.html', worker.url()).href + '#profile');
    await page.getByLabel('First Name').fill(contact.firstName);
    await page.getByLabel('Last Name').fill(contact.lastName);
    await page.getByLabel('Email Address').fill(contact.email);
    await page.getByText('Address', { exact: true }).click();
    await page.locator('#addr-line1').fill(address.line1);
    await page.locator('#addr-city').fill(address.city);
    await page.locator('#addr-state').fill(address.state);
    await page.locator('#addr-postal').fill(address.postal);
    await page.locator('#addr-country').fill(address.country);
    await page.getByText('Experience', { exact: true }).click();
    for (const [index, role] of experience.entries()) {
      await page.getByRole('button', { name: 'Add Experience' }).click();
      await page.getByText('Company', { exact: true }).nth(index).locator('..').getByRole('textbox').fill(role.company);
      await page.getByText('Title', { exact: true }).nth(index).locator('..').getByRole('textbox').fill(role.title);
    }
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByText('Profile saved successfully').waitFor();
    // No fill mode is chosen: this flow runs on a fresh install's default.
  } finally {
    await page.close();
  }
}

const form = page => page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll('main input, main select')].map((el, i) => [el.name + (el.name === 'company' || el.name === 'jobTitle' ? i : ''), el.value])));
const employer = page => page.evaluate(() => window.employer);
const step = page => page.locator('[data-automation-id="progressBarActiveStep"]').textContent();
const approve = (page, cdp) => clickInPanel(page, cdp, '[data-card="approve"]');
const empty = values => Object.values(values).every(v => v === '');

async function multiStep(context, worker) {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(url);
    await startFill(worker, url);

    // Step 1: three single cards, then the address as one card.
    for (const [label, value] of [['First Name', contact.firstName], ['Last Name', contact.lastName], ['Email', contact.email]]) {
      const card = await waitCard(cdp, new RegExp('^' + label));
      assert.equal(card.value, value);
      assert.equal(card.character, 'asking');
      assert.equal(card.bubble, `${label}: ${value}?`);
      const name = label === 'First Name' ? 'firstName' : label === 'Last Name' ? 'lastName' : 'email';
      assert.equal((await form(page))[name], '', `${label} is not written before its card is answered`);
      await approve(page, cdp);
    }
    let card = await waitCard(cdp, /^Address$/);
    assert.deepEqual(card.lines, [
      ['Address Line 1', address.line1], ['City', address.city], ['Country', address.country], ['State', address.state], ['Postal Code', address.postal]
    ]);
    assert.equal(card.bubble, 'Address: all correct?');
    let values = await form(page);
    assert.deepEqual([values.addressLine1, values.city, values.country, values.state, values.postalCode], ['', '', '', '', ''],
      'no line of the group is written before the card is answered');
    // Edit one line of the group in the card, then approve the whole card.
    await clickInPanel(page, cdp, '[data-card="edit"]');
    await waitPanel(cdp, s => s.mode === 'edit', 'the address editor');
    await clickInPanel(page, cdp, '.card-line:nth-of-type(5) input');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(editedPostal);
    await approve(page, cdp);

    // Writing the country replaced the state box with a list. The approval is carried to the
    // new control: no second card about the state.
    let state = await waitPanel(cdp, s => s.card !== null || STEP_DONE.test(s.status), 'the step summary after the address card');
    assert.equal(state.card, null, 'the state line is not asked about twice: ' + JSON.stringify(state));
    values = await form(page);
    assert.deepEqual(values, {
      firstName: contact.firstName, lastName: contact.lastName, email: contact.email, addressLine1: address.line1,
      city: address.city, country: address.country, state: address.state, postalCode: editedPostal
    });
    assert.equal(await page.locator('[name="state"]').evaluate(el => el.tagName), 'SELECT');
    assert.equal((await employer(page)).step, 0, 'Odos does not go to the next step by itself');

    // Continue in the panel goes to the next step, and rows are asked about before any is added.
    await clickInPanel(page, cdp, '#btn-continue');
    card = await waitCard(cdp, /up to 2/);
    assert.equal(await step(page), 'My Experience');
    assert.deepEqual(card.buttons, ['Add', 'Don’t add']);
    assert.equal((await employer(page)).addPresses, 0, 'the form\'s Add button is not pressed before the applicant agrees');
    await approve(page, cdp);

    // One card per job.
    for (const [index, role] of experience.entries()) {
      card = await waitCard(cdp, new RegExp(`^Work experience ${index + 1}$`));
      assert.deepEqual(card.lines, [['Company', role.company], ['Job Title', role.title]]);
      assert.equal((await employer(page)).addPresses, 2);
      values = await form(page);
      assert.equal(values['company' + index * 2] + values['jobTitle' + (index * 2 + 1)], '', 'a job\'s lines are not written before its card is answered');
      await approve(page, cdp);
    }
    await waitSummary(cdp, STEP_DONE);
    assert.deepEqual(await page.locator('input[name="company"]').evaluateAll(els => els.map(el => el.value)), experience.map(r => r.company));
    assert.deepEqual(await page.locator('input[name="jobTitle"]').evaluateAll(els => els.map(el => el.value)), experience.map(r => r.title));
    assert.equal((await employer(page)).step, 1);

    // The site's own Next also reaches the next step, and Odos asks there without Fill being pressed again.
    await page.locator('[data-test="next"]').click();
    card = await waitCard(cdp, /planning tool/);
    assert.equal(await step(page), 'Application Questions');
    assert.equal(card.value, '', 'a question with no saved answer opens with an empty box');
    assert.equal(await page.locator('[name="tool"]').inputValue(), '');
    await page.keyboard.type(tool);
    await approve(page, cdp);
    await waitSummary(cdp, STEP_DONE);
    assert.equal(await page.locator('[name="tool"]').inputValue(), tool);

    // Continue to the review step. Odos never presses Submit.
    await clickInPanel(page, cdp, '#btn-continue');
    await waitPanel(cdp, s => s.card === null && /submit/i.test(s.text) && !STEP_DONE.test(s.status), 'the review step');
    assert.equal(await step(page), 'Review');
    const saved = await employer(page);
    assert.equal(saved.submissions, 0);
    assert.deepEqual(saved.saved, [
      [['firstName', contact.firstName], ['lastName', contact.lastName], ['email', contact.email], ['addressLine1', address.line1],
        ['city', address.city], ['country', address.country], ['state', address.state], ['postalCode', editedPostal]],
      experience.flatMap(r => [['company', r.company], ['jobTitle', r.title]]),
      [['tool', tool]]
    ]);
    assert.deepEqual(errors, []);
    console.log('PASS interactive workday: single cards, one address card with the state carried to its new control, rows asked first, ' +
      'one card per job, and both Continue and the site’s Next reached the next step; Odos did not submit.');
  } catch (error) {
    console.error('panel:', JSON.stringify(await readPanel(cdp).catch(() => null)));
    console.error('form:', JSON.stringify(await form(page).catch(() => null)), 'employer:', JSON.stringify(await employer(page).catch(() => null)));
    if (errors.length) console.error(errors);
    throw error;
  } finally {
    await page.close();
  }
}

const temp = await mkdtemp(path.join(tmpdir(), 'odos-interactive-workday-'));
let browser;
try {
  const ext = path.join(temp, 'extension');
  await cp(path.join(root, 'extension/dist'), ext, { recursive: true });
  browser = await chromium.launchPersistentContext(path.join(temp, 'profile'), {
    channel: 'chromium', headless: true, viewport: { width: 1440, height: 1024 },
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext,
      '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND']
  });
  await browser.route('**/*', route => {
    const request = route.request();
    if (request.url().startsWith('chrome-extension://')) return route.continue();
    return request.url() === url && request.method() === 'GET' && request.isNavigationRequest() ?
      route.fulfill({ contentType: 'text/html', body: fixture }) : route.abort();
  });
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker', { timeout: 15_000 });
  await setUpApplicant(browser, worker);
  await multiStep(browser, worker);
} finally {
  await browser?.close();
  await rm(temp, { recursive: true, force: true });
}
