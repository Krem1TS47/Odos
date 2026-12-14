import { describe, it, expect } from 'vitest';
import { DEFAULT_PROFILE, ProfileSchema } from '../../extension/src/core/models';
import { applyProfileSet, jobCountry, PRIMARY_SET_ID, profileSetChoices, profileSetDocuments, suggestedSetId } from '../../extension/src/core/profileSets';
import { resolveCanonicalValue } from '../../extension/src/core/fieldSchema';
import { OdosDatabase } from '../../extension/src/core/storage/db';
import { StorageRepository } from '../../extension/src/core/storage/repository';

const profile = ProfileSchema.parse({
  ...DEFAULT_PROFILE,
  contact: {
    ...DEFAULT_PROFILE.contact, fullName: 'Ada Lovelace', email: 'ada@example.com', phone: '+1 512 555 0100', location: 'Austin, TX',
    address: { line1: '1 Congress Ave', line2: 'Apt 4', city: 'Austin', state: 'TX', postalCode: '78701', country: 'United States' }
  },
  workAuthorization: { authorizedCountries: ['United States'], requiresSponsorship: false },
  education: [{ school: 'University of Texas', degree: 'BSc' }],
  sets: [
    { id: 'ca', label: 'Canada', data: {
      contact: { phone: '+1 416 555 0199', address: { line1: '200 King St W', city: 'Toronto', state: 'ON', postalCode: 'M5H 3T4', country: 'Canada' } },
      workAuthorization: { authorizedCountries: ['Canada'], requiresSponsorship: true }
    } },
    { id: 'de', label: '', data: { contact: { address: { city: 'Berlin', country: 'Germany' } } } }
  ]
});

describe('country-specific sets of details', () => {
  it('fills address, phone, location and work authorization from the chosen set and everything else from the shared profile', () => {
    const canada = applyProfileSet(profile, 'ca');
    expect(canada.contact.address).toEqual({ line1: '200 King St W', line2: '', city: 'Toronto', state: 'ON', postalCode: 'M5H 3T4', country: 'Canada' });
    expect(canada.contact.phone).toBe('+1 416 555 0199');
    expect(canada.workAuthorization).toEqual({ authorizedCountries: ['Canada'], requiresSponsorship: true });
    expect(canada.contact.email).toBe('ada@example.com');
    expect(canada.education[0].school).toBe('University of Texas');
    // A US apartment number must not leak into the Canadian address, nor Austin into its location.
    expect(resolveCanonicalValue('address_line2', canada)).toBeNull();
    expect(resolveCanonicalValue('location', canada)).toBe('Toronto, ON, Canada');
    expect(resolveCanonicalValue('city', canada)).toBe('Toronto');
  });

  it('keeps the shared phone when a set leaves it blank, and the shared profile for the primary or an unknown set', () => {
    expect(applyProfileSet(profile, 'de').contact.phone).toBe('+1 512 555 0100');
    expect(applyProfileSet(profile, PRIMARY_SET_ID)).toBe(profile);
    expect(applyProfileSet(profile, 'deleted-set')).toBe(profile);
    expect(applyProfileSet(profile, undefined)).toBe(profile);
  });

  it('lists the profile’s own details first and names an unlabelled set after its country', () => {
    expect(profileSetChoices(profile)).toEqual([
      { id: 'primary', label: 'United States', detail: 'Austin, TX, United States · +1 512 555 0100', country: 'US' },
      { id: 'ca', label: 'Canada', detail: 'Toronto, ON, Canada · +1 416 555 0199', country: 'CA' },
      { id: 'de', label: 'Germany', detail: 'Berlin, Germany · +1 512 555 0100', country: 'DE' }
    ]);
    expect(profileSetChoices(ProfileSchema.parse(DEFAULT_PROFILE))).toHaveLength(1);
  });

  it('a profile that fills in no work authorization keeps the shared one', () => {
    expect(applyProfileSet(profile, 'de').workAuthorization).toEqual({ authorizedCountries: ['United States'], requiresSponsorship: false });
    const onlySponsorship = { ...profile, sets: [{ ...profile.sets[1], data: { ...profile.sets[1].data, workAuthorization: { authorizedCountries: [], requiresSponsorship: true } } }] };
    expect(applyProfileSet(onlySponsorship, 'de').workAuthorization).toEqual({ authorizedCountries: [], requiresSponsorship: true });
  });

  it('a profile carries its own résumé and cover letter; a deleted or wrong-kind file falls back to the default', () => {
    const doc = (id: string, role: 'resume' | 'cover_letter', isDefault = false) => ({ id, role, label: id, fileName: `${id}.pdf`, fileType: 'application/pdf', fileSize: 1, isDefault, uploadedAt: '' });
    const withFiles = ProfileSchema.parse({
      ...profile,
      resumes: [doc('general', 'resume', true), doc('backend', 'resume'), doc('letter', 'cover_letter')],
      sets: [
        { id: 'be', label: 'Backend', documents: { resume: 'backend', cover_letter: 'letter' } },
        { id: 'gone', label: 'Old', documents: { resume: 'deleted-file', cover_letter: 'backend' } },
        profile.sets[0]
      ]
    });
    expect(profileSetDocuments(withFiles, 'be')).toEqual({ resume: 'backend', cover_letter: 'letter' });
    expect(profileSetDocuments(withFiles, 'gone')).toEqual({});
    expect(profileSetDocuments(withFiles, 'ca')).toEqual({});
    expect(profileSetDocuments(withFiles, PRIMARY_SET_ID)).toEqual({});
    expect(profileSetDocuments(withFiles, undefined)).toEqual({});
    // With more than one résumé saved, each choice names the one it would attach. A profile
    // that only swaps the résumé is described by the shared address.
    expect(profileSetChoices(withFiles).map(choice => [choice.label, choice.detail])).toEqual([
      ['United States', 'Austin, TX, United States · +1 512 555 0100 · general.pdf'],
      ['Backend', 'Austin, TX, United States · +1 512 555 0100 · backend.pdf'],
      ['Old', 'Austin, TX, United States · +1 512 555 0100 · general.pdf'],
      ['Canada', 'Toronto, ON, Canada · +1 416 555 0199 · general.pdf']
    ]);
    // A profile stored before documents existed reads as having none.
    expect(ProfileSchema.parse({ ...profile, sets: [{ id: 'x', label: 'X', data: {} }] }).sets[0].documents).toEqual({});
  });

  it.each([
    ['Toronto, ON', 'CA'],
    ['Toronto, Ontario, Canada', 'CA'],
    ['Austin, TX', 'US'],
    ['San Francisco, CA', 'US'],
    ['Remote - United States', 'US'],
    ['Vancouver, BC, CA', 'CA'],
    ['Berlin, Germany', 'DE'],
    ['Remote', undefined],
    ['Atlanta, Georgia', undefined],
    ['New York, NY or Toronto, ON', undefined],
    [undefined, undefined]
  ])('reads the job country from %s', (location, country) => {
    expect(jobCountry(location)).toBe(country);
  });

  it('suggests a set only when exactly one matches the job’s country', () => {
    const choices = profileSetChoices(profile);
    expect(suggestedSetId(choices, 'Toronto, ON')).toBe('ca');
    expect(suggestedSetId(choices, 'Austin, TX')).toBe('primary');
    expect(suggestedSetId(choices, 'Paris, France')).toBeUndefined();
    expect(suggestedSetId(choices, 'Remote')).toBeUndefined();
    const twoCanadian = profileSetChoices({ ...profile, sets: [...profile.sets, { ...profile.sets[0], id: 'ca2' }] });
    expect(suggestedSetId(twoCanadian, 'Toronto, ON')).toBeUndefined();
  });

  it('saves sets with the profile and remembers the choice on an open application only', async () => {
    const repo = new StorageRepository(new OdosDatabase(`ProfileSets_${Math.random()}`));
    await repo.saveProfile(profile);
    expect((await repo.getProfile()).sets.map(set => set.id)).toEqual(['ca', 'de']);

    const prepared = await repo.prepareApplication({ company: 'Acme', title: 'Engineer', url: 'https://boards.greenhouse.io/acme/jobs/1' });
    if (prepared.alreadyApplied) throw new Error('unexpected');
    expect((await repo.setApplicationProfileSet(prepared.application.id, 'ca')).profileSetId).toBe('ca');
    expect((await repo.getApplication(prepared.application.id))!.profileSetId).toBe('ca');
    await repo.markApplicationSubmitted(prepared.application.id, {});
    await expect(repo.setApplicationProfileSet(prepared.application.id, 'de')).rejects.toThrow(/no longer open/);
  });
});
