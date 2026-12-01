import { isElementVisible } from '../../core/dom';

// Match a receipt route segment, never words in an employer name, job title, or tracking URL.
const RECEIPT_PATH = /\/(?:confirmation|application[-_]?submitted|application[-_]?confirmation|thank[-_]?you|thanks)\/?$/i;
const APPLICATION_RESULT_PATH = /\/(?:apply|application)\/(?:success|applied)\/?$/i;
const RECEIPT_TEXT = /^(?:thank(?:s| you) for applying\b|(?:your )?application (?:has been |was |is )?(?:successfully )?(?:submitted|received)\b|we(?: have|'ve) received your application\b)/i;

export function hasApplicationConfirmation(url: URL, doc: Document, receiptSelector?: string): boolean {
  const route = /^#!?\//.test(url.hash) ? url.hash.replace(/^#!/, '').replace(/^#/, '').split('?')[0] : url.pathname;
  if (RECEIPT_PATH.test(route) || APPLICATION_RESULT_PATH.test(route)) return true;

  if (receiptSelector && Array.from(doc.querySelectorAll(receiptSelector)).some(el => isElementVisible(el))) return true;

  return Array.from(doc.querySelectorAll('h1, h2, h3, p, [role="status"], div.message')).some(el => {
    const message = (el.textContent || '').trim().replace(/\s+/g, ' ');
    return RECEIPT_TEXT.test(message) && isElementVisible(el);
  });
}
