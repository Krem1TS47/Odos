import { describe, expect, it, vi } from 'vitest';
import { attachApplicationDocument, executeAutofill, fillFieldWithValue } from '../../extension/src/content/autofillEngine';
import { ReviewPanelController } from '../../extension/src/content/ui/panel';
import { type FormField } from '../../extension/src/content/adapters/types';
import { GenericAdapter } from '../../extension/src/content/adapters/generic';
import { documentForRole, roleForUpload } from '../../extension/src/core/applicationDocuments';
import { ProfileSchema, type StoredAnswer } from '../../extension/src/core/models';
import { OdosDatabase } from '../../extension/src/core/storage/db';
import { StorageRepository } from '../../extension/src/core/storage/repository';

const profile = ProfileSchema.parse({
  resumes: [
    { id: 'cv', fileName: 'engineering.pdf', isDefault: true },
    { id: 'cv2', fileName: 'research.pdf', role: 'resume' },
    { id: 'letter', fileName: 'motivation.pdf', role: 'cover_letter' }
  ],
  experience: [{ summary: 'I built Python and SQL pipelines to import meter readings.' }],
  preferences: { coverLetterTemplate: 'I would welcome an opportunity to discuss the work.' }
});
const bytes = new TextEncoder().encode('%PDF-test').buffer;
const documents = {
  resume: { id: 'cv2', fileName: 'research.pdf', fileType: 'application/pdf', data: bytes },
  cover_letter: { id: 'letter', fileName: 'motivation.pdf', fileType: 'application/pdf', data: bytes }
};
const payload = { profile, answers: [], documents, documentSelections: { resume: 'cv2', cover_letter: 'letter' } };

function input(label: string, kind = 'file', name = 'question') {
  const el = document.createElement(kind === 'textarea' ? 'textarea' : 'input');
  if (el instanceof HTMLInputElement) el.type = kind;
  el.id = name;
  const caption = document.createElement('label');
  caption.htmlFor = name;
  caption.textContent = label;
  document.body.replaceChildren(caption, el);
  return new GenericAdapter().discoverFields(document)[0];
}

describe('Application documents', () => {
  it.each([
    ['Upload résumé', 'resume'], ['Curriculum vitae', 'resume'], ['Cover letter', 'cover_letter'],
    ['Cover letter or résumé', 'other'], ['Academic transcript', 'other'], ['Upload document', 'other']
  ])('identifies the purpose of %s', (label, role) => {
    expect(roleForUpload({ label, name: 'file', id: 'upload' })).toBe(role);
  });

  it('prefers the visible role, only defaults a résumé, and declines orphaned or cross-role selections', () => {
    expect(roleForUpload({ label: 'Cover Letter', name: 'resume', id: 'resume' })).toBe('cover_letter');
    expect(documentForRole(profile, undefined, 'resume')?.id).toBe('cv');
    expect(documentForRole(profile, undefined, 'cover_letter')).toBeUndefined();
    for (const choice of [null, 'deleted', 'letter']) expect(documentForRole(profile, { resume: choice }, 'resume')).toBeUndefined();
  });

  it('attaches only the selected matching binary, preserves existing files and supports deliberate replacement', async () => {
    const field = input('Cover letter');
    await executeAutofill([field], { ...payload, documents: { cover_letter: { ...documents.cover_letter, id: 'other-id' } } });
    const files = () => (field.element as HTMLInputElement).files;
    expect(files()?.length).toBe(0);
    await executeAutofill([field], payload);
    expect(files()?.[0].name).toBe('motivation.pdf');
    const resume = input('Résumé');
    const first = { ...documents.resume, id: 'cv', fileName: 'engineering.pdf' };
    await executeAutofill([resume], { profile, answers: [], documents: { resume: first } });
    expect((resume.element as HTMLInputElement).files?.[0].name).toBe('engineering.pdf');
    const rediscovered = new GenericAdapter().discoverFields(document)[0];
    await executeAutofill([rediscovered], payload);
    expect((resume.element as HTMLInputElement).files?.[0].name).toBe('engineering.pdf');
    expect(attachApplicationDocument(rediscovered, payload).status).toBe('verified');
    expect((resume.element as HTMLInputElement).files?.[0].name).toBe('research.pdf');
  });

  it('gives Workday the chosen filename without injecting files and rejects incompatible types on other sites', async () => {
    const field = input('Cover letter');
    await executeAutofill([field], { ...payload, adapterId: 'workday' });
    expect(field).toMatchObject({ documentRole: 'cover_letter', documentFileName: 'motivation.pdf', statusReason: 'workday_upload_requires_human' });
    const el = field.element as HTMLInputElement;
    expect(el.files?.length).toBe(0);
    el.accept = '.docx';
    expect(attachApplicationDocument(field, payload).reason).toBe('document_type_rejected');
    expect(el.files?.length).toBe(0);
    expect(attachApplicationDocument(input('Transcript'), payload).reason).toBe('document_requires_human');
  });

  it('persists and validates choices independently for each application and keeps default selection within its role', async () => {
    const repo = new StorageRepository(new OdosDatabase(crypto.randomUUID()));
    const save = (fileName: string, role: 'resume' | 'cover_letter') => repo.saveResume(new Blob([bytes]), { label: fileName, fileName, role });
    const letter = await save('letter.pdf', 'cover_letter');
    const cv = await save('cv.pdf', 'resume');
    const job = async (title: string) => (await repo.prepareApplication({ title, company: 'Acme', url: 'https://example.org/jobs/' + title })).application!;
    const a = await job('engineer'), b = await job('scientist');
    expect(documentForRole(await repo.getProfile(), undefined, 'resume')?.id).toBe(cv);
    expect((await repo.setApplicationDocument(a.id, 'cover_letter', letter)).documentSelections).toEqual({ cover_letter: letter });
    expect((await repo.getApplication(b.id))?.documentSelections).toBeUndefined();
    await expect(repo.setApplicationDocument(a.id, 'resume', letter)).rejects.toThrow();
    await expect(repo.setDefaultResume(letter)).rejects.toThrow();
    await repo.deleteResume(cv);
    expect(documentForRole(await repo.getProfile(), undefined, 'resume')).toBeUndefined();
    await expect(repo.setApplicationDocument(a.id, 'resume', cv)).rejects.toThrow();
    expect((await repo.setApplicationDocument(a.id, 'resume', null)).documentSelections).toEqual({ resume: null, cover_letter: letter });
  });
});

describe('Reviewed essay drafts', () => {
  it('suggests only relevant text from the applicant and writes nothing before review', async () => {
    const q = 'Describe a project using SQL';
    for (const [question, expected] of [[q, profile.experience[0].summary], ['Cover letter', profile.preferences.coverLetterTemplate], ['Why are you interested in this role?', undefined]]) {
      const field = input(question!, 'textarea');
      const model = vi.fn();
      await executeAutofill([field], { profile, answers: [], semanticMatch: model });
      expect((field.element as HTMLTextAreaElement).value).toBe('');
      expect(field.suggestion?.text).toBe(expected);
      expect(field.statusReason).toBe(expected ? 'review_draft' : 'no_match');
      expect(model).not.toHaveBeenCalled();
    }
  });

  it('uses a saved draft only in its approved application, even when the record has autofill enabled', async () => {
    const q = 'Why are you interested in this role?';
    const saved: StoredAnswer = { id: 'essay', questionPatterns: [q], answer: 'I train engineers on this technology.', category: 'motivation', autoFill: true, scope: { kind: 'application', key: 'a' } };
    for (const applicationId of ['a', 'b']) {
      const field = input(q, 'textarea');
      await executeAutofill([field], { profile, answers: [saved], answerContext: { applicationId } });
      expect(field.suggestion?.text).toBe(applicationId === 'a' ? saved.answer : undefined);
      expect((field.element as HTMLTextAreaElement).value).toBe('');
    }
  });
});

describe('Application panel document and draft choices', () => {
  it('filters documents by role, persists the chosen résumé, shows the manual handoff and fills an essay only after the applicant edits it', async () => {
    const repo = new StorageRepository(new OdosDatabase(crypto.randomUUID()));
    await repo.saveProfile({ ...profile, resumes: [] });
    const save = (fileName: string, role: 'resume' | 'cover_letter') =>
      repo.saveResume(new Blob([bytes]), { label: fileName, fileName, role });
    const cv = await save('engineering.pdf', 'resume');
    const tailored = await save('research.pdf', 'resume');
    const letter = await save('letter.pdf', 'cover_letter');
    const currentProfile = await repo.getProfile();
    const { application } = await repo.prepareApplication({ company: 'Acme', title: 'Researcher', url: 'https://example.org/jobs/12' });
    document.body.innerHTML = '<label>Résumé<input type="file" id="resume"></label><label>Cover letter<input type="file" id="letter"></label><label>Describe a project using SQL<textarea id="essay"></textarea></label>';
    const fields = new GenericAdapter().discoverFields(document);
    const result = await executeAutofill(fields, { profile: currentProfile, answers: [], adapterId: 'workday' });
    const onChooseDocument = vi.fn(async (field: FormField, id: string | null) => {
      const role = roleForUpload(field);
      const saved = await repo.setApplicationDocument(application!.id, role, id);
      field.documentFileName = documentForRole(currentProfile, saved.documentSelections, role)?.fileName;
      return saved;
    });
    const panel = new ReviewPanelController({ ...result, job: { company: 'Acme' }, application, onConfirmSubmitted: vi.fn(),
      documents: currentProfile.resumes, onChooseDocument, onFillField: fillFieldWithValueForPanel });
    async function fillFieldWithValueForPanel(field: FormField, value: string) {
      return fillFieldWithValue(field, value);
    }
    panel.render();
    try {
      const shadow = (panel as unknown as { shadow: ShadowRoot }).shadow;
      const picker = (name: string) => shadow.querySelector<HTMLSelectElement>('select[aria-label="Document for ' + name + '"]')!;
      expect(Array.from(picker('Résumé').options, o => o.value)).toEqual(['', cv, tailored]);
      expect(Array.from(picker('Cover letter').options, o => o.value)).toEqual(['', letter]);
      const resume = picker('Résumé');
      resume.value = tailored;
      resume.dispatchEvent(new Event('change'));
      await vi.waitFor(() => expect(shadow.textContent).toContain('Choose research.pdf on the form.'));
      expect((await repo.getApplication(application!.id))?.documentSelections).toEqual({ resume: tailored });
      expect((document.querySelector('#resume') as HTMLInputElement).files?.length).toBe(0);
      const draft = shadow.querySelector<HTMLTextAreaElement>('.inline-answer textarea')!;
      expect(draft.value).toBe(profile.experience[0].summary);
      expect((document.querySelector('#essay') as HTMLTextAreaElement).value).toBe('');
      draft.value = 'My reviewed draft about SQL.\nIt has two paragraphs.';
      draft.closest('.inline-answer')!.querySelector<HTMLButtonElement>('[data-action="fill"]')!.click();
      await vi.waitFor(() => expect((document.querySelector('#essay') as HTMLTextAreaElement).value).toBe(draft.value));
    } finally {
      panel.destroy();
    }
  });
});
