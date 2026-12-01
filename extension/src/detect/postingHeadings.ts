// Read only the posting's headings so the toolbar and the application runner agree
// even on boards that omit structured JobPosting metadata.
const headings: Record<string, { title: string; company: string }> = {
  greenhouse: {
    title: '.app-title, #header h1, h1.job-title, h1.section-header, h1',
    company: '.company-name, #header .company-name, .job-company'
  },
  lever: {
    title: '.posting-headline h2, h2, h1',
    company: '.main-header-logo img, .company-name, [data-qa="company-name"]'
  },
  ashby: {
    title: 'h1, header h1, [data-qa="job-title"]',
    company: 'header img[alt], [data-qa="company-name"], a[href^="/"] h2'
  },
  workday: {
    title: '[data-automation-id="jobTitle"], [data-automation-id="jobPostingHeader"] h2, h1',
    company: '[data-automation-id="logo"] img, [data-automation-id="logoLink"] img, .wd-logo img'
  }
};

export function postingHeadings(doc: Document, ats: string | null) {
  const selectors = ats ? headings[ats] : undefined;
  if (!selectors) return { title: '', company: '' };
  const title = doc.querySelector(selectors.title)?.textContent?.trim() || '';
  const label = doc.querySelector(selectors.company);
  let company = label instanceof HTMLImageElement
    ? label.alt.replace(/ logo$/i, '').trim()
    : label?.textContent?.trim() || '';
  if (!company && ats === 'workday') company = doc.querySelector('[data-automation-id="headerTitle"]')?.textContent?.trim() || '';
  if (ats === 'greenhouse' || ats === 'lever') company = company.replace(/^at\s+/i, '').trim();
  return { title, company };
}
