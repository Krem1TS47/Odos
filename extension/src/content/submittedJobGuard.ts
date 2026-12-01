import { isSameJobUrl } from '../core/dedupe';
import { SUBMISSION_RETENTION_MS, SUBMISSION_REVISION_KEY } from '../core/submissionRetention';
import { getSubmissionMarker, openSubmittedApplication } from './run/messaging';

const CONTROL = 'a[href],button,input[type="submit"],input[type="image"],input[type="button"],[role="button"],[role="link"]';
const ATS_APPLY = '[data-automation-id="adventureButton"],[data-automation-id="jobPostingApplyButton"],[data-automation-id="applyButton"],[data-qa="btn-apply"]';
const APPLY = /^(?:apply(?: now| today| manually| here| for (?:this |the )?(?:job|position|role))?|start (?:your |an? )?application|autofill with resume|use my last application)$/i;
const FINAL = /^(?:(?:submit|send|complete)(?: my| your| this)? application|apply now)$/i;

function hasLabel(el: Element, pattern: RegExp): boolean {
  const value = el instanceof HTMLInputElement ? el.value : el.textContent;
  return [el.getAttribute('aria-label'), value].some(text => pattern.test((text || '').replace(/\s+/g, ' ').trim()));
}

function applicationForm(form: HTMLFormElement): boolean {
  if ([form.id, form.name].some(name => /^(?:(?:job|candidate)[-_]?)?(?:apply|application)(?:[-_]?form)?$/i.test(name))) return true;
  const action = form.getAttribute('action');
  if (action && /\/(?:apply|applications?)(?:[/?#]|$)/i.test(action)) return true;
  if (form.closest('[data-automation-id="form-page"]') ||
      form.querySelector('[data-automation-id^="formField-"],input[type="file"][name*="resume" i],input[type="file"][name*="cv" i]')) return true;
  return Array.from(form.querySelectorAll(CONTROL)).some(el => hasLabel(el, FINAL));
}

function linksToOtherPosting(link: HTMLAnchorElement): boolean {
  if (!/^https?:$/.test(link.protocol)) return false;
  const depth = link.pathname.split('/').filter(Boolean).length;
  const postingLink = /\/(?:jobs?|positions?|postings?|details|j)\/[^/]+/i.test(link.pathname) ||
    (/\/(?:apply|application)\/?$/i.test(link.pathname) && depth >= 3) ||
    (/^(?:jobs\.(?:eu\.)?lever\.co|jobs\.ashbyhq\.com)$/i.test(link.hostname) && depth >= 2) ||
    /[?&](?:job_?id|gh_jid|requisition_?id)=/i.test(link.search + link.hash) ||
    /^#!?\/(?:.*\/)?(?:jobs?|positions?|postings?|vacancies)\/[^/]+/i.test(link.hash);
  return postingLink && !isSameJobUrl(link.href, location.href);
}

function applicationAction(el: Element): boolean {
  if (el.matches(ATS_APPLY) || hasLabel(el, APPLY) || hasLabel(el, FINAL)) {
    if (el.closest('[role="search"]')) return false;
    return !(el instanceof HTMLAnchorElement && linksToOtherPosting(el));
  }
  if (!hasLabel(el, /^submit$/i) && !el.matches('input[type="image"],input[type="submit"]:not([value])')) return false;
  const form = el instanceof HTMLButtonElement || el instanceof HTMLInputElement ? el.form : el.closest('form');
  return Boolean((form && applicationForm(form)) || el.closest('[data-automation-id="form-page"]') ||
    el.matches('[data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"]'));
}

/** The marker and event guards share one lookup for the posting currently on screen. */
export function installSubmittedJobGuard(lookup = getSubmissionMarker, onBlocked?: () => void): () => void {
  let url = '';
  let generation = 0;
  let pending = false;
  let expires = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let marker: HTMLElement | undefined;
  let renderQueued = false;
  const marked = new Map<Element, string | null>();

  function showMarker(text: string, hasRecord = false) {
    if (!marker) {
      marker = document.createElement('div');
      marker.id = 'odos-submitted-marker';
      marker.setAttribute('role', 'status');
      marker.style.cssText = 'all:initial;position:fixed;inset:auto auto 16px 16px;z-index:2147483647;display:flex;align-items:center;gap:8px;padding:4px 10px;border:1px solid #c9d9d1;border-radius:10px;background:#fff;color:#176452;font:600 12px/1.5 system-ui,sans-serif;box-shadow:0 2px 8px #30233718';
      const label = document.createElement('span');
      const view = document.createElement('button');
      view.type = 'button';
      view.textContent = 'View application';
      view.style.cssText = 'all:revert;cursor:pointer;border:0;background:transparent;padding:4px 2px;color:#653a6a;font:inherit;text-decoration:underline;text-underline-offset:3px';
      view.addEventListener('click', async event => {
        if (!event.isTrusted || url !== location.href || expires <= Date.now()) return;
        try { await openSubmittedApplication(); }
        catch { label.textContent = 'Could not open application. Try again.'; }
      });
      marker.append(label, view);
    }
    const label = marker.firstElementChild!;
    if (label.textContent !== text) label.textContent = text;
    (marker.lastElementChild as HTMLButtonElement).hidden = !hasRecord;
    if (!marker.isConnected) document.body?.appendChild(marker);
  }

  function render() {
    renderQueued = false;
    const active = expires > Date.now();
    if (!active || document.getElementById('odos-review-panel-host')?.hasAttribute('data-odos-receipt')) marker?.remove();
    else if (document.body && marker && !marker.isConnected) document.body.appendChild(marker);
    const actions = new Set(active ? Array.from(document.querySelectorAll(CONTROL)).filter(applicationAction) : []);
    for (const [el, prior] of marked) {
      if (actions.has(el)) continue;
      if (el.getAttribute('aria-disabled') === 'true') {
        if (prior === null) el.removeAttribute('aria-disabled');
        else el.setAttribute('aria-disabled', prior);
      }
      marked.delete(el);
    }
    for (const el of actions) {
      if (!marked.has(el)) marked.set(el, el.getAttribute('aria-disabled'));
      if (el.getAttribute('aria-disabled') !== 'true') el.setAttribute('aria-disabled', 'true');
    }
  }

  async function refresh() {
    const request = ++generation;
    const nextUrl = location.href;
    if (url !== nextUrl) {
      expires = 0;
      render();
    }
    url = nextUrl;
    pending = true;
    let at: string | null;
    try {
      at = await lookup(nextUrl);
    } catch {
      if (request === generation) { pending = false; render(); }
      return;
    }
    if (request !== generation || url !== location.href) return;
    pending = false;
    const end = at ? Date.parse(at) + SUBMISSION_RETENTION_MS : 0;
    clearTimeout(timer);
    expires = end;
    if (at && end > Date.now()) {
      showMarker('✓ Already submitted · ' + new Date(at).toLocaleDateString(), true);
      onBlocked?.();
      // Browsers limit a single timer to about 24 days.
      timer = setTimeout(() => void refresh(), Math.min(end - Date.now(), 2_147_000_000));
    }
    render();
  }

  function routeChanged() {
    if (url !== location.href) void refresh();
  }
  function onMutation() {
    routeChanged();
    if (expires > Date.now() && !renderQueued) {
      renderQueued = true;
      requestAnimationFrame(render);
    }
  }
  function intercept(event: Event) {
    routeChanged();
    if (!pending && expires <= Date.now()) return;
    if (event instanceof KeyboardEvent && !['Enter', ' '].includes(event.key)) return;
    const path = event.composedPath();
    const el = event instanceof SubmitEvent ? event.submitter :
      path.find((node): node is Element => node instanceof Element && node.matches(CONTROL));
    const form = event.type === 'submit' && event.target instanceof HTMLFormElement ? event.target : null;
    if (!(el && applicationAction(el)) && !(form && applicationForm(form))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (pending && expires <= Date.now()) showMarker('Checking submission history…');
  }
  const storageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && changes[SUBMISSION_REVISION_KEY]) void refresh();
  };
  const onFocus = () => { if (document.visibilityState !== 'hidden') void refresh(); };
  const observer = new MutationObserver(onMutation);
  observer.observe(document, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href', 'aria-label', 'type', 'data-odos-receipt'] });
  const events = ['click', 'auxclick', 'submit', 'keydown'];
  for (const type of events) window.addEventListener(type, intercept, true);
  window.addEventListener('popstate', routeChanged);
  window.addEventListener('hashchange', routeChanged);
  window.addEventListener('pageshow', onFocus);
  document.addEventListener('visibilitychange', onFocus);
  chrome.storage.onChanged?.addListener(storageChanged);
  void refresh();
  return () => {
    generation++;
    clearTimeout(timer);
    observer.disconnect();
    chrome.storage.onChanged?.removeListener(storageChanged);
    for (const type of events) window.removeEventListener(type, intercept, true);
    window.removeEventListener('popstate', routeChanged);
    window.removeEventListener('hashchange', routeChanged);
    window.removeEventListener('pageshow', onFocus);
    document.removeEventListener('visibilitychange', onFocus);
    expires = 0;
    render();
  };
}
