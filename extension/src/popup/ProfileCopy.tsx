import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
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
  profile.sets.forEach((set, i) => {
    const { phone, location, address } = set.data.contact;
    add(set.label || `Address ${i + 2}`, {
      Phone: phone, Location: location, 'Address line 1': address.line1, 'Address line 2': address.line2, City: address.city,
      'State or province': address.state, 'Postal code': address.postalCode, Country: address.country
    });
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
  const quickFields = groups?.find(group => group.label === 'Contact')?.fields
    .filter(([label]) => label === 'Full name' || label === 'Email') ?? [];

  async function copy(field: [string, string] | undefined, valueElement: HTMLElement | null) {
    if (!field) return;
    try {
      await navigator.clipboard.writeText(field[1]);
      setStatus(`Copied ${field[0]}.`);
    } catch {
      if (!valueElement?.isConnected) return;
      valueElement.focus();
      if (valueElement instanceof HTMLTextAreaElement) {
        valueElement.select();
      } else {
        const range = document.createRange();
        range.selectNodeContents(valueElement);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      setStatus('Use your keyboard’s copy shortcut to copy the selected text.');
    }
  }

  const hasMore = groups && groups.some(group => group.fields.some(field => !quickFields.includes(field)));
  return <section className="profile-copy">
    <button type="button" className="copy-toggle" aria-expanded={open} aria-controls="copy-profile-fields"
      onClick={() => { setSelection('0.0'); setStatus(''); setOpen(!open); }}>
      Copy from profile <ChevronDown aria-hidden="true" />
    </button>
    <div id="copy-profile-fields" hidden={!open}>
      {open && (loadFailed || groups?.length === 0 ? <>
        <p>{loadFailed ? 'Could not load your profile.' : 'Add a profile detail to copy it here.'}</p>
        <button type="button" className="copy-link" onClick={editProfile}>Open profile</button>
      </> : !groups ? <p role="status">Loading profile…</p> : <>
        {quickFields.map(([label, value]) =>
          <button key={label} type="button" className="copy-row" aria-label={`Copy ${label}`} onClick={event => copy([label, value], event.currentTarget.querySelector('small'))}>
            <span><strong>{label}</strong><small>{value}</small></span><span className="copy-word">Copy</span>
          </button>)}
        {hasMore && <details className="copy-more" open={quickFields.length === 0 || undefined}>
          <summary>Browse all profile details</summary>
          <label>Profile detail
            <select value={selection} onChange={event => { setSelection(event.target.value); setStatus(''); }}>
              {groups.map((item, g) => <optgroup key={item.label} label={item.label}>
                {item.fields.map(([label], i) => <option key={label} value={`${g}.${i}`}>{label}</option>)}
              </optgroup>)}
            </select>
          </label>
          <textarea ref={valueBox} readOnly aria-label="Value to copy" value={chosen?.[1] || ''} rows={2} />
          <button type="button" className="copy-link" onClick={() => copy(chosen, valueBox.current)} disabled={!chosen}>Copy value</button>
        </details>}
        <p role="status" className="copy-message">{status}</p>
      </>)}
    </div>
  </section>;
}
