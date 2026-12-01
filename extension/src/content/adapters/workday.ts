import { hasApplicationConfirmation } from './confirmation';
import { inventoryWorkdayQuestions } from './workdayQuestions';
import { MANUAL_NATIVE_INPUT } from './questionInventory';
import { AtsAdapter, FormField } from './types';
import { createNavigator } from '../../core/navigation';
import { collectControls, describeControl } from '../../core/controlClassifier';
import { escapeCss, isElementVisible } from '../../core/dom';
import { ownText } from '../../core/fieldMapper';

import { Job } from '../../core/models';
import { detectPageCaptcha, CaptchaDetection } from '../captcha';

export class WorkdayAdapter implements AtsAdapter {
  id = 'workday';
  name = 'Workday';
  /**
   * Workday wizard: My Information -> My Experience -> Application Questions -> Voluntary
   * Disclosures -> Self Identify -> Review. The footer button reads "Save and Continue" (or
   * "Next") on every step and "Submit" on Review.
   */
  readonly navigation = createNavigator({
    nextSelector: '[data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"]',
    stepSelector: '[data-automation-id="progressBarActiveStep"], [aria-current="step"], [data-automation-id="pageHeaderTitle"]',
    firstQuestionSelector: '[data-automation-id^="formField-"]',
    errorSelector: '[data-automation-id="errorMessage"], [data-automation-id="inputAlert"]',
    finalStep: /\breview\b/i
  });

  matches(url: URL, doc: Document): boolean {
    const isDomain =
      url.hostname.includes('.myworkdayjobs.com') ||
      url.hostname.includes('.myworkdaysite.com') ||
      url.hostname.includes('workday.com');

    if (isDomain) return true;

    // Check for Workday automation attributes
    const hasWorkdayAutomation =
      doc.querySelector('[data-automation-id="jobTitle"]') !== null ||
      doc.querySelector('[data-automation-id="legalNameSection_firstName"]') !== null ||
      doc.querySelector('[data-automation-id="jobPostingHeader"]') !== null ||
      doc.querySelector('[data-automation-id="file-upload-input-ref"]') !== null ||
      Boolean(doc.querySelector('[data-automation-id="form-page"]') && doc.querySelector('[data-automation-id="pageFooterNextButton"]')) ||
      doc.querySelector('[data-automation-id="bottom-navigation-next-button"]') !== null;

    return hasWorkdayAutomation;
  }

  extractJob(doc: Document, url: URL): Partial<Job> {
    // 1. Company
    let company = '';
    const logoEl = doc.querySelector(
      '[data-automation-id="logo"] img, [data-automation-id="logoLink"] img, .wd-logo img'
    );
    if (logoEl instanceof HTMLImageElement && logoEl.alt) {
      company = logoEl.alt.replace(/ logo$/i, '').trim();
    }

    if (!company) {
      const headerTitle = doc.querySelector('[data-automation-id="headerTitle"]');
      if (headerTitle?.textContent) {
        company = headerTitle.textContent.trim();
      }
    }

    if (!company) {
      // Subdomain in myworkdayjobs: <company>.wd1.myworkdayjobs.com
      const subparts = url.hostname.split('.');
      if (subparts.length >= 3 && subparts[0] !== 'www') {
        company = subparts[0].replace(/[-_]/g, ' ');
        company = company.charAt(0).toUpperCase() + company.slice(1);
      }
    }

    // 2. Title
    let title = '';
    const titleEl = doc.querySelector(
      '[data-automation-id="jobTitle"], [data-automation-id="jobPostingHeader"] h2, h1'
    );
    if (titleEl?.textContent) {
      title = titleEl.textContent.trim();
    } else {
      const rawTitle = doc.title || '';
      title = rawTitle.split(/[-|–—:]/)[0].trim();
    }

    // 3. Location
    let location = '';
    const locEl = doc.querySelector(
      '[data-automation-id="locations"], [data-automation-id="location"], [data-automation-id="remoteType"]'
    );
    if (locEl?.textContent) {
      location = locEl.textContent.trim();
    }

    // 4. Description
    let descriptionText = '';
    const descEl = doc.querySelector(
      '[data-automation-id="jobPostingDescription"], [data-automation-id="job-posting-details"]'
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
    const form =
      Array.from(doc.querySelectorAll('[data-automation-id="form-page"]')).find(el => isElementVisible(el) && !el.closest('[inert]')) ||
      Array.from(doc.querySelectorAll('main, form')).find(el => isElementVisible(el)) ||
      doc.body;

    if (!form) return [];

    const WRAPPER_IDS = new Set(['dropdownWidget', 'select-button', 'searchWidget', 'selectWidget', 'multiselectInputContainer', 'multiSelectContainer', 'searchBox']);

    const autoIdFor = (el: HTMLElement): string => {
      const direct = el.getAttribute('data-automation-id') || '';
      const parent =
        el.closest('[data-automation-id]:not([data-automation-id="form-page"])')?.getAttribute('data-automation-id') || '';
      if (direct && !WRAPPER_IDS.has(direct) && !direct.startsWith('dateSection')) return direct;
      const wrapper = el.closest('[data-automation-id^="formField-"]');
      if (wrapper) return wrapper.getAttribute('data-automation-id')!.slice('formField-'.length);
      // Walk past wrapper widgets to the field-level automation id
      let node: Element | null = el.parentElement;
      while (node) {
        const id = node.getAttribute('data-automation-id');
        if (id && id !== 'form-page' && !WRAPPER_IDS.has(id)) return id;
        node = node.parentElement;
      }
      return parent || direct;
    };

    const friendlyLabel = (autoId: string, name: string): string => {
      const normAutoId = autoId.toLowerCase();
      if (autoId === 'legalNameSection_firstName') return 'First Name';
      if (autoId === 'legalNameSection_lastName') return 'Last Name';
      if (autoId === 'email') return 'Email Address';
      if (autoId === 'phone-number') return 'Phone Number';
      if (/phone.*country/i.test(autoId)) return 'Country Phone Code';
      if (normAutoId.includes('phone-device-type')) return 'Phone Device Type';
      if (normAutoId.includes('countryregion') || normAutoId.includes('state')) return 'State';
      if (normAutoId.includes('country')) return 'Country';
      if (autoId === 'addressSection_addressLine1') return 'Address Line 1';
      if (autoId === 'addressSection_city') return 'City';
      if (autoId === 'addressSection_postalCode') return 'Postal Code';
      if (normAutoId.includes('source')) return 'How Did You Hear About Us?';
      if (normAutoId.includes('school') || normAutoId.includes('institution')) return 'School / University';
      if (normAutoId.includes('degree')) return 'Degree';
      if (normAutoId.includes('fieldofstudy') || normAutoId.includes('field-of-study') || normAutoId.includes('major')) return 'Field of Study';
      if (normAutoId.includes('gpa')) return 'GPA';
      if (normAutoId.includes('websitetype') || normAutoId.includes('website-type')) return 'Website Type';
      if (autoId === 'file-upload-input-ref') return 'Upload document';
      return autoId || name;
    };

    const controls = collectControls(form, doc, { includeElement: el => {
      if (el.closest('[inert],:disabled,[aria-disabled="true"]') || el.matches('input[type="password"],' + MANUAL_NATIVE_INPUT)) return false;
      // Workday's upload input may be visually hidden behind a visible upload button.
      return isElementVisible(el.matches('input[type="file"]') ? el.closest('[data-automation-id^="formField-"]') || el.parentElement : el);
    } });
    const seenDateGroups = new Set<Element>();
    const fields: FormField[] = [];
    for (const [index, control] of controls.entries()) {
      const el = control.element;
      const wrapper = el.closest('[data-automation-id^="formField-"]');
      const autoId = autoIdFor(control.element);
      const field = describeControl(control, index, doc, {
        idPrefix: 'wd_field',
        identify: (c) => ({
          name: c.element.getAttribute('name') || autoId,
          id: c.element.getAttribute('id') || autoId || `wd_field_${index}`
        }),
        labelExtras: {
          attributeLabel: (_el, d) => {
            if (!autoId) return null;
            const lbl = d.querySelector(`[data-automation-id="${escapeCss(autoId)}Label"]`);
            return lbl?.textContent || null;
          },
          fallbackToName: false
        },
        finalizeLabel: (label, c) => {
          const name = c.element.getAttribute('name') || autoId;
          const lower = label.toLowerCase();
          if (c.type === 'file' && (!label || /^(?:upload|choose|attach) (?:a )?file$/i.test(label))) {
            const section = c.element.closest('fieldset,section,[role="group"]');
            const heading = ownText(section?.querySelector(':scope > legend,:scope > h2,:scope > h3,:scope > [role="heading"]'));
            const sectionLabel = section?.getAttribute('aria-label') || heading;
            if (sectionLabel && /r[eé]sum[eé]|\bCV\b|cover letter|transcript|portfolio|document/i.test(sectionLabel)) return sectionLabel;
          }
          if (!label || lower === 'select one' || lower === 'select') return friendlyLabel(autoId, name);
          return label;
        },
        isRequired: (c) => Boolean(wrapper?.matches('[aria-required="true"]') ||
          (wrapper || c.element.closest('label, [role="radiogroup"], fieldset'))?.querySelector('[data-automation-id="requiredStar"], [aria-required="true"]'))
      });
      if (wrapper && el.matches('input[data-automation-id^="dateSection"]')) {
        if (seenDateGroups.has(wrapper)) continue;
        const parts: FormField['dateParts'] = {};
        for (const part of ['year', 'month', 'day'] as const) {
          const input = wrapper.querySelector<HTMLInputElement>(`input[data-automation-id="dateSection${part}-input" i]`);
          if (input) parts[part] = input;
        }
        if (parts.year) {
          seenDateGroups.add(wrapper);
          field.dateParts = parts;
          field.required ||= Object.values(parts).some(i => i.required);
          const label = ownText(wrapper.querySelector('legend, label, [data-automation-id="formLabel"]'));
          field.label = (label && !/^(month|day|year|mm|dd|yyyy)\W*$/i.test(label) ? label : autoId).replace(/\*/g, '').trim();
        }
      }
      if (field.type === 'combobox' && (/^(skills|select skills|type to add skills)$/i.test(field.label) || /select (all|multiple)|check all that apply/i.test(field.label) ||
          field.optionSource?.getAttribute('aria-multiselectable') === 'true')) field.multiple = true;
      field.isCustomQuestion = !autoId.startsWith('legalNameSection_') && autoId !== 'email' && autoId !== 'phone-number';
      fields.push(field);
    }
    const manual = inventoryWorkdayQuestions(form, fields);
    if (!manual.length) return fields;
    return fields.concat(manual).sort((a, b) =>
      a.element === b.element ? 0 : a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }

  confirmationDetected(url: URL, doc: Document): boolean {
    return hasApplicationConfirmation(url, doc, '[data-automation-id="applicationConfirmation"], [data-automation-id="thankYouNotice"]');
  }

  detectCaptcha(doc: Document): CaptchaDetection {
    return detectPageCaptcha(doc);
  }
}
