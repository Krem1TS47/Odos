/** Helpers for driving the production review panel (a closed shadow root) from Playwright. */
import assert from 'node:assert/strict';

export const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Runs `body` with `this` bound to the production panel's closed shadow root. */
export async function inPanel(cdp, body, arg = null) {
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

export const readPanel = cdp => inPanel(cdp, `
  const card = this.querySelector('.proposal-card');
  // Read mode shows the answer as text; the editor is there after Edit, or when Odos had no answer.
  const box = card?.querySelector('.card-line input, .card-line select, .card-line textarea');
  const shown = el => el ? (el.classList.contains('card-empty') ? '' : el.textContent) : null;
  const focus = this.activeElement;
  return {
    card: card ? this.getElementById('review-heading').textContent.trim() : null,
    lines: card ? [...card.querySelectorAll('.card-line')].map(line => [
      line.querySelector('.field-title').textContent.trim(),
      line.querySelector('input, select, textarea')?.value ?? shown(line.querySelector('.card-value')) ?? ''
    ]) : [],
    bubble: this.querySelector('.odos-bubble')?.textContent ?? null,
    character: this.querySelector('.odos-character')?.dataset.state ?? null,
    kind: card?.querySelector('.question-kind')?.textContent || '',
    mode: card?.dataset.mode ?? null,
    value: box ? (box.multiple ? [...box.selectedOptions].map(o => o.value).join('; ') : box.value) : shown(card?.querySelector('.card-value')),
    buttons: card ? [...card.querySelectorAll('[data-card]')].map(b => b.textContent.trim()) : [],
    notice: card?.querySelector('.card-notice:not([hidden])')?.textContent || '',
    focus: focus ? (focus.dataset.card || focus.tagName.toLowerCase()) : null,
    status: card ? '' : this.querySelector('.page-status-msg')?.innerText || '',
    text: this.querySelector('.odos-panel')?.innerText || ''
  };`);

export async function waitPanel(cdp, test, what) {
  const deadline = Date.now() + 15_000;
  let state;
  do {
    state = await readPanel(cdp);
    if (state && test(state)) return state;
    await pause(80);
  } while (Date.now() < deadline);
  throw new Error(`The panel did not show ${what}. It shows: ${JSON.stringify(state)}`);
}
export const waitCard = (cdp, label) => waitPanel(cdp, s => s.card !== null && label.test(s.card), `a card for ${label}`);
export const waitSummary = (cdp, status) => waitPanel(cdp, s => s.card === null && status.test(s.status), `a summary saying ${status}`);

/** A real click on something inside the panel: the pointer goes where the applicant's would. */
export async function clickInPanel(page, cdp, selector) {
  const rect = await inPanel(cdp, `
    const el = this.querySelector(arg);
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    return r.width && r.height ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;`, selector);
  assert.ok(rect, `${selector} should be visible in the panel`);
  await page.mouse.click(rect.x, rect.y);
}

/** Starts a fill the way the toolbar does. The reply only comes when the step ends, so it is not awaited. */
export async function startFill(worker, url) {
  await worker.evaluate(async url => {
    const [tab] = await chrome.tabs.query({ url });
    chrome.tabs.sendMessage(tab.id, { type: 'RUN_ODOS' }).catch(() => {});
  }, url);
}
