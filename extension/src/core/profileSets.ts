import type { Profile } from './models/profile';
import { countryCode, locationCountry } from './workEligibility';
import { regionCountry } from './dropdownResolver';

/** The details kept on the profile itself, as opposed to one of `profile.sets`. */
export const PRIMARY_SET_ID = 'primary';

export interface ProfileSetChoice {
  id: string;
  label: string;
  /** One line that tells the profiles apart: the address and phone they would fill. */
  detail: string;
  country?: string;
}

function describe(id: string, label: string, contact: Pick<Profile['contact'], 'address' | 'location' | 'phone'>): ProfileSetChoice {
  const { city, state, country } = contact.address;
  const place = [city, state, country].filter(Boolean).join(', ') || contact.location;
  return {
    id,
    label: label || country || place || (id === PRIMARY_SET_ID ? 'Main profile' : 'Unnamed profile'),
    detail: [place, contact.phone].filter(Boolean).join(' · '),
    country: countryCode(country) ?? locationCountry(place)
  };
}

/** Every country profile the applicant can fill from, the main one first. */
export function profileSetChoices(profile: Profile): ProfileSetChoice[] {
  return [
    describe(PRIMARY_SET_ID, profile.primarySetLabel, profile.contact),
    ...profile.sets.map(set => describe(set.id, set.label, { ...set.data.contact, phone: set.data.contact.phone || profile.contact.phone }))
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
  // Work authorization a profile leaves untouched is the shared one.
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
