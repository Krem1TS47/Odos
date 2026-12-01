import { hostsEmbeddedAtsForm } from '../adapters';
import { isElementVisible } from '../../core/dom';
import { isSameJobUrl } from '../../core/dedupe';
import type { RunContinuation } from './messaging';

export function sameWorkdayApplication(run: RunContinuation, location: URL): boolean {
  if (run.adapterId !== 'workday' || !run.sourceUrl) return false;
  return isSameJobUrl(run.sourceUrl, location.href);
}

/**
 * Does this frame hold an application form worth filling? Every frame of the tab receives
 * RUN_ODOS; only frames that pass answer it. A careers page that embeds the ATS in an iframe,
 * or a page with a newsletter box and a search field, must not be "filled".
 */
export function looksLikeApplicationForm(doc: Document): boolean {
  const visibleMatch = (selector: string) => Array.from(doc.querySelectorAll(selector)).some(el => !el.closest('[inert]') && isElementVisible(el));
  if (visibleMatch('[data-automation-id="form-page"]') ||
      visibleMatch('[data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"]') &&
      visibleMatch('[data-automation-id^="formField-"], [data-automation-id="progressBarActiveStep"], [aria-current="step"]')) return true;
  if (hostsEmbeddedAtsForm(doc) && doc.querySelectorAll('input:not([type="hidden"]), select, textarea').length < 6) return false;
  const applications = doc.querySelectorAll('form#application_form,form#apply_form,form#application-form,form.application--form,.ashby-application-form-container');
  if (Array.from(applications).some(form => isElementVisible(form) && !form.closest('[inert]') &&
    form.querySelector('input:not([type="hidden"]),textarea,select,fieldset,[role="checkbox"],[role="group"],[data-field-path],label'))) return true;
  const visible = Array.from(
    doc.querySelectorAll<HTMLElement>('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="search"]), select, textarea, [role="combobox"]')
  ).filter(el => !el.closest('[inert],:disabled,[aria-disabled="true"]') && isElementVisible(el));
  if (visible.length === 2) {
    const [first, second] = visible;
    if (first.closest('form') !== second.closest('form')) return false;
    const scope = first.closest('form') || doc.body;
    const context = [scope.id, scope.getAttribute('action'), scope.getAttribute('aria-label'), scope.querySelector('legend,h1,h2,h3')?.textContent,
      scope.querySelector('button,input[type="submit"]')?.textContent].join(' ');
    if (/newsletter|subscribe|sign[ -]?(?:up|in)|log[ -]?in|contact us|job alerts?/i.test(context)) return false;
    return visible.some(el => el.matches('input[type="email"],[autocomplete="email"],input[name*="email" i]')) &&
      visible.some(el => /first.?name|given.?name|full.?name/i.test([el.id, el.getAttribute('name'), el.getAttribute('autocomplete'), el.getAttribute('aria-label'),
        el instanceof HTMLInputElement ? el.labels?.[0]?.textContent : ''].join(' ')));
  }
  if (visible.length < 3) return false;
  return Boolean(
    visible.some(el => el.matches('input[type="email"], input[name*="email" i], input[id*="email" i], input[autocomplete="email"], input[type="file"], input[name*="name" i], input[id*="first" i], [data-automation-id*="legalName"]') || el.closest('[data-automation-id^="formField-"]'))
  );
}
