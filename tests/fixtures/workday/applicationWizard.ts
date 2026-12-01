// Representative external-candidate flow. Records what the employer would save on Next.
export function mountApplicationWizard(doc: Document) {
  const titles = ['My Information', 'My Experience', 'Application Questions', 'Voluntary Disclosures', 'Self Identify', 'Review'];
  const date = (part: string) => `<input data-automation-id="dateSection${part}-input" aria-label="${part}" inputmode="numeric" required>`;
  const pages = [
    `<label>First Name<input id="first" required data-automation-id="legalNameSection_firstName"></label>
     <label>Email<input id="email" type="email" required></label>
     <label>Country<select id="country"><option value="">Select One</option><option>Canada</option></select></label>
     <div data-automation-id="formField-phone-device-type"><label id="device-label">Phone Device Type</label>
       <button type="button" id="device" data-automation-id="phone-device-type" aria-haspopup="listbox" aria-controls="devices" aria-labelledby="device-label">Select One</button>
     </div>`,
    `<section data-automation-id="workExperienceSection"><div data-automation-id="workExperience-1">
       <label>Job Title<input id="title" required></label><label>Company<input id="employer"></label>
       <label>Role Description<textarea id="description"></textarea></label>
       <div data-automation-id="formField-startDate"><label>From</label><div>${date('Month')}${date('Year')}</div></div>
       <label>To<input id="end" type="month"></label><label>I currently work here<input type="checkbox" id="current"></label>
     </div></section>
     <section data-automation-id="educationSection"><div data-automation-id="education-1">
       <label>School or University<input id="school"></label><label>Degree<select id="degree"><option value="">Select One</option><option>Bachelor of Science</option></select></label>
     </div></section>
     <label>Resume / CV<input id="resume" type="file"></label>`,
    `<label>Earliest start date<input id="start" type="date" required></label>
     <label>Skills<select id="skills" multiple><option>Python</option><option>SQL</option><option>Java</option></select></label>
     <fieldset><legend>Which work schedules can you accept?</legend><label><input type="checkbox" name="schedule" value="days">Days</label><label><input type="checkbox" name="schedule" value="evenings">Evenings</label></fieldset>
     <fieldset><legend>Have you worked for this employer before?</legend><label><input type="radio" name="previous" value="yes">Yes</label><label><input type="radio" name="previous" value="no">No</label></fieldset>`,
    `<div data-automation-id="formField-disclosure"><label for="disclosure">Would you like to provide additional background?</label><textarea id="disclosure"></textarea></div>`,
    `<div data-automation-id="formField-identify"><label for="identify">Disability status</label><span data-automation-id="requiredStar">*</span><div><select id="identify"><option value="">Select One</option><option>I decline to answer</option></select></div></div>`,
    '<h2>Review</h2>'
  ];
  const state = { step: 0, submissions: 0, saved: [] as Record<string, string>[] };
  const render = () => {
    const final = state.step === pages.length - 1;
    doc.body.innerHTML = `<form role="search"><input type="search"></form>
      <h1 data-automation-id="jobTitle">Example internship</h1><ol><li aria-current="step">${titles[state.step]}</li></ol>
      <main data-automation-id="form-page">${pages[state.step]}</main>
      <button data-automation-id="pageFooterNextButton" type="${state.step === 3 ? 'submit' : 'button'}">${final ? 'Submit' : 'Save and Continue'}</button>`;
    doc.getElementById('identify')?.addEventListener('change', () => {
      if (doc.getElementById('note')) return;
      doc.querySelector('main')!.insertAdjacentHTML('beforeend', '<label>Additional comments<textarea id="note"></textarea></label>');
    });
    doc.getElementById('device')?.addEventListener('click', () => {
      const list = doc.createElement('ul');
      list.id = 'devices';
      list.setAttribute('role', 'listbox');
      list.innerHTML = '<li role="option">Mobile</li><li role="option">Home</li>';
      list.addEventListener('click', event => {
        doc.getElementById('device')!.textContent = (event.target as Element).textContent;
        list.remove();
      });
      doc.body.appendChild(list);
    });
    doc.querySelector('[data-automation-id="pageFooterNextButton"]')!.addEventListener('click', () => {
      if (final) { state.submissions++; return; }
      const fields = Array.from(doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('main input, main select, main textarea'));
      if (fields.some(el => !el.validity.valid)) return;
      const saved: Record<string, string> = {};
      if (doc.getElementById('device')) saved.device = doc.getElementById('device')!.textContent!;
      for (const el of fields) {
        if (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type) && !el.checked) continue;
        const k = el.id || el.name || el.getAttribute('data-automation-id')!;
        const v = el instanceof HTMLSelectElement ? Array.from(el.options).filter(o => o.selected).map(o => o.value).join('; ') : el.value;
        saved[k] = saved[k] ? saved[k] + '; ' + v : v;
      }
      state.saved.push(saved);
      state.step++;
      render();
    });
  };
  render();
  return state;
}

export const candidate = {
  contact: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.test', address: { country: 'Canada' } },
  skills: ['Python', 'SQL'],
  preferences: { availability: '2027-06-07' },
  experience: [{ company: 'Example Co', title: 'Researcher', summary: 'Built data tools.', startDate: 'September 2024', endDate: 'May 2026' }],
  education: [{ school: 'Example University', degree: 'Bachelor of Science' }]
};

export const savedAnswers = [
  { id: 'schedule', category: 'logistics', questionPatterns: ['Which work schedules can you accept?'], answer: 'Days; Evenings', autoFill: true },
  { id: 'previous', category: 'other', questionPatterns: ['Have you worked for this employer before?'], answer: 'No', autoFill: true }
];
