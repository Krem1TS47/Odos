import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/button';
import type { Profile } from '../core/models';
import { repository } from '../core/storage/repository';

function profileDetails(profile: Profile) {
  const groups: { label: string; fields: [string, string][] }[] = [];
  const add = (label: string, values: Record<string, string>) => {
    const fields = Object.entries(values).filter(([, value]) => value.trim());
    if (fields.length) groups.push({ label, fields });
  };
  const { contact, preferences } = profile;
  add('Contact', {
    'Full name': contact.fullName, 'First name': contact.firstName, 'Last name': contact.lastName,
    Email: contact.email, Phone: contact.phone, Location: contact.location, Pronouns: contact.pronouns,
    'Address line 1': contact.address.line1, 'Address line 2': contact.address.line2, City: contact.address.city,
    'State or province': contact.address.state, 'Postal code': contact.address.postalCode, Country: contact.address.country,
    LinkedIn: contact.linkedin, GitHub: contact.github, Website: contact.website, Twitter: contact.twitter
  });
  profile.experience.forEach((job, i) => add(`Job ${i + 1}${job.company ? ' · ' + job.company : ''}`, {
    Employer: job.company, 'Job title': job.title, 'Start date': job.startDate, 'End date': job.endDate, Responsibilities: job.summary
  }));
  profile.education.forEach((item, i) => add(`Education ${i + 1}${item.school ? ' · ' + item.school : ''}`, {
    School: item.school, Degree: item.degree, 'Field of study': item.field, GPA: item.gpa, 'Start date': item.startDate, 'End date': item.endDate
  }));
  add('Application details', { Skills: profile.skills.join(', '), Availability: preferences.availability,
    'Notice period': preferences.noticePeriod, 'Years of experience': preferences.yearsExperience,
    'Salary expectation': preferences.salaryExpectation, 'Cover letter': preferences.coverLetterTemplate });
  return groups;
}

/** Runs entirely inside the popup, including on pages where a content script cannot run. */
export function ProfileCopy({ editProfile }: { editProfile: () => void }) {
  const [groups, setGroups] = useState<ReturnType<typeof profileDetails> | null>(null);
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState('0.0');
  const [status, setStatus] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const valueBox = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoadFailed(false);
    setGroups(null);
    repository.getProfile().then(profile => { if (active) setGroups(profileDetails(profile)); })
      .catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, [open]);
  const [group, index] = selection.split('.').map(Number);
  const chosen = groups?.[group]?.fields[index];
  async function copy() {
    if (!chosen) return;
    try {
      await navigator.clipboard.writeText(chosen[1]);
      setStatus(`Copied ${chosen[0]}.`);
    } catch {
      valueBox.current?.focus();
      valueBox.current?.select();
      setStatus('Use your keyboard’s copy shortcut to copy the selected text.');
    }
  }
  return <div className="space-y-2">
    <Button variant="outline" className="w-full h-8 text-xs" aria-expanded={open} aria-controls="copy-profile-fields"
      onClick={() => { setSelection('0.0'); setStatus(''); setOpen(!open); }}>Copy from profile</Button>
    {open && <div id="copy-profile-fields" className="space-y-2 rounded-md border border-border p-2 text-xs">
      {loadFailed || groups?.length === 0 ? <>
        <p>{loadFailed ? 'Could not load your profile.' : 'Add a profile detail to copy it here.'}</p>
        <Button size="sm" variant="link" onClick={editProfile}>Open profile</Button>
      </> : !groups ? <p role="status">Loading profile…</p> : <>
        <label className="block">Profile detail
          <select className="mt-1 w-full rounded border border-input bg-background p-1.5" value={selection}
            onChange={event => { setSelection(event.target.value); setStatus(''); }}>
            {groups.map((item, g) => <optgroup key={item.label} label={item.label}>
              {item.fields.map(([label], i) => <option key={label} value={`${g}.${i}`}>{label}</option>)}
            </optgroup>)}
          </select>
        </label>
        <textarea ref={valueBox} readOnly aria-label="Value to copy" value={chosen?.[1] || ''} rows={2}
          className="w-full select-text rounded border border-input bg-background p-1.5" />
        <Button type="button" size="sm" onClick={copy} disabled={!chosen}>Copy value</Button>
        <p role="status" className="text-muted-foreground">{status}</p>
      </>}
    </div>}
  </div>;
}
