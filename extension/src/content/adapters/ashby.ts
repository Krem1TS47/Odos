import { hasApplicationConfirmation } from './confirmation';
import { AtsAdapter, FormField } from './types';
import { SINGLE_PAGE_NAVIGATOR } from '../../core/navigation';
import { isElementVisible, resolveIdRefs } from '../../core/dom';
import { ownText } from '../../core/fieldMapper';
import { inventoryQuestions, MANUAL_NATIVE_INPUT } from './questionInventory';
import { collectControls, describeControl } from '../../core/controlClassifier';

import { Job } from '../../core/models';
import { detectPageCaptcha, CaptchaDetection } from '../captcha';

const FIELD = '[data-field-path], [data-field-entry-id], .ashby-application-form-field-entry';
const TITLE = '.ashby-application-form-question-title';
const CONTAINER = '.ashby-application-form-container';
const REQUIRED = TITLE + '[class^="_required_"],' + TITLE + '[class*=" _required_"]';
const EXCLUDED = 'nav, [role="navigation"], [role="toolbar"], [role="search"], .ashby-application-form-autofill-uploader, .ashby-application-form-autofill-input-root';
const SYSTEM = '[id^="_systemfield_"], [name^="_systemfield_"]';
const SYSTEM_LABELS: Record<string, string> = {
  _systemfield_name: 'Full name', _systemfield_email: 'Email', _systemfield_resume: 'Resume/CV', _systemfield_location: 'Location'
};

function visible(el: Element) {
  return !el.closest('[inert], [aria-disabled="true"], :disabled') && isElementVisible(el);
}

function isQuestionControl(el: HTMLElement): boolean {
  const group = el.closest(FIELD);
  if (el.closest(EXCLUDED + ',[inert],:disabled,[aria-disabled="true"]') || el.matches(MANUAL_NATIVE_INPUT)) return false;
  // The native file picker may be hidden behind the visible Ashby dropzone.
  if (!(el.matches('input[type="file"]') && group && visible(group)) && !visible(el)) return false;
  if (!el.matches('button[aria-haspopup],[role="button"][aria-haspopup],[aria-pressed],[data-option]')) return true;
  const associated = Boolean((el as HTMLButtonElement).labels?.length || resolveIdRefs(el, 'aria-labelledby', el.ownerDocument)
    .some(label => label.matches('label,legend,' + TITLE)));
  const question = group || el.closest('fieldset,[role="radiogroup"],[role="group"][aria-labelledby]');
  if (!question && !associated) return false;
  if (el.matches('[aria-haspopup="menu"],[aria-haspopup="true"]') && !associated) {
    // A menu next to an answer can contain help or editing actions. Only a choice
    // popup, or an explicitly labelled trigger, establishes that this is the answer.
    const popup = resolveIdRefs(el, 'aria-controls', el.ownerDocument)[0];
    return !!popup && (popup.matches('[role="listbox"]') || !!popup.querySelector('[role="option"],[role="menuitemradio"],[role="menuitemcheckbox"]'));
  }
  return true;
}

export class AshbyAdapter implements AtsAdapter {
  id = 'ashby';
  name = 'Ashby';
  /** Ashby's application tab is one page. */
  readonly navigation = SINGLE_PAGE_NAVIGATOR;

  matches(url: URL, doc: Document): boolean {
    const isDomain = /(^|\.)jobs\.ashbyhq\.com$/i.test(url.hostname);
    if (isDomain) return true;

    // Check for query parameters used by Ashby
    if (url.searchParams.has('ashby_jid')) return true;

    // Check for Ashby markers on custom domains (never select by hashed classes!)
    const hasAshbyMarker =
      doc.querySelector('#ashby_embed, .ashby-application-form-container, [data-field-entry-id][data-field-path]') !== null ||
      doc.querySelector('[id^="_systemfield_"]') !== null ||
      doc.querySelector('input[name^="_systemfield_"]') !== null ||
      doc.querySelector('script[src*="jobs.ashbyhq.com"]') !== null;

    return hasAshbyMarker;
  }

  extractJob(doc: Document, url: URL): Partial<Job> {
    // 1. Company
    let company = '';
    const companyEl = doc.querySelector(
      'header img[alt], [data-qa="company-name"], a[href^="/"] h2'
    );
    if (companyEl instanceof HTMLImageElement && companyEl.alt) {
      company = companyEl.alt.replace(/ logo$/i, '').trim();
    } else if (companyEl?.textContent) {
      company = companyEl.textContent.trim();
    }

    if (!company) {
      // Ashby URLs: /<company>/<uuid> or /<company>/<uuid>/application
      const pathParts = url.pathname.split('/').filter(Boolean);
      if (pathParts.length >= 1) {
        const raw = pathParts[0].replace(/[-_]/g, ' ');
        company = raw.charAt(0).toUpperCase() + raw.slice(1);
      }
    }

    // 2. Title
    let title = '';
    const titleEl = doc.querySelector('h1, header h1, [data-qa="job-title"]');
    if (titleEl?.textContent) {
      title = titleEl.textContent.trim();
    } else {
      const rawTitle = doc.title || '';
      const match = rawTitle.match(/^(.*?)\s+(?:at|@|-|–|—)\s+(.*?)$/i);
      if (match) {
        title = match[1].trim();
        if (!company) company = match[2].trim();
      } else {
        title = rawTitle.split(/[-|–—:]/)[0].trim();
      }
    }

    // 3. Location
    let location = '';
    const locationEl = doc.querySelector(
      '[data-qa="job-location"], header p, header div > span'
    );
    if (locationEl?.textContent) {
      const text = locationEl.textContent.trim();
      if (!text.toLowerCase().includes('apply')) {
        location = text;
      }
    }

    // 4. Description
    let descriptionText = '';
    const descEl = doc.querySelector(
      '[data-qa="job-description"], main section, #job-description'
    );
    if (descEl?.textContent) {
      descriptionText = descEl.textContent.trim();
    }

    return {
      company: company || 'Unknown Company',
      title: title || 'Job Application',
      location,
      url: url.href,
      descriptionText
    };
  }

  applicationRoot(doc: Document): Element | null {
    // Hosted Ashby has two separate application sections in one tab, with no <form>.
    const panel = Array.from(doc.querySelectorAll('[role="tabpanel"][aria-labelledby~="job-application-form"], [role="tabpanel"]#form')).find(visible);
    if (panel) return panel;
    const marker = Array.from(doc.querySelectorAll(CONTAINER + ', ' + FIELD + ', ' + SYSTEM)).find(visible);
    if (marker) return marker.closest('form, [role="tabpanel"], #ashby_embed') ||
      marker.closest('main') || marker.closest(CONTAINER) || marker.parentElement;
    return Array.from(doc.forms).find(form => visible(form) && (
      /application/i.test(form.getAttribute('aria-label') || form.id || form.getAttribute('action') || '') ||
      Array.from(form.querySelectorAll('button,input[type="submit"]')).some(b => /^submit application$/i.test((b.textContent || (b as HTMLInputElement).value || '').trim()))
    )) || null;
  }

  discoverFields(doc: Document): FormField[] {
    const root = this.applicationRoot(doc);
    if (!root) return [];
    const containers = Array.from(root.querySelectorAll(CONTAINER)).filter(visible);
    const fields: FormField[] = [];
    for (const region of containers.length ? containers : [root]) {
      const found = collectControls(region, doc, { includeElement: isQuestionControl }).map((c, index) => {
        const group = c.element.closest(FIELD);
        const path = group?.getAttribute('data-field-path');
        const prompt = group?.querySelector(TITLE) ?? group?.querySelector(':scope > label, :scope > legend');
        const field = describeControl(c, index, doc, {
          idPrefix: 'ashby_field',
          labelExtras: { idSuffixes: ['-label'] },
          identify: () => path ? { id: path, name: path } : {},
          finalizeLabel: label => {
            const question = ownText(prompt).replace(/\s*\*\s*$/, '').trim() || label;
            const key = path || c.element.getAttribute('name') || c.element.id;
            return (!question || question === key) ? SYSTEM_LABELS[key] || question : question;
          },
          isRequired: () => Boolean(group && (group.matches('[aria-required="true"]') ||
            group.querySelector(REQUIRED + ', [aria-required="true"]') || prompt?.textContent?.includes('*')))
        });
        field.isCustomQuestion = !field.id.startsWith('_systemfield_') && !field.name.startsWith('_systemfield_');
        return field;
      });
      const manual = inventoryQuestions(region, found, { groups: FIELD, prompts: TITLE, required: REQUIRED });
      for (const question of manual) {
        const path = question.element.closest(FIELD)?.getAttribute('data-field-path');
        if (path) question.name = path;
      }
      fields.push(...found, ...manual.filter(f => !f.element.closest(EXCLUDED)));
    }
    return fields;
  }

  confirmationDetected(url: URL, doc: Document): boolean {
    return hasApplicationConfirmation(url, doc);
  }

  detectCaptcha(doc: Document): CaptchaDetection {
    return detectPageCaptcha(doc);
  }
}
