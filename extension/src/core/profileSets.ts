import type { Profile } from './models/profile';
import type { Application } from './models';
import { documentForRole } from './applicationDocuments';
import { countryCode, locationCountry } from './workEligibility';
import { regionCountry } from './dropdownResolver';

/** The details kept on the profile itself, as opposed to one of `profile.sets`. */
export const PRIMARY_SET_ID = 'primary';

export interface ProfileSetChoice {
  id: string;
  label: string;
  /** One line that tells the profiles apart: the address, phone and résumé they would use. */
  detail: string;
  country?: string;
}

function describe(id: string, label: string, contact: Pick<Profile['contact'], 'address' | 'location' | 'phone'>, resume?: string): ProfileSetChoice {
  const { city, state, country } = contact.address;
  const place = [city, state, country].filter(Boolean).join(', ') || contact.location;
  return {
    id,
    label: label || country || place || (id === PRIMARY_SET_ID ? 'Main profile' : 'Unnamed profile'),
    detail: [place, contact.phone, resume].filter(Boolean).join(' · '),
    country: countryCode(country) ?? locationCountry(place)
  };
}

/**
 * The saved files a profile applies with, as document selections. Only files that still exist
 * and have the right role count, so a deleted résumé falls back to the default one.
 */
export function profileSetDocuments(profile: Pick<Profile, 'sets' | 'resumes'>, setId: string | undefined): NonNullable<Application['documentSelections']> {
  const chosen = profile.sets.find(set => set.id === setId)?.documents;
  const out: NonNullable<Application['documentSelections']> = {};
  for (const role of ['resume', 'cover_letter'] as const) {
    const id = chosen?.[role];
    if (id && profile.resumes.some(doc => doc.id === id && (doc.role ?? 'resume') === role)) out[role] = id;
  }
  return out;
}

/** Every profile the applicant can fill from, the main one first. */
export function profileSetChoices(profile: Profile): ProfileSetChoice[] {
  // The résumé is named only when there is more than one to tell apart.
  const several = profile.resumes.filter(doc => (doc.role ?? 'resume') === 'resume').length > 1;
  const resume = (setId: string) => several ? documentForRole(profile, profileSetDocuments(profile, setId), 'resume')?.fileName : undefined;
  return [
    describe(PRIMARY_SET_ID, profile.primarySetLabel, profile.contact, resume(PRIMARY_SET_ID)),
    ...profile.sets.map(set => {
      // A profile that only swaps the résumé is described by the shared address.
      const own = Object.values(set.data.contact.address).some(Boolean) || set.data.contact.location;
      const contact = own ? set.data.contact : { address: profile.contact.address, location: profile.contact.location };
      return describe(set.id, set.label, { ...contact, phone: set.data.contact.phone || profile.contact.phone }, resume(set.id));
    })
  ];
}

/** The country a job is in, from "Toronto, Canada" or from a state or province ("Austin, TX"). */
export function jobCountry(location: string | undefined): string | undefined {
  const named = locationCountry(location);
  if (named) return named;
  const parts = (location || '').split(/[,;|/()]| - /).map(part => part.trim());
  // After a state or province, a closing "CA" is the country: "Vancouver, BC, CA".
  if (parts.length > 2 && /^ca$/i.test(parts[parts.length - 1]) && regionCountry(parts[parts.length - 2])) parts.pop();
  const regions = new Set(parts.map(regionCountry).filter(Boolean));
  return regions.size === 1 ? [...regions][0] : undefined;
}

/** The one set whose country matches the job. Only a suggestion: the applicant chooses. */
export function suggestedSetId(choices: ProfileSetChoice[], location: string | undefined): string | undefined {
  const country = jobCountry(location);
  const matches = country ? choices.filter(choice => choice.country === country) : [];
  return matches.length === 1 ? matches[0].id : undefined;
}

/**
 * The profile to fill from once a set is chosen. Filled-in contact values replace the shared
 * ones (an address is replaced whole, never mixed line by line); every other section the set
 * carries replaces the shared section.
 */
export function applyProfileSet(profile: Profile, setId: string | undefined): Profile {
  const set = profile.sets.find(candidate => candidate.id === setId);
  if (!set) return profile;
  const { contact, workAuthorization } = set.data;
  // Work authorization left untouched in a profile (one that only swaps the résumé, say) is the shared one.
  const sections = workAuthorization.authorizedCountries.length || workAuthorization.requiresSponsorship !== null ? { workAuthorization } : {};
  // Generic on purpose: a contact field added to the set schema is applied here without further code.
  const filled: Partial<Profile['contact']> = Object.fromEntries(Object.entries(contact)
    .filter(([, value]) => typeof value === 'string' ? value : Object.values(value).some(Boolean)));
  const { city, state, country } = contact.address;
  return {
    ...profile,
    ...sections,
    contact: {
      ...profile.contact,
      ...filled,
      // A location left blank follows the set's address, not the shared profile's city.
      location: filled.location || (filled.address ? [city, state, country].filter(Boolean).join(', ') : profile.contact.location)
    }
  };
}
