export const ACTION_SELECTOR = 'button,input[type="submit"],input[type="image"],[role="button"],a[href]';
const FINAL_ACTION = /^(?:(?:(?:review|confirm) and )?submit(?: (?:(?:my|your|this) )?application)?|(?:send|complete) (?:(?:my|your|this) )?application|apply(?: now)?)$/i;

export function isFinalApplicationAction(button: Element): boolean {
  const caption = button instanceof HTMLInputElement ? button.value : button.textContent;
  return [caption, button.getAttribute('aria-label')].some(label => FINAL_ACTION.test(label?.trim().replace(/\s+/g, ' ') || ''));
}

/** Keep an active single-page review current. The only submission allowed through is
 * the applicant's own event, after a synchronous read of this application surface. */
export function watchApplicationReview(
  applicationRoot: () => Element | null,
  ownsQuestions: (form: HTMLFormElement) => boolean,
  check: (submitting: boolean, trusted?: boolean) => boolean,
  onSubmissionAttempt: () => void
): () => void {
  let root = applicationRoot();
  let timer: ReturnType<typeof setTimeout>;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { root = applicationRoot(); if (root) check(false); }, 180);
  };
  const observer = new MutationObserver(records => {
    if (!root?.isConnected || records.some(r => root?.contains(r.target))) schedule();
  });
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['aria-checked','aria-pressed','aria-selected','aria-invalid','aria-required','aria-busy','aria-hidden','hidden','disabled','required','value'] });
  const onEdit = (event: Event) => {
    if (event.target instanceof Node && root?.contains(event.target)) schedule();
  };
  const onSubmit = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const formRoot = applicationRoot();
    if (!formRoot) return;
    const form = target instanceof HTMLFormElement ? target : target.closest('form');
    const button = event instanceof SubmitEvent ? event.submitter : target.closest(ACTION_SELECTOR);
    if (event.type === 'click') {
      if (!button) return;
      // Some question widgets use implicit submit buttons and cancel their default
      // action on click. Let those widgets operate; guard any resulting native submit below.
      if (!isFinalApplicationAction(button)) return;
    }
    const owner = button instanceof HTMLButtonElement || button instanceof HTMLInputElement ? button.form || form : form;
    // When a host uses a broad application tab, an embedded signup form owns its own submit.
    if (owner) {
      if (owner !== formRoot && !owner.contains(formRoot) && !(formRoot.contains(owner) && ownsQuestions(owner))) return;
    } else if (!formRoot.contains(target)) return;
    if (!check(true, event.isTrusted)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (event.isTrusted && !event.defaultPrevented) {
      onSubmissionAttempt();
    }
  };
  window.addEventListener('click', onSubmit, true);
  window.addEventListener('submit', onSubmit, true);
  document.addEventListener('input', onEdit);
  document.addEventListener('change', onEdit);
  return () => {
    clearTimeout(timer);
    observer.disconnect();
    window.removeEventListener('click', onSubmit, true);
    window.removeEventListener('submit', onSubmit, true);
    document.removeEventListener('input', onEdit);
    document.removeEventListener('change', onEdit);
  };
}
