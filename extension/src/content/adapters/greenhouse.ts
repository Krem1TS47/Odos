import { hasApplicationConfirmation } from './confirmation';
import { AtsAdapter, FormField } from './types';
import { SINGLE_PAGE_NAVIGATOR } from '../../core/navigation';
import { collectControls, describeControl } from '../../core/controlClassifier';
import { isElementVisible, resolveIdRefs } from '../../core/dom';
import { ownText } from '../../core/fieldMapper';
import { inventoryQuestions, MANUAL_NATIVE_INPUT } from './questionInventory';
import { Job } from '../../core/models';
import { detectPageCaptcha, CaptchaDetection } from '../captcha';

const GROUPS = '.field-wrapper,.field,.form-group,fieldset,[role="radiogroup"],[role="group"][aria-labelledby],[role="group"][aria-label]';
const PROMPTS = 'legend,.upload-label,label,.label';
const REQUIRED = '.asterisk,.required,[aria-required="true"],[required]';

function questionRequired(el: HTMLElement): boolean {
  const group = el.closest(GROUPS);
  if (!group) return false;
  if (group.matches(REQUIRED)) return true;
  if (el.matches('[aria-required="false"]')) return false;
  // A fieldset can contain independent inputs (the phone country and number). Prefer
  // the input's own label when available so a sibling's validation never leaks over.
  const labels = el instanceof HTMLInputElement || el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement || el instanceof HTMLButtonElement ? Array.from(el.labels || []) : [];
  if (labels.length) return labels.some(label => ownText(label).includes('*'));
  return Boolean(group.querySelector(REQUIRED));
}

export class GreenhouseAdapter implements AtsAdapter {
  id = 'greenhouse';
  name = 'Greenhouse';
  /** Greenhouse applications are one page. */
  readonly navigation = SINGLE_PAGE_NAVIGATOR;

  matches(url: URL, doc: Document): boolean {
    const isDomain = /^(?:job-)?boards(?:\.eu)?\.greenhouse\.io$/i.test(url.hostname);

    if (isDomain) return true;

    // Check for query parameters used by Greenhouse on custom domains
    if (url.searchParams.has('gh_jid') || url.searchParams.has('gh_src')) {
      return true;
    }

    // Check for embedded Greenhouse forms or iframes on employer custom domains
    // Only markers of a Greenhouse form IN THIS document. An embed iframe/script means the form
    // lives in a child frame, which runs its own copy of Odos. form#application-form is Lever's.
    const hasGreenhouseForm =
      doc.querySelector('form.application--form') !== null ||
      doc.querySelector('form#application_form') !== null ||
      doc.querySelector('form#apply_form') !== null ||
      doc.querySelector('input[name^="job_application["]') !== null ||
      doc.querySelector('[id^="question_"][name*="answers"]') !== null;

    return hasGreenhouseForm;
  }

  applicationRoot(doc: Document): Element | null {
    const visible = (el: Element) => !el.closest('[inert]') && isElementVisible(el);
    const form = Array.from(doc.querySelectorAll('form#application_form,form#application-form,form.application--form,form#apply_form,form#application'))
      .find(visible);
    if (form) return form;
    const marker = Array.from(doc.querySelectorAll('.application--questions,input[name^="job_application["],[id^="question_"][name*="answers"]')).find(visible);
    return marker?.closest('form') || (marker?.matches('.application--questions') ? marker : null);
  }

  extractJob(doc: Document, url: URL): Partial<Job> {
    // 1. Company
    let company = '';
    const companyEl = doc.querySelector('.company-name, #header .company-name, .job-company');
    if (companyEl?.textContent) {
      company = companyEl.textContent.trim().replace(/^at\s+/i, '').trim();
    } else {
      // Check document title "Role at Company"
      const titleMatch = (doc.title || '').match(/\s+(?:at|@)\s+([^–—|-]+)$/i);
      if (titleMatch) {
        company = titleMatch[1].trim();
      } else {
        // Fallback from URL path: /<company-token>/jobs/...
        const pathParts = url.pathname.split('/').filter(Boolean);
        if (pathParts.length >= 1 && pathParts[0] !== 'jobs') {
          const raw = pathParts[0].replace(/[-_]/g, ' ');
          company = raw.charAt(0).toUpperCase() + raw.slice(1);
        }
      }
    }

    // 2. Title
    let title = '';
    const titleEl = doc.querySelector('.app-title, #header h1, h1.job-title, h1.section-header, h1');
    if (titleEl?.textContent) {
      title = titleEl.textContent.trim();
    } else {
      // Fallback to page title (e.g. "Software Engineer at Acme")
      const rawTitle = doc.title || '';
      const match = rawTitle.match(/^(.*?)\s+(?:at|@)\s+(.*?)(?:\s*[-|–—:]\s*.*)?$/i);
      if (match) {
        title = match[1].trim();
      } else {
        title = rawTitle.split(/[-|–—:]/)[0].trim();
      }
    }

    // 3. Location
    let location = '';
    const locationEl = doc.querySelector(
      '.job__location, .location, #header .location, .job-location'
    );
    if (locationEl?.textContent) {
      location = locationEl.textContent.trim();
    }

    // 4. Job description
    let descriptionText = '';
    const descEl = doc.querySelector(
      '#job-description, .job-description, #content .job-description, .job-description--content'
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

  discoverFields(doc: Document): FormField[] {
    const form = this.applicationRoot(doc);
    if (!form) return [];

    const controls = collectControls(form, doc, { includeElement: el => {
      if (el.closest('[inert],:disabled,[aria-disabled="true"]') || el.matches('input[type="password"],' + MANUAL_NATIVE_INPUT)) return false;
      // A real upload may be visually hidden behind an Attach button inside a visible question.
      return isElementVisible(el.matches('input[type="file"]') ? el.closest(GROUPS) || el.parentElement : el);
    } });
    const fields = controls.map((control, index) => {
      const field = describeControl(control, index, doc, {
        idPrefix: 'field',
        labelExtras: {
          idSuffixes: ['-label'],
          containerSelectors: ['.field-wrapper', '.field', '.form-group', '.input-container', '.select__container']
        },
        finalizeLabel: (label, c) => {
          const upload = c.type === 'file' ? c.element.closest('[role="group"][aria-labelledby]') : null;
          if (!upload) return label;
          return resolveIdRefs(upload, 'aria-labelledby', doc).map(ownText).filter(Boolean).join(' ') || label;
        },
        isRequired: c => questionRequired(c.element)
      });
      field.isCustomQuestion = field.id.startsWith('question_') || field.name.includes('answers');
      return field;
    });
    const manual = inventoryQuestions(form, fields, { groups: GROUPS, prompts: PROMPTS, required: REQUIRED });
    for (const field of manual) field.required ||= questionRequired(field.element);
    return fields.concat(manual).sort((a, b) =>
      a.element === b.element ? 0 : a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }

  confirmationDetected(url: URL, doc: Document): boolean {
    return hasApplicationConfirmation(url, doc, '#application_confirmation, .application-confirmation');
  }

  detectCaptcha(doc: Document): CaptchaDetection {
    return detectPageCaptcha(doc);
  }
}
