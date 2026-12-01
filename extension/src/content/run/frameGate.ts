import { hostsEmbeddedAtsForm } from '../adapters';
import type { RunContinuation } from './messaging';

export function sameWorkdayApplication(run: RunContinuation, location: URL): boolean {
  if (run.adapterId !== 'workday' || !run.sourceUrl) return false;
  const from = new URL(run.sourceUrl);
  const jobPath = (url: URL) => url.pathname.split(/\/apply(?:\/|$)/i)[0].replace(/\/$/, '');
  return from.origin === location.origin && jobPath(from) === jobPath(location);
}

/**
 * Does this frame hold an application form worth filling? Every frame of the tab receives
 * RUN_ODOS; only frames that pass answer it. A careers page that embeds the ATS in an iframe,
 * or a page with a newsletter box and a search field, must not be "filled".
 */
export function looksLikeApplicationForm(doc: Document): boolean {
  if (doc.querySelector('[data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"]') &&
      doc.querySelector('[data-automation-id="form-page"], [data-automation-id^="formField-"], [data-automation-id="progressBarActiveStep"], [aria-current="step"]')) return true;
  if (hostsEmbeddedAtsForm(doc) && doc.querySelectorAll('input:not([type="hidden"]), select, textarea').length < 6) return false;
  const visible = Array.from(
    doc.querySelectorAll<HTMLElement>('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="search"]), select, textarea, [role="combobox"]')
  );
  if (visible.length < 3) return false;
  return Boolean(
    doc.querySelector(
      'input[type="email"], input[name*="email" i], input[id*="email" i], input[autocomplete="email"], input[type="file"], input[name*="name" i], input[id*="first" i], [data-automation-id*="legalName"], [data-automation-id^="formField-"]'
    )
  );
}
