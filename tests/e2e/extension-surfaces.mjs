import assert from 'node:assert/strict';

async function controllerPage(context, worker) {
  // Chromium does not expose the action window as a Playwright Page. An ordinary
  // extension document can inspect the real action window using chrome.extension.getViews.
  const controller = await context.newPage();
  try {
    await controller.goto(new URL('dashboard.html', worker.url()).href);
    return controller;
  } catch (error) {
    await controller.close();
    throw error;
  }
}

async function showToolbar(controller, worker, jobPage) {
  await controller.evaluate(() => {
    for (const popup of chrome.extension.getViews({ type: 'popup' })) popup.close();
  });
  await jobPage.bringToFront();
  await worker.evaluate(async url => {
    const [tab] = await chrome.tabs.query({ url });
    if (!tab) throw new Error('Fixture job tab is missing');
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.action.openPopup({ windowId: tab.windowId });
  }, jobPage.url());
}

async function clickToolbarAction(controller, label, record) {
  let result;
  try {
    // A storage update can briefly disable or replace the button. Read and activate the
    // same enabled node in one call, as the browser would for an applicant's click.
    result = await controller.waitForFunction(expected => {
      const popup = chrome.extension.getViews({ type: 'popup' })[0];
      const doc = popup?.document;
      const action = doc?.querySelector('.popup-primary');
      if (action?.textContent.trim() !== expected || action.disabled) return false;
      const state = {
        status: doc.querySelector('.popup-state').textContent.trim(),
        href: action.href,
        offersFill: Boolean(doc.querySelector('button.popup-primary')),
        width: doc.documentElement.scrollWidth,
        viewport: doc.documentElement.clientWidth
      };
      action.click();
      return state;
    }, label, { timeout: 12_000, polling: 100 });
  } catch (error) {
    const visible = await controller.evaluate(() =>
      chrome.extension.getViews({ type: 'popup' })[0]?.document.body?.innerText || 'No Chrome popup window');
    throw new Error('Toolbar action "' + label + '" was unavailable. ' + visible, { cause: error });
  }
  const state = await result.jsonValue();
  await result.dispose();
  assert.ok(state.viewport >= 350 && state.viewport <= 360, 'actual toolbar width should be 356px, got ' + state.viewport);
  assert.ok(state.width <= state.viewport + 1, 'popup should fit inside the toolbar window');
  if (record) {
    assert.match(state.status, /already submitted/i);
    assert.equal(state.offersFill, false, 'submitted jobs must not offer autofill');
    const link = new URL(state.href);
    assert.equal(link.pathname, '/dashboard.html');
    assert.equal(link.hash, '#applications');
    assert.equal(link.searchParams.get(record.key), record.id);
  } else {
    assert.equal(state.status, 'Application form found');
  }
}

/** Start from the actual action popup on an active employer tab. */
export async function startFromToolbar(context, worker, jobPage) {
  const controller = await controllerPage(context, worker);
  const messages = [];
  const onError = err => messages.push(err.message);
  const onConsole = msg => {
    if (['error', 'warning'].includes(msg.type())) messages.push(msg.text().slice(0, 200));
  };
  jobPage.on('pageerror', onError);
  jobPage.on('console', onConsole);
  try {
    await showToolbar(controller, worker, jobPage);
    await clickToolbarAction(controller, 'Fill application');
    try {
      await jobPage.locator('#odos-review-panel-host').waitFor({ state: 'attached', timeout: 30_000 });
    } catch (error) {
      const popup = await controller.evaluate(() =>
        chrome.extension.getViews({ type: 'popup' })[0]?.document.body.innerText || '(popup closed)');
      const active = await worker.evaluate(async () => (await chrome.tabs.query({ active: true })).map(tab => tab.url));
      throw new Error('Fill did not open the panel. Popup: ' + popup + '. Active tabs: ' +
        JSON.stringify(active) + '. Page errors: ' + JSON.stringify(messages.slice(-5)), { cause: error });
    }
  } finally {
    jobPage.off('pageerror', onError);
    jobPage.off('console', onConsole);
    await controller.evaluate(() => chrome.extension.getViews({ type: 'popup' })[0]?.close());
    await controller.close();
  }
}

async function verifyDashboardHandoff(context, worker, controller, jobPage, key, id) {
  await showToolbar(controller, worker, jobPage);
  const [dashboard] = await Promise.all([
    context.waitForEvent('page', { timeout: 15_000 }),
    clickToolbarAction(controller, 'View application', { key, id })
  ]);
  try {
    await dashboard.waitForURL(url => url.pathname === '/dashboard.html' && url.searchParams.get(key) === id);
    const kind = key === 'applicationId' ? 'application' : 'audit';
    const expanded = dashboard.locator('tr.history-row.is-open');
    await expanded.waitFor({ state: 'visible' });
    assert.equal(await expanded.getAttribute('data-' + kind + '-id'), id);
    assert.equal(await expanded.locator('.record-name').getAttribute('aria-expanded'), 'true');
    assert.equal(await dashboard.locator('tr.history-detail:visible').count(), 1);
  } finally {
    await dashboard.close();
  }
}

/** Verify the user's tracked submission and a manual entry with identical company/role. */
export async function verifySubmittedLinks(context, worker, jobPage, applicationId) {
  const controller = await controllerPage(context, worker);
  const manualPage = await context.newPage();
  const manualUrl = 'https://job-boards.greenhouse.io/odosfixture/jobs/manual-' + encodeURIComponent(applicationId);
  try {
    const auditId = await controller.evaluate(async ({ url, manualUrl, applicationId }) => {
      const request = async (type, payload) => {
        const response = await chrome.runtime.sendMessage({ type, payload });
        if (!response?.success) throw new Error(response?.error || type + ' failed');
        return response.data;
      };
      const tracked = await request('CHECK_DUPLICATE_APPLICATION', { url });
      if (tracked.application?.id !== applicationId) throw new Error('Tracked fixture is not marked submitted.');
      const { title, company } = tracked.job;

      // Another dated submission has exactly the same role and employer but a distinct ID and URL.
      const decoy = await request('LOG_PREFILLED_APPLICATION', { title, company, url: manualUrl + '-other' });
      if (decoy.alreadyApplied) throw new Error('Decoy should be a distinct application');
      await request('LOG_SUBMISSION', { applicationId: decoy.application.id, submittedAnswers: {} });
      const { audit } = await request('RECORD_APPLICATION_AUDIT', { title, company, url: manualUrl, source: 'manual' });
      if (audit.applicationId) throw new Error('Manual fixture unexpectedly linked to a tracked application');
      return audit.id;
    }, { url: jobPage.url(), manualUrl, applicationId });

    await verifyDashboardHandoff(context, worker, controller, jobPage, 'applicationId', applicationId);

    // This local interception is more specific than the suite's network-deny route.
    await manualPage.route(manualUrl, route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><html lang="en"><title>Application</title><form id="application_form"><label>Name<input name="first_name"></label><label>Email<input type="email"></label></form></html>'
    }));
    await manualPage.goto(manualUrl);
    await verifyDashboardHandoff(context, worker, controller, manualPage, 'auditId', auditId);
    console.log('PASS real toolbar opened the exact tracked submission and the same-title manually recorded link.');
  } finally {
    await controller.close();
    await manualPage.close();
    await jobPage.bringToFront();
  }
}
