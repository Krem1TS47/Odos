import YAML from 'yaml';
import type { Profile, StoredAnswer } from '../models';

function snakeKeys(record: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [
    key.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase()), value
  ]));
}

export function exportProfileToYaml(profile: Profile, defaultResumeFileName?: string): string {
  const resumes = profile.resumes.filter(doc => (doc.role ?? 'resume') === 'resume');
  const resume = defaultResumeFileName || resumes.find(r => r.isDefault)?.fileName || resumes[0]?.fileName;
  return YAML.stringify({
    schema_version: profile.schemaVersion,
    contact: { ...snakeKeys(profile.contact), address: snakeKeys(profile.contact.address) },
    work_authorization: snakeKeys(profile.workAuthorization),
    preferences: snakeKeys(profile.preferences),
    education: profile.education.map(snakeKeys),
    experience: profile.experience.map(snakeKeys),
    skills: profile.skills,
    resumes: {
      default: resume ? (resume.startsWith('resumes/') ? resume : `resumes/${resume}`) : undefined,
      files: profile.resumes.map(snakeKeys)
    }
  });
}

export function exportAnswersToYaml(answers: StoredAnswer[]): string {
  return YAML.stringify({
    answers: answers.map(({ questionPatterns, autoFill, ...record }) => ({
      ...record, patterns: questionPatterns, autofill: autoFill
    }))
  });
}
