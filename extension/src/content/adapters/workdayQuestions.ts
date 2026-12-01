import { inventoryQuestions } from './questionInventory';
import type { FormField } from './types';

export function inventoryWorkdayQuestions(form: Element, fields: FormField[]): FormField[] {
  return inventoryQuestions(form, fields, {
    groups: '[data-automation-id^="formField-"]',
    prompts: '[data-automation-id="formLabel"]',
    required: '[data-automation-id="requiredStar"]'
  });
}
