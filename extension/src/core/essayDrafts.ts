import { contentTokens, findBestStoredAnswer } from './answerMatcher';
import type { Profile, StoredAnswer } from './models';
import type { FormField } from '../content/adapters/types';

const narrative = /\b(?:why (?:do|would|are|did|should)|tell (?:us|me) (?:about|why|how)|describe|explain|give (?:us )?an example|provide an example|what (?:interests|motivates|excites|attracts|makes|inspires|would you bring)|how (?:have|did|would) you (?:approach|handle|manage|use|build|implement)|share (?:an? example|your experience|a time)|why this (?:job|role|company)|why you|statement of (?:interest|purpose)|cover letter|letter of motivation|personal statement|additional (?:information|comments|background))\b/i;
const legalOrSensitive = /\b(?:sponsor(?:ship)?|visas?|authori[sz](?:ed|ation)|ethnic(?:ity)?|disabilit(?:y|ies)|veteran|conviction|criminal|salary|compensation|accommodation)\b/i;

export function isEssayQuestion(field: FormField): boolean {
  return !field.repeatSection && (field.type === 'textarea' || field.type === 'text') &&
    narrative.test(field.label) && !legalOrSensitive.test(field.label);
}

const genericWords = new Set(contentTokens('describe explain example examples tell experience experiences skills your relevant work project projects background role position job employer responsibilities previous professional share time achievement application interested employer company years using give us provided and information'));

export function reviewableDraft(question: string, profile: Profile, scopedAnswers: StoredAnswer[]): { text: string; answerId?: string } | undefined {
  const saved = findBestStoredAnswer(question, scopedAnswers);
  if (saved && saved.score >= 0.85 && saved.answer.answer.trim()) return { text: saved.answer.answer, answerId: saved.answer.id };
  if (/\bcover letter|letter of motivation\b/i.test(question)) {
    const text = profile.preferences.coverLetterTemplate.trim();
    return text ? { text } : undefined;
  }
  if (!/\b(?:experience|example|project|worked|built|used|implemented|skills?|achievement)\b/i.test(question)) return undefined;
  const topics = contentTokens(question).filter(token => !genericWords.has(token));
  if (!topics.length) return undefined;
  const matches = profile.experience.filter(row => row.summary.trim()).map(row => {
    const evidence = new Set(contentTokens(row.summary));
    return { text: row.summary.trim(), score: topics.filter(topic => evidence.has(topic)).length };
  }).filter(match => match.score > 0).sort((a, b) => b.score - a.score);
  return matches[0] ? { text: matches[0].text } : undefined;
}
