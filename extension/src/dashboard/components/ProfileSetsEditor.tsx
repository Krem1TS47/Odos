import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Profile, ProfileSet, ProfileSetSchema } from '../../core/models';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { CardContent } from '../../components/ui/card';

interface Props {
  profile: Profile;
  onChange: (update: (profile: Profile) => Profile) => void;
}

const ADDRESS_FIELDS: [keyof ProfileSet['data']['contact']['address'], string, boolean][] = [
  ['line1', 'Street Address', true], ['line2', 'Apartment / Suite', true], ['city', 'City', false],
  ['state', 'State / Province', false], ['postalCode', 'Postal Code', false], ['country', 'Country', false]
];

/**
 * Country profiles. The address, phone and work authorization above are the main profile; each
 * profile here replaces them for the applications the applicant picks it for.
 */
export const ProfileSetsEditor: React.FC<Props> = ({ profile, onChange }) => {
  const editSet = (id: string, edit: (set: ProfileSet) => ProfileSet) =>
    onChange(prev => ({ ...prev, sets: prev.sets.map(set => set.id === id ? edit(set) : set) }));
  const editContact = (id: string, values: Partial<ProfileSet['data']['contact']>) =>
    editSet(id, set => ({ ...set, data: { ...set.data, contact: { ...set.data.contact, ...values } } }));
  const editAuthorization = (id: string, values: Partial<ProfileSet['data']['workAuthorization']>) =>
    editSet(id, set => ({ ...set, data: { ...set.data, workAuthorization: { ...set.data.workAuthorization, ...values } } }));

  return (
    <details className="profile-section">
      <summary>Country profiles{profile.sets.length ? ` (${profile.sets.length + 1})` : ''}</summary>
      <CardContent className="space-y-5">
        <p className="text-sm text-muted-foreground">
          Keep a profile for each country you apply in: its own address, phone number and work authorization.
          The details above are your main profile; a profile here replaces only what you fill in. When you have
          more than one, Odos asks which to use before it fills an application. Which résumé to attach is
          chosen on each application, not here.
        </p>
        <div className="space-y-1.5">
          <Label htmlFor="primary-set-label">Country of your main profile</Label>
          <Input id="primary-set-label" type="text" value={profile.primarySetLabel} placeholder={profile.contact.address.country || 'e.g. United States'}
            onChange={e => onChange(prev => ({ ...prev, primarySetLabel: e.target.value }))} />
        </div>

        {profile.sets.map((set, index) => {
          const { contact, workAuthorization } = set.data;
          const field = (name: string) => `set-${set.id}-${name}`;
          return (
            <fieldset key={set.id} className="space-y-4 rounded-md border p-4">
              <legend className="px-1 text-sm font-semibold">{set.label || `Profile ${index + 2}`}</legend>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor={field('label')}>Country or name</Label>
                  <Input id={field('label')} type="text" value={set.label} placeholder="e.g. Canada"
                    onChange={e => editSet(set.id, current => ({ ...current, label: e.target.value }))} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={field('phone')}>Phone Number</Label>
                  <Input id={field('phone')} type="tel" value={contact.phone} placeholder="Blank = your main phone number"
                    onChange={e => editContact(set.id, { phone: e.target.value })} />
                </div>
                {ADDRESS_FIELDS.map(([key, label, wide]) => (
                  <div key={key} className={(wide ? 'md:col-span-2 ' : '') + 'space-y-1.5'}>
                    <Label htmlFor={field(key)}>{label}</Label>
                    <Input id={field(key)} type="text" value={contact.address[key]}
                      onChange={e => editContact(set.id, { address: { ...contact.address, [key]: e.target.value } })} />
                  </div>
                ))}
                <div className="md:col-span-2 space-y-1.5">
                  <Label htmlFor={field('location')}>Location shown as one line</Label>
                  <Input id={field('location')} type="text" value={contact.location} placeholder="Blank = from this address, or your main location"
                    onChange={e => editContact(set.id, { location: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={field('countries')}>Authorized Countries (comma-separated)</Label>
                  <Input id={field('countries')} type="text" defaultValue={workAuthorization.authorizedCountries.join(', ')} placeholder="e.g. Canada"
                    onChange={e => editAuthorization(set.id, { authorizedCountries: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={field('sponsorship')}>Require visa sponsorship?</Label>
                  <select id={field('sponsorship')} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                    value={workAuthorization.requiresSponsorship == null ? '' : String(workAuthorization.requiresSponsorship)}
                    onChange={e => editAuthorization(set.id, { requiresSponsorship: e.target.value ? e.target.value === 'true' : null })}>
                    <option value="">Review each application</option>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                </div>
              </div>
              <Button type="button" variant="ghost" size="sm" onClick={() => onChange(prev => ({ ...prev, sets: prev.sets.filter(other => other.id !== set.id) }))}>
                <Trash2 className="h-4 w-4 mr-1" aria-hidden="true" /> Remove {set.label || 'this profile'}
              </Button>
            </fieldset>
          );
        })}

        <Button type="button" variant="outline" size="sm" onClick={() => onChange(prev => ({ ...prev, sets: [...prev.sets, ProfileSetSchema.parse({})] }))}>
          <Plus className="h-4 w-4 mr-1" aria-hidden="true" /> Add a country profile
        </Button>
      </CardContent>
    </details>
  );
};
