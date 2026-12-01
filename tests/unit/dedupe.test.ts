import { describe, it, expect } from 'vitest';
import { canonicalizeJobUrl, canonicalizeUrl, generateDedupeKey, isSameJobUrl } from '../../extension/src/core/dedupe';
import { AshbyAdapter, GenericAdapter, GreenhouseAdapter, LeverAdapter, WorkdayAdapter } from '../../extension/src/content/adapters';

describe('Job Deduplication', () => {
  it('canonicalizes URLs by removing query parameters, hashes, and trailing slashes', () => {
    const raw = 'https://boards.greenhouse.io/acme/jobs/12345/?gh_src=linkedin#application';
    expect(canonicalizeUrl(raw)).toBe('https://boards.greenhouse.io/acme/jobs/12345');
  });

  it('generates consistent dedupe keys across casing and extra whitespace', () => {
    const key1 = generateDedupeKey(
      'Acme Corp',
      'Senior Software Engineer',
      'https://boards.greenhouse.io/acme/jobs/101?source=indeed'
    );
    const key2 = generateDedupeKey(
      'acme corp ',
      ' senior software engineer ',
      'https://boards.greenhouse.io/acme/jobs/101/'
    );

    expect(key1).toBe(key2);
    expect(key1).toBe('acmecorp::seniorsoftwareengineer::https://boards.greenhouse.io/acme/jobs/101');
  });

  it('recognizes a Workday requisition across translated listings, manual application and résumé routes', () => {
    const site = 'https://nasdaq.wd1.myworkdayjobs.com';
    const listing = site + '/Global_External_Site/job/Denver-18-Street/Data-Engineering-Intern_R0027379';
    for (const variant of [
      site + '/en-US/Global_External_Site/job/Denver/Intern_R0027379/apply',
      site + '/fr-CA/Global_External_Site/details/Stagiaire_R0027379/apply/applyManually?utm_source=mail&locale=fr-CA',
      listing + '/apply/applyWithResume',
      listing + '/apply/applyManually?step=2#personal-information',
      listing + '/apply?part=two#work-experience',
      listing + '?step=review&candidateSource=referral#/review',
    ]) {
      expect(isSameJobUrl(listing, variant)).toBe(true);
      expect(canonicalizeJobUrl(canonicalizeJobUrl(variant))).toBe(canonicalizeJobUrl(listing));
    }
    expect(isSameJobUrl(listing, listing.replace('R0027379', 'R0027380'))).toBe(false);
    expect(isSameJobUrl(listing, listing.replace('Global_External_Site', 'Internal'))).toBe(false);
    expect(isSameJobUrl(listing, listing.replace('nasdaq.', 'another.'))).toBe(false);
    expect(isSameJobUrl(site + '/External/job/Junior_2', site + '/External/job/Senior_2')).toBe(false);
  });

  it('drops Workday wizard parameters on plain posting paths while retaining unknown job identifiers', () => {
    const path = 'https://acme.wd5.myworkdayjobs.com/External/job/Engineer';
    expect(isSameJobUrl(path, path + '/apply?part=two&step=3')).toBe(true);
    expect(isSameJobUrl(path + '?jobId=11', path + '/apply?part=two&jobId=11')).toBe(true);
    expect(isSameJobUrl(path + '?jobId=11', path + '?jobId=12')).toBe(false);
    expect(isSameJobUrl(path + '#/jobs/11', path + '#/jobs/12')).toBe(false);
    const generic = 'https://careers.example/jobs/Engineer_R101';
    expect(isSameJobUrl(generic + '?part=one', generic + '?part=two')).toBe(false);
    expect(isSameJobUrl(generic + '#/jobs/11', generic + '#/jobs/12')).toBe(false);
  });

  it('matches Greenhouse embed and listing URLs by board and posting ID', () => {
    const embed = 'https://boards.greenhouse.io/embed/job_app?for=acme&token=111&gh_src=linkedin';
    const listing = 'https://job-boards.greenhouse.io/acme/jobs/111#application';
    expect(isSameJobUrl(embed, listing)).toBe(true);
    expect(isSameJobUrl(embed, embed.replace('111', '112'))).toBe(false);
    expect(isSameJobUrl(embed, embed.replace('for=acme', 'for=other'))).toBe(false);
    expect(isSameJobUrl(embed, listing.replace('.greenhouse.io', '.eu.greenhouse.io'))).toBe(false);
  });

  it('preserves opaque query, path and hash-router posting IDs while ignoring trackers', () => {
    const base = 'https://careers.example/jobs';
    expect(isSameJobUrl(base + '?jobId=Ab12&team=engineering', base + '/apply?team=engineering&jobId=Ab12&utm_campaign=mail')).toBe(true);
    expect(isSameJobUrl(base + '?jobId=Ab12', base + '?jobId=ab12')).toBe(false);
    expect(isSameJobUrl(base + '?gh_jid=1', base + '?gh_jid=2')).toBe(false);
    expect(isSameJobUrl(base + '/Ab12', base + '/ab12')).toBe(false);
    expect(isSameJobUrl(base + '#/vacancies/1', base + '#/vacancies/1/apply?utm_medium=mail')).toBe(true);
    expect(isSameJobUrl(base + '#/vacancies/1', base + '#/vacancies/2')).toBe(false);
    expect(isSameJobUrl(base + '#/apply?jobId=1', base + '#/apply?jobId=2')).toBe(false);
    expect(isSameJobUrl(base, base + '/apply')).toBe(false);
    expect(isSameJobUrl('https://careers.example', 'https://careers.example/apply')).toBe(false);
  });
});

describe.each([new WorkdayAdapter(), new GreenhouseAdapter(), new LeverAdapter(), new AshbyAdapter(), new GenericAdapter()])('$name confirmation', adapter => {
  it('recognizes explicit receipt routes and visible confirmation messages', () => {
    document.body.innerHTML = '<h1>Application</h1>';
    const listing = 'https://applied.example/jobs/Customer-Success-Manager_R1';
    for (const suffix of ['/apply?redirect=/thanks', '/apply#success', '/application?confirmation=1']) {
      expect(adapter.confirmationDetected(new URL(listing + suffix), document)).toBe(false);
    }
    expect(adapter.confirmationDetected(new URL(listing + '/application/confirmation'), document)).toBe(true);
    expect(adapter.confirmationDetected(new URL(listing + '#/application/thanks'), document)).toBe(true);
    document.body.innerHTML = '<h2 hidden>Application submitted</h2><p>The screen will say "thank you for applying".</p>';
    expect(adapter.confirmationDetected(new URL(listing), document)).toBe(false);
    document.body.innerHTML = '<h2>Your application has been submitted.</h2>';
    expect(adapter.confirmationDetected(new URL(listing), document)).toBe(true);
  });
});
