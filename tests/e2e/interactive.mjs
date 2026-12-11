/**
 * Interactive fill ("Ask me before each answer") in a real browser, on the Greenhouse fixture.
 * Every decision here is a real pointer or key event from Playwright, so the panel's
 * trusted-event checks run as they do for an applicant; the hostile page's events are synthetic.
 */
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../../', import.meta.url));
const contact = { firstName: 'Ada', lastName: 'Example', email: 'ada@example.test' };
const editedEmail = 'ada.corrected@example.test';
const skills = { question: 'Which programming languages do you use?', answer: 'Python; SQL', committed: ['Python', 'SQL'] };
const workshop = 'Testing environmental sensors';
const jobUrl = n => `https://job-boards.greenhouse.io/odosfixture/jobs/${n}`;
const control = (page, name) => page.locator(`[data-test="${name}"]`);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function setUpApplicant(context, worker) {
  const page = await context.newPage();
  try {
    await page.goto(new URL('dashboard.html', worker.url()).href + '#profile');
    await page.getByLabel('First Name').fill(contact.firstName);
    await page.getByLabel('Last Name').fill(contact.lastName);
    await page.getByLabel('Email Address').fill(contact.email);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByText('Profile saved successfully').waitFor();
    await page.getByRole('link', { name: 'Saved answers', exact: true }).click();
    await page.getByRole('button', { name: 'Add Answer' }).click();
    await page.getByLabel('Question Patterns (one per line)').fill(skills.question);
    await page.getByLabel('Stored Answer').fill(skills.answer);
    await page.getByLabel('Auto-fill without requiring manual review').check();
    await page.getByRole('button', { name: 'Save Answer', exact: true }).click();
    await page.getByRole('button', { name: 'Edit ' + skills.question }).waitFor();

    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    const ask = page.getByLabel('Ask me before each answer');
    assert.equal(await ask.isChecked(), false, 'fill-then-review must stay the default until the rollout ends');
    await ask.check();
    await page.reload();
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Ask me before each answer').waitFor();
    await assert.doesNotReject(page.waitForFunction(() =>
      [...document.querySelectorAll('input[name="fill-mode"]')].some(radio => radio.checked && radio.closest('label').textContent.includes('Ask me'))));
    console.log('PASS settings: "Ask me before each answer" chosen in the Hub and kept across a reload.');
  } finally {
    await page.close();
  }
}

/** Runs `body` with `this` bound to the production panel's closed shadow root. */
async function inPanel(cdp, body, arg = null) {
  const { root: doc } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  const find = node => {
    if (node.attributes?.includes('odos-review-panel-host')) return node.shadowRoots?.[0]?.backendNodeId;
    for (const child of node.children || []) {
      const found = find(child);
      if (found) return found;
    }
  };
  const backendNodeId = find(doc);
  if (!backendNodeId) return null;
  const { object } = await cdp.send('DOM.resolveNode', { backendNodeId });
  try {
    const { result } = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId, arguments: [{ value: arg }], returnByValue: true, functionDeclaration: `function(arg) { ${body} }`
    });
    return result.value;
  } finally {
    await cdp.send('Runtime.releaseObject', { objectId: object.objectId });
  }
}

const readPanel = cdp => inPanel(cdp, `
  const card = this.querySelector('.proposal-card');
  const box = card?.querySelector('.card-line input:not([data-remember]), .card-line select, .card-line textarea');
  const focus = this.activeElement;
  return {
    card: card ? this.getElementById('review-heading').textContent.trim() : null,
    kind: card?.querySelector('.question-kind')?.textContent || '',
    value: box ? (box.multiple ? [...box.selectedOptions].map(o => o.value).join('; ') : box.value) : card?.querySelector('.card-value')?.textContent ?? null,
    buttons: card ? [...card.querySelectorAll('[data-card]')].map(b => b.textContent.trim()) : [],
    notice: card?.querySelector('.card-notice:not([hidden])')?.textContent || '',
    focus: focus ? (focus.dataset.card || focus.tagName.toLowerCase()) : null,
    status: card ? '' : this.querySelector('.page-status-msg')?.innerText || '',
    text: this.querySelector('.odos-panel')?.innerText || ''
  };`);

async function waitPanel(cdp, test, what) {
  const deadline = Date.now() + 15_000;
  let state;
  do {
    state = await readPanel(cdp);
    if (state && test(state)) return state;
    await pause(80);
  } while (Date.now() < deadline);
  throw new Error(`The panel did not show ${what}. It shows: ${JSON.stringify(state)}`);
}
const waitCard = (cdp, label) => waitPanel(cdp, s => s.card !== null && label.test(s.card), `a card for ${label}`);
const waitSummary = (cdp, status) => waitPanel(cdp, s => s.card === null && status.test(s.status), `a summary saying ${status}`);

/** A real click on something inside the panel: the pointer goes where the applicant's would. */
async function clickInPanel(page, cdp, selector) {
  const rect = await inPanel(cdp, `
    const el = this.querySelector(arg);
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    return r.width && r.height ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;`, selector);
  assert.ok(rect, `${selector} should be visible in the panel`);
  await page.mouse.click(rect.x, rect.y);
}

async function installEmployer(page) {
  await page.evaluate(() => {
    const get = name => document.querySelector(`[data-test="${name}"]`);
    const state = window.employer = { saves: [] };
    const form = get('submit').form;
    form.noValidate = true;
    form.addEventListener('submit', event => {
      event.preventDefault();
      state.saves.push({
        name: get('name').value, email: get('email').value, workshop: get('unknown').value,
        training: get('consent').getAttribute('aria-checked'), extra: [...get('extra').selectedOptions].map(o => o.value)
      });
    });
    const consent = get('consent');
    consent.style.cssText += ';display:inline-block;min-width:24px;min-height:24px';
    consent.addEventListener('click', () => consent.setAttribute('aria-checked', String(consent.getAttribute('aria-checked') !== 'true')));
  });
}
const saves = page => page.evaluate(() => window.employer.saves);

/** Starts a fill the way the toolbar does. The reply only comes when the step ends, so it is not awaited. */
async function startFill(worker, url) {
  await worker.evaluate(async url => {
    const [tab] = await chrome.tabs.query({ url });
    chrome.tabs.sendMessage(tab.id, { type: 'RUN_ODOS' }).catch(() => {});
  }, url);
}

async function open(context, n) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(jobUrl(n));
  await installEmployer(page);
  return { page, cdp: await context.newCDPSession(page), errors, url: jobUrl(n) };
}

async function singleCards(context, worker) {
  const { page, cdp, errors, url } = await open(context, 201);
  try {
    await startFill(worker, url);

    let card = await waitCard(cdp, /^First Name/);
    assert.equal(card.kind, 'Question 1 · Required');
    assert.equal(card.value, contact.firstName);
    assert.deepEqual(card.buttons, ['Approve', 'Skip']);
    assert.equal(card.focus, 'approve', 'a new card should put focus on Approve');
    assert.equal(await control(page, 'name').inputValue(), '', 'nothing is written before the card is answered');
    await clickInPanel(page, cdp, '[data-card="approve"]');

    card = await waitCard(cdp, /^Email/);
    assert.equal(card.kind, 'Question 2 · Required');
    assert.equal(await control(page, 'name').inputValue(), contact.firstName);
    assert.equal(await control(page, 'email').inputValue(), '');
    // Edit: change the proposal in the card, then Enter in the box approves the edited value.
    await clickInPanel(page, cdp, '.card-line input:not([data-remember])');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(editedEmail);
    await page.keyboard.press('Enter');

    card = await waitCard(cdp, /programming languages/);
    assert.equal(await control(page, 'email').inputValue(), editedEmail);
    assert.equal(card.value, skills.answer, 'the form\'s real choices are shown with the saved ones selected');
    assert.equal(card.focus, 'approve');
    // Enter on the focused Approve button.
    await page.keyboard.press('Enter');

    card = await waitCard(cdp, /Which workshop would you lead/);
    assert.deepEqual(await control(page, 'extra').evaluate(el => [...el.selectedOptions].map(o => o.value)), skills.committed);
    assert.equal(card.value, '', 'a question with no saved answer opens with an empty box');
    assert.deepEqual(card.buttons, ['Fill', 'Skip']);
    assert.equal(card.focus, 'textarea', 'an empty card puts focus in its box');
    await page.keyboard.type(workshop);
    await clickInPanel(page, cdp, '[data-card="approve"]');

    // Any further card (the training confirmation, say) is skipped with Esc.
    const skipped = [];
    let state = await waitPanel(cdp, s => (s.card !== null && !/workshop/.test(s.card)) || (s.card === null && s.status), 'the next card or the step summary');
    while (state.card !== null) {
      skipped.push(state.card);
      const asked = state.card;
      await page.keyboard.press('Escape');
      state = await waitPanel(cdp, s => (s.card !== null && s.card !== asked) || (s.card === null && s.status), 'the next card or the step summary');
    }
    assert.equal(await control(page, 'unknown').inputValue(), workshop);
    assert.equal(await control(page, 'consent').getAttribute('aria-checked'), 'false', 'a skipped question is left alone');
    assert.deepEqual(await saves(page), [], 'Odos must never submit a form');

    // The applicant finishes the form, rechecks, and submits.
    await control(page, 'consent').click();
    await clickInPanel(page, cdp, '#btn-continue');
    state = await waitPanel(cdp, s => s.card !== null || /submit when ready/i.test(s.status), 'a ready summary');
    assert.equal(state.card, null, `no question should be asked again after Recheck, got "${state.card}"`);
    await control(page, 'submit').click();
    assert.deepEqual(await saves(page), [{ name: contact.firstName, email: editedEmail, workshop, training: 'true', extra: skills.committed }]);
    assert.deepEqual(errors, []);
    console.log(`PASS interactive greenhouse: approve, edit, Enter and an empty card decided every answer (${skipped.length} further cards skipped); the applicant submitted.`);
  } finally {
    await page.close();
  }
}

async function hostilePageAndSubmit(context, worker) {
  const { page, cdp, errors, url } = await open(context, 202);
  try {
    // The page fires fabricated Enter, Esc and clicks at everything it can reach, in a loop.
    await page.evaluate(() => {
      window.storm = setInterval(() => {
        const host = document.getElementById('odos-review-panel-host');
        for (const target of [document, document.body, host, document.activeElement].filter(Boolean)) {
          for (const key of ['Enter', 'Escape']) {
            target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true }));
            target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, composed: true, cancelable: true }));
          }
        }
        if (host) {
          const r = host.getBoundingClientRect();
          for (let y = r.top + 10; y < r.bottom; y += 24) {
            const init = { bubbles: true, composed: true, cancelable: true, clientX: r.left + r.width / 2, clientY: y };
            for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) host.dispatchEvent(new MouseEvent(type, init));
          }
          host.click();
        }
        document.querySelector('[data-test="submit"]').click();
      }, 30);
    });
    await startFill(worker, url);
    let card = await waitCard(cdp, /^First Name/);
    await pause(2000);
    card = await readPanel(cdp);
    assert.match(card.card, /^First Name/, 'fabricated events must not answer the card');
    assert.equal(card.kind, 'Question 1 · Required');
    assert.equal(await control(page, 'name').inputValue(), '', 'a page firing synthetic Enter in a loop fills nothing');
    assert.deepEqual(await saves(page), [], 'a fabricated Submit is held while a card waits');

    // The applicant's own click still works in the middle of it.
    await clickInPanel(page, cdp, '[data-card="approve"]');
    card = await waitCard(cdp, /^Email/);
    assert.equal(await control(page, 'name').inputValue(), contact.firstName);
    await pause(600);
    assert.equal(await control(page, 'email').inputValue(), '');
    await page.evaluate(() => clearInterval(window.storm));
    console.log('PASS hostile page: a loop of fabricated keys, clicks and submits answered nothing; the real click did.');

    // The applicant presses the form's own Submit while the Email card waits.
    await control(page, 'submit').click();
    const summary = await waitSummary(cdp, /^Odos stopped asking because you pressed Submit\./);
    assert.deepEqual(await saves(page), [], 'the press is held: the step had not been checked');
    assert.equal(await control(page, 'email').inputValue(), '');
    assert.match(summary.text, /Email/);
    // Recheck asks the questions that never got their card.
    await clickInPanel(page, cdp, '#btn-continue');
    card = await waitCard(cdp, /^Email/);
    assert.equal(card.value, contact.email);
    await clickInPanel(page, cdp, '[data-card="approve"]');
    card = await waitCard(cdp, /programming languages/);
    assert.equal(await control(page, 'email').inputValue(), contact.email);
    // Esc skips the card that has focus and leaves its question alone.
    assert.equal(card.focus, 'approve');
    await page.keyboard.press('Escape');
    await waitCard(cdp, /Which workshop would you lead/);
    assert.deepEqual(await control(page, 'extra').evaluate(el => [...el.selectedOptions].map(o => o.value)), []);
    assert.deepEqual(errors, []);
    console.log('PASS submit while a card waits: held, explained in the summary, Recheck asked the remaining questions, and Esc skipped one.');
  } finally {
    await page.close();
  }
}

async function reloadMidStep(context, worker) {
  const { page, cdp, url } = await open(context, 203);
  try {
    await startFill(worker, url);
    await waitCard(cdp, /^First Name/);
    await clickInPanel(page, cdp, '[data-card="approve"]');
    await waitCard(cdp, /^Email/);

    await page.reload();
    await installEmployer(page);
    await pause(1500);
    assert.equal(await readPanel(cdp), null, 'a reload in the middle of a step ends the run: no panel comes back by itself');
    assert.equal(await control(page, 'email').inputValue(), '');
    // An employer's site keeps what was entered across a reload; this fixture is static, so the
    // test puts the approved answer back the way the site would.
    await control(page, 'name').fill(contact.firstName);

    await startFill(worker, url);
    const card = await waitCard(cdp, /^Email/);
    assert.equal(card.kind, 'Question 1 · Required', 'the answer already on the form is not asked about again');
    assert.equal(await control(page, 'name').inputValue(), contact.firstName);

    // Closing the panel stops the run; nothing further is written.
    await clickInPanel(page, cdp, '#btn-close-panel');
    await pause(800);
    assert.equal(await readPanel(cdp), null);
    assert.equal(await control(page, 'email').inputValue(), '');
    assert.deepEqual(await saves(page), []);
    console.log('PASS mid-step reload: the run ended, Fill again asked only the remaining questions, and closing the panel stopped it.');
  } finally {
    await page.close();
  }
}

const temp = await mkdtemp(path.join(tmpdir(), 'odos-interactive-'));
let browser;
try {
  const ext = path.join(temp, 'extension');
  await cp(path.join(root, 'extension/dist'), ext, { recursive: true });
  const fixture = await readFile(path.join(root, 'tests/fixtures/greenhouse/review.html'), 'utf8');
  browser = await chromium.launchPersistentContext(path.join(temp, 'profile'), {
    channel: 'chromium', headless: true, viewport: { width: 1440, height: 1024 },
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext,
      '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND']
  });
  await browser.route('**/*', route => {
    const request = route.request();
    if (request.url().startsWith('chrome-extension://')) return route.continue();
    return request.url().startsWith(jobUrl('')) && request.method() === 'GET' && request.isNavigationRequest() ?
      route.fulfill({ contentType: 'text/html', body: fixture }) : route.abort();
  });
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker', { timeout: 15_000 });
  await setUpApplicant(browser, worker);
  await singleCards(browser, worker);
  await hostilePageAndSubmit(browser, worker);
  await reloadMidStep(browser, worker);
} finally {
  await browser?.close();
  await rm(temp, { recursive: true, force: true });
}
