import { hasApplicationConfirmation } from './confirmation';
import { AtsAdapter, FormField } from './types';
import { SINGLE_PAGE_NAVIGATOR } from '../../core/navigation';
import { collectControls, describeControl } from '../../core/controlClassifier';

import { Job } from '../../core/models';
import { inventoryQuestions, MANUAL_NATIVE_INPUT } from './questionInventory';
import { configureLeverLocation } from './leverLocation';
import { detectPageCaptcha, CaptchaDetection } from '../captcha';

export class LeverAdapter implements AtsAdapter {
  id = 'lever';
  name = 'Lever';
  /** Lever applications are one page. */
  readonly navigation = SINGLE_PAGE_NAVIGATOR;

  matches(url: URL, doc: Document): boolean {
    const isDomain =
      url.hostname === 'jobs.lever.co' || url.hostname === 'jobs.eu.lever.co';

    if (isDomain) return true;

    // Check for Lever form markers on custom vanity domains
    const hasLeverForm =
      doc.querySelector('form#application-form') !== null ||
      doc.querySelector('.application-form') !== null ||
      doc.querySelector('input[name^="cards["]') !== null ||
      doc.querySelector('input[name="urls[LinkedIn]"]') !== null ||
      doc.querySelector('script[src*="lever.co"]') !== null;

    return hasLeverForm;
  }

  extractJob(doc: Document, url: URL): Partial<Job> {
    // 1. Company
    let company = '';
    const companyEl = doc.querySelector(
      '.main-header-logo img, .company-name, [data-qa="company-name"]'
    );
    if (companyEl instanceof HTMLImageElement && companyEl.alt) {
      company = companyEl.alt.replace(/ logo$/i, '').trim();
    } else if (companyEl?.textContent) {
      company = companyEl.textContent.trim().replace(/^at\s+/i, '').trim();
    }

    if (!company) {
      // Parse from title "Role - Company" or URL path /<company>/<uuid>
      const rawTitle = doc.title || '';
      const match = rawTitle.match(/^([^-|–—]+)\s*[-|–—]\s*(.+)$/);
      if (match) {
        // Lever titles often format as: "Company - Job Title"
        company = match[1].trim();
      } else {
        const pathParts = url.pathname.split('/').filter(Boolean);
        if (pathParts.length >= 1) {
          const raw = pathParts[0].replace(/[-_]/g, ' ');
          company = raw.charAt(0).toUpperCase() + raw.slice(1);
        }
      }
    }

    // 2. Title
    let title = '';
    const titleEl = doc.querySelector('.posting-headline h2, h2, h1');
    if (titleEl?.textContent) {
      title = titleEl.textContent.trim();
    } else {
      const rawTitle = doc.title || '';
      const match = rawTitle.match(/^([^-|–—]+)\s*[-|–—]\s*(.+)$/);
      if (match) {
        title = match[2].trim();
      } else {
        title = rawTitle.split(/[-|–—:]/)[0].trim();
      }
    }

    // 3. Location
    let location = '';
    const locationEl = doc.querySelector('.posting-category.location, .sort-by-time.posting-category, .location');
    if (locationEl?.textContent) {
      location = locationEl.textContent.trim().replace(/^[/\s-]+/, '').trim();
    }

    // 4. Description
    let descriptionText = '';
    const descEl = doc.querySelector('.posting-description, [data-qa="job-description"], .section.page-centered');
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
    const section = doc.querySelector('.application-form');
    return doc.querySelector('form#application-form') ||
      doc.querySelector('[name^="cards["],[name="urls[LinkedIn]"],[data-qa="input-resume"]')?.closest('form') ||
      section?.closest('form') || section;
  }

  discoverFields(doc: Document): FormField[] {
    const form = this.applicationRoot(doc);
    if (!form) return [];

    const friendly: Record<string, string> = {
      name: 'Full name',
      email: 'Email',
      phone: 'Phone',
      org: 'Current company',
      location: 'Current location',
      'urls[LinkedIn]': 'LinkedIn URL',
      'urls[GitHub]': 'GitHub URL',
      'urls[Portfolio]': 'Portfolio URL',
      'urls[Other]': 'Other website',
      comments: 'Additional information',
      resume: 'Resume/CV'
    };

    const groups = '.application-question,.card-field,.application-additional';
    const controls = collectControls(form, doc, { includeElement: el => !el.matches(MANUAL_NATIVE_INPUT) });
    const fields = controls.map((control, index) => {
      const field = describeControl(control, index, doc, {
        idPrefix: 'lever_field',
        labelExtras: {
          containerSelectors: ['.application-question', '.application-additional', '.card-field', '.form-group'],
          labelSelectors: ['.application-label', '.text', 'label', 'h4', '.card-field-name']
        },
        finalizeLabel: (label, c) => {
          const name = c.element.getAttribute('name') || '';
          if ((!label || label === name) && friendly[name]) return friendly[name];
          return label;
        },
        isRequired: (c) => Boolean(c.element.closest('.application-question, .card-field')?.querySelector('.required, [data-qa="required"]'))
      });
      field.isCustomQuestion = field.name.startsWith('cards[') || field.name.startsWith('custom_');
      configureLeverLocation(field);
      return field;
    });
    return [...fields, ...inventoryQuestions(form, fields, { groups, prompts: '.application-label,.card-field-name', required: '.required,.required-field,[data-qa="required"]' })];
  }

  confirmationDetected(url: URL, doc: Document): boolean {
    return hasApplicationConfirmation(url, doc, '.application-confirmation, [data-qa="confirmation-page"]');
  }

  detectCaptcha(doc: Document): CaptchaDetection {
    return detectPageCaptcha(doc);
  }
}
