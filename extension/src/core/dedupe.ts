/**
 * Normalizes a URL by stripping tracking parameters, hashes, and trailing slashes.
 */
export function canonicalizeUrl(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    // Remove query params and hashes for canonical identification
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return urlStr.trim().toLowerCase().replace(/\/+$/, '');
  }
}

const TRACKING_PARAM = /^(?:utm_.+|gh_src|lever-source|lever-origin|source|referrer|referral|ref|trk|trkinfo|trackingid|gclid|fbclid)$/i;
const FORM_SUFFIX = /\/(?:apply|application|app)$/i;

function postingQuery(params: URLSearchParams): string {
  const identity = new URLSearchParams();
  params.forEach((value, key) => {
    if (!TRACKING_PARAM.test(key)) identity.append(key, value);
  });
  identity.sort();
  const query = identity.toString();
  return query ? `?${query}` : '';
}

function postingFragment(hash: string): string {
  if (!hash || /^#(?:apply|application|description|job-description|overview|top)$/i.test(hash)) return '';
  // A hash router can encode the entire posting, including its own jobId query parameter.
  const split = hash.indexOf('?');
  const route = split < 0 ? hash : hash.slice(0, split);
  const query = split < 0 ? '' : postingQuery(new URLSearchParams(hash.slice(split + 1)));
  return route.replace(/\/+$/, '').replace(FORM_SUFFIX, '') + query;
}

function workdayPostingKey(parsed: URL, path: string): string | undefined {
  const posting = path.match(/^(.*?)\/(?:job|details)\/(.+)$/i);
  if (!posting) return;
  const listing = posting[2].replace(/\/(?:apply|applyManually|applyWithResume)(?:\/.*)?$/i, '').replace(FORM_SUFFIX, '');
  // Tenant and career-site scopes are part of the key. Only strip the language when there
  // is another path segment for the site (a site may itself have a two-letter name).
  const site = posting[1].replace(/^\/[a-z]{2}(?:-[a-z]{2,4})?(?=\/)/i, '');
  const slug = listing.slice(listing.lastIndexOf('/') + 1);
  const req = slug.match(/(?:^|_)([a-z]{1,5}[-_]?\d+(?:[-.]\d+)*|\d{4,})$/i);
  const prefix = `${parsed.origin}${site}/job/`;
  // A requisition identifies the posting throughout Workday's wizard and its links.
  if (req) return prefix + req[1];
  // Without a requisition, retain opaque query and hash identifiers on the posting.
  for (const param of ['lang', 'locale', 'step', 'part']) parsed.searchParams.delete(param);
  return prefix + listing + postingQuery(parsed.searchParams) + postingFragment(parsed.hash);
}

/** A posting key retains opaque job IDs, tenant paths, and unrecognized query parameters. */
export function canonicalizeJobUrl(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    let path = parsed.pathname.replace(/\/+$/, '');
    if (/\.(?:myworkdayjobs|myworkdaysite)\.com$/i.test(parsed.hostname)) {
      const posting = workdayPostingKey(parsed, path);
      if (posting) return posting;
    }
    if (/^(?:job-)?boards(?:\.eu)?\.greenhouse\.io$/i.test(parsed.hostname)) {
      parsed.hostname = parsed.hostname.replace(/^job-/, '');
      const board = parsed.searchParams.get('for');
      const token = parsed.searchParams.get('token');
      if (/^\/embed\/job_app$/i.test(path) && board && token) {
        path = `/${encodeURIComponent(board)}/jobs/${encodeURIComponent(token)}`;
        parsed.searchParams.delete('for');
        parsed.searchParams.delete('token');
      }
    }
    const query = postingQuery(parsed.searchParams);
    const listingPath = path.replace(FORM_SUFFIX, '');
    // Shared /apply and /jobs/apply forms are not the home or listings page.
    const isSharedPath = !listingPath || /^\/(jobs?|careers?|openings|vacancies)$/i.test(listingPath);
    if (!isSharedPath || query) path = listingPath;
    return parsed.origin + path + query + postingFragment(parsed.hash);
  } catch {
    return urlStr.trim();
  }
}

/**
 * Checks if two URLs point to the same job posting / application form.
 */
export function isSameJobUrl(urlA: string, urlB: string): boolean {
  if (!urlA || !urlB) return false;
  return canonicalizeJobUrl(urlA) === canonicalizeJobUrl(urlB);
}

/**
 * Normalizes a text string (lowercase, alphanumeric only).
 */
export function normalizeToken(str: string): string {
  return str.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Computes the unique deduplication key for a job posting.
 */
export function generateDedupeKey(company: string, title: string, url: string): string {
  const normCompany = normalizeToken(company);
  const normTitle = normalizeToken(title);
  const normUrl = canonicalizeJobUrl(url);
  return `${normCompany}::${normTitle}::${normUrl}`;
}
