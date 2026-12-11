/**
 * Repeatable Section & Dynamic Additions Manager for Odos
 * 
 * Handles job application forms that require clicking "+ Add" / "Add Another"
 * buttons to generate repeatable entries (Education, Work Experience, Websites)
 * before or during form autofill.
 * 
 * Invariant 1: Strictly verifies every clicked button is not a submit control.
 */

import { isSubmitControl } from '../content/submitGuard';
import { Profile } from './models';
import { isElementVisible, waitForCondition } from './dom';

export const WORKDAY_EXPERIENCE_SECTION = '[data-automation-id="workExperienceSection"], [data-automation-id="work-experience-section"], [data-automation-id="workExperience"]';
export const WORKDAY_EXPERIENCE_ROW = '[data-automation-id^="workExperience-"], [data-automation-id^="work-experience-"]';

/** Upper bound for a row to appear after clicking Add. */
export const ADD_ROW_WAIT_MS = 1000;

export interface RepeatableSectionConfig {
  type: 'education' | 'experience' | 'website';
  containerSelector: string;
  itemSelector: string;
  addButtonSelector: string;
  textRegex?: RegExp;
}

export const REPEATABLE_CONFIGS: RepeatableSectionConfig[] = [
  // Workday Repeaters
  {
    type: 'education',
    containerSelector: '[data-automation-id="educationSection"]',
    itemSelector: '[data-automation-id^="education-"]',
    addButtonSelector: '[data-automation-id="educationSection"] button[data-automation-id="Add"], button[data-automation-id="addEducation"]',
    textRegex: /add\s*(another)?\s*(education|school)/i
  },
  {
    type: 'experience',
    containerSelector: WORKDAY_EXPERIENCE_SECTION,
    itemSelector: WORKDAY_EXPERIENCE_ROW,
    addButtonSelector: 'button[data-automation-id="addWorkExperience"]',
    textRegex: /add\s*(another)?\s*(work\s*experience|experience|job|employment)/i
  },
  {
    type: 'website',
    containerSelector: '[data-automation-id="websiteSection"], [data-automation-id="websitesSection"]',
    itemSelector: '[data-automation-id^="website-"]',
    addButtonSelector: '[data-automation-id="websiteSection"] button[data-automation-id="Add"], button[data-automation-id="addWebsite"]',
    textRegex: /add\s*(another)?\s*(website|url|link)/i
  },

  // Greenhouse & Generic Repeaters
  {
    type: 'education',
    containerSelector: '.education-section, #education_section, [data-field="education"]',
    itemSelector: '.education-entry, .school-entry, [data-field="education_item"]',
    addButtonSelector: 'button.add-education, button[data-field="add-education"], a.add-education, a[data-field="education"]',
    textRegex: /add\s*(another)?\s*(education|school)/i
  },
  {
    type: 'experience',
    containerSelector: '.employment-section, #employment_section, [data-field="employment"]',
    itemSelector: '.employment-entry, .job-entry, [data-field="employment_item"]',
    addButtonSelector: 'button.add-employment, button[data-field="add-employment"], a.add-employment, a[data-field="employment"]',
    textRegex: /add\s*(another)?\s*(job|position|experience|employment)/i
  },
  {
    type: 'website',
    containerSelector: '.websites-section, #urls_section',
    itemSelector: '.website-entry, .url-entry',
    addButtonSelector: 'button.add-website, button.add-url, a.add-url',
    textRegex: /add\s*(another)?\s*(website|url|link)/i
  }
];

/**
 * Finds an "Add" button for a given section type using selectors or button text heuristics.
 */
export function findAddButton(doc: ParentNode, config: RepeatableSectionConfig): HTMLElement | null {
  const available = (button: HTMLElement) => !button.closest('[inert],:disabled,[aria-disabled="true"]') && isElementVisible(button) && !isSubmitControl(button);
  // 1. Selector match
  const directBtn = Array.from(doc.querySelectorAll<HTMLElement>(config.addButtonSelector)).find(available);
  if (directBtn) {
    return directBtn;
  }

  // 2. Container search
  const container = repeatContainer(doc, config);
  if (container) {
    const btns = Array.from(container.querySelectorAll<HTMLElement>('button, a, [role="button"]'));
    for (const b of btns) {
      if (!available(b)) continue;
      const labels = [b.textContent?.trim() || '', b.getAttribute('aria-label')?.trim() || ''];
      if (labels.some(text => config.textRegex?.test(text) ||
          config.containerSelector === WORKDAY_EXPERIENCE_SECTION && /^\+?\s*add(?: another)?$/i.test(text))) {
        return b;
      }
      if (b.getAttribute('data-automation-id') === 'Add' || b.getAttribute('data-automation-id') === 'add-button') {
        return b;
      }
    }
  }

  // 3. Document-wide button search by text, bounded to buttons whose nearest heading/legend
  //    names this section (eng review R9: never click an unrelated "Add" button).
  if (config.textRegex) {
    const allButtons = Array.from(doc.querySelectorAll<HTMLElement>('button, a[role="button"], span[role="button"]'));
    for (const b of allButtons) {
      if (!available(b)) continue;
      const text = (b.textContent || b.getAttribute('aria-label') || '').trim();
      if (!config.textRegex.test(text)) continue;
      if (nearestHeadingMatches(b, config.type)) return b;
    }
  }

  return null;
}

const SECTION_HEADING_WORDS: Record<RepeatableSectionConfig['type'], RegExp> = {
  education: /education|school|academic|degree/i,
  experience: /experience|employment|work history|job history|positions?/i,
  website: /website|links?|urls?|social/i
};

/**
 * True when a heading/legend/label near the button (ancestors up to 6 levels, their
 * preceding siblings) names the section type.
 */
export function nearestHeadingMatches(btn: Element, type: RepeatableSectionConfig['type']): boolean {
  const re = SECTION_HEADING_WORDS[type];
  let node: Element | null = btn.parentElement;
  for (let depth = 0; depth < 6 && node; depth++) {
    const heading = node.querySelector('h1, h2, h3, h4, h5, h6, legend, [role="heading"], .section-title, .section-header');
    if (heading && re.test(heading.textContent || '')) return true;
    let prev = node.previousElementSibling;
    for (let i = 0; i < 3 && prev; i++) {
      if (/^(H[1-6]|LEGEND|LABEL|P|DIV|SPAN)$/.test(prev.tagName) && re.test(prev.textContent || '') && (prev.textContent || '').length < 120) {
        return true;
      }
      prev = prev.previousElementSibling;
    }
    const aria = node.getAttribute('aria-label') || node.getAttribute('data-automation-id') || '';
    if (re.test(aria)) return true;
    node = node.parentElement;
  }
  return false;
}

/**
 * Counts currently existing item entries for a section in the document.
 */
export function countExistingItems(doc: ParentNode, config: RepeatableSectionConfig): number {
  const container = repeatContainer(doc, config);
  if (!container) return 0;

  const items = Array.from(container.querySelectorAll(config.itemSelector));
  if (config.containerSelector.startsWith('[data-automation-id')) {
    return items.filter(isWorkdayRepeatRow).length;
  }
  return items.length;
}

export function isWorkdayRepeatRow(el: Element): boolean {
  return /^(education|workExperience|work-experience|website)-(?:item(?:-\d+)?|\d+)$/i.test(el.getAttribute('data-automation-id') || '');
}

function repeatContainer(doc: ParentNode, config: RepeatableSectionConfig): Element | undefined {
  const visible = (el: Element) => !el.closest('[inert]') && isElementVisible(el);
  const explicit = Array.from(doc.querySelectorAll(config.containerSelector)).find(visible);
  if (explicit || config.containerSelector !== WORKDAY_EXPERIENCE_SECTION) return explicit;
  if (!(doc instanceof Element && doc.matches('[data-automation-id="form-page"]')) && !doc.querySelector('[data-automation-id="form-page"]')) return;
  // Some Workday tenants use the section heading with a plain "Add" control.
  return Array.from(doc.querySelectorAll('section, fieldset, [role="group"]')).find(section => {
    if (!visible(section)) return false;
    const heading = section.querySelector(':scope > h2, :scope > h3, :scope > h4, :scope > legend, :scope > [role="heading"]');
    return [heading?.textContent, section.getAttribute('aria-label')].some(label => /^(?:work experience|employment history)(?:\s*\(optional\))?$/i.test(label?.trim() || ''));
  });
}

/**
 * True when the section container exists, so row counts are meaningful.
 */
export function isSectionCountable(doc: ParentNode, config: RepeatableSectionConfig): boolean {
  return Boolean(repeatContainer(doc, config));
}

/**
 * Programmatically triggers the addition of dynamic repeatable blocks up to targetCount.
 * Safely clicks Add button with framework events and waits for DOM insertion.
 */
export async function triggerAdditionsForSection(
  doc: ParentNode,
  config: RepeatableSectionConfig,
  targetCount: number
): Promise<number> {
  if (targetCount <= 0) return 0;

  // Guard (eng review R9): without a countable container we cannot tell whether a click
  // produced a row, so we never click.
  if (!isSectionCountable(doc, config)) return 0;

  let added = 0;
  let currentCount = countExistingItems(doc, config);

  while (currentCount < targetCount) {
    const btn = findAddButton(doc, config);
    if (!btn) break;

    btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    btn.click();
    added++;

    // Wait for the row to appear (bounded), instead of a fixed sleep.
    const before = currentCount;
    await waitForCondition(() => countExistingItems(doc, config) > before, ADD_ROW_WAIT_MS, 25);

    const newCount = countExistingItems(doc, config);
    if (newCount <= currentCount) {
      break;
    }
    currentCount = newCount;
  }

  return added;
}

/**
 * How many rows `processDynamicAdditions` would try to add, without pressing anything. These are
 * upper bounds: a form can refuse a row, and the adding stops there.
 */
export function planDynamicAdditions(doc: ParentNode, profile: Profile): { education: number; experience: number; websites: number } {
  const missing = (type: RepeatableSectionConfig['type'], target: number): number => {
    if (target <= 0) return 0;
    for (const cfg of REPEATABLE_CONFIGS.filter((c) => c.type === type)) {
      if (!isSectionCountable(doc, cfg)) continue;
      const short = target - countExistingItems(doc, cfg);
      if (short > 0 && findAddButton(doc, cfg)) return short;
    }
    return 0;
  };
  return {
    education: missing('education', (profile.education || []).length),
    experience: missing('experience', (profile.experience || []).length),
    websites: missing('website', [profile.contact.linkedin, profile.contact.github, profile.contact.website].filter(Boolean).length)
  };
}

/**
 * Scans document for supported repeatable sections and triggers additions
 * based on user's profile contents (education, experience, websites).
 */
export async function processDynamicAdditions(
  doc: ParentNode,
  profile: Profile
): Promise<{ addedEducation: number; addedExperience: number; addedWebsites: number }> {
  let addedEducation = 0;
  let addedExperience = 0;
  let addedWebsites = 0;

  // 1. Education
  const targetEducationCount = (profile.education || []).length;
  if (targetEducationCount > 0) {
    for (const cfg of REPEATABLE_CONFIGS.filter((c) => c.type === 'education')) {
      const added = await triggerAdditionsForSection(doc, cfg, targetEducationCount);
      if (added > 0) {
        addedEducation += added;
        break;
      }
    }
  }

  // 2. Experience
  const targetExperienceCount = (profile.experience || []).length;
  if (targetExperienceCount > 0) {
    for (const cfg of REPEATABLE_CONFIGS.filter((c) => c.type === 'experience')) {
      const added = await triggerAdditionsForSection(doc, cfg, targetExperienceCount);
      if (added > 0) {
        addedExperience += added;
        break;
      }
    }
  }

  // 3. Websites
  const websiteCount = [profile.contact.linkedin, profile.contact.github, profile.contact.website].filter(Boolean).length;
  if (websiteCount > 0) {
    for (const cfg of REPEATABLE_CONFIGS.filter((c) => c.type === 'website')) {
      const added = await triggerAdditionsForSection(doc, cfg, websiteCount);
      if (added > 0) {
        addedWebsites += added;
        break;
      }
    }
  }

  return { addedEducation, addedExperience, addedWebsites };
}
