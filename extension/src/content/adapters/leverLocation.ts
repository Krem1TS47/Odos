import { waitForCondition } from '../../core/dom';
import { pointerClick, typeIntoSearchInput } from '../../core/filler';
import type { FormField } from './types';

// Lever's public retrieveLocations.js writes JSON only after choosing a result.
// The visible input holds provisional search text until that selection is made.
export function configureLeverLocation(field: FormField): void {
  field.committedControl = undefined;
  const input = field.element;
  if (!(input instanceof HTMLInputElement) || !input.matches('input.location-input[name="location"]')) return;
  const wrapper = input.closest('.application-field');
  const results = wrapper?.querySelector<HTMLElement>('.dropdown-results');
  if (!wrapper || !results) return;
  // The employer can replace the hidden input or result list independently.
  const backing = () => wrapper.querySelector<HTMLInputElement>('input[type="hidden"][name="selectedLocation"]');
  if (!backing()) return;
  const read = () => {
    try {
      const name = JSON.parse(backing()?.value || 'null')?.name;
      return typeof name === 'string' && name === input.value ? name : '';
    } catch { return ''; }
  };

  field.type = 'combobox';
  field.optionSource = results;
  field.committedControl = {
    read,
    async write(desired) {
      const query = desired.split(',')[0].trim();
      typeIntoSearchInput(input, query);
      if (!query) {
        input.blur();
        return { value: '', status: !read() && !backing()?.value ? 'verified' : 'unverified', reason: 'location_cleared' };
      }
      input.dispatchEvent(new KeyboardEvent('keydown', { key: query.slice(-1), bubbles: true }));
      const normalize = (text: string) => text.normalize('NFC').trim().toLocaleLowerCase().replace(/\s*,\s*/g, ', ');
      const wanted = normalize(desired);
      let option: HTMLElement | undefined;
      await waitForCondition(() => {
        if (!input.isConnected || input.value !== query) return true;
        const matches = Array.from(wrapper.querySelectorAll<HTMLElement>('.dropdown-results .dropdown-location'))
          .filter(row => normalize(row.textContent || '') === wanted);
        if (matches.length === 1) option = matches[0];
        return Boolean(option);
      }, 1600, 50);
      if (!input.isConnected || input.value !== query) return { status: 'unverified', reason: 'location_changed' };
      if (option?.isConnected) pointerClick(option);
      input.blur();
      const value = read();
      return value && normalize(value) === wanted
        ? { status: 'verified', value, reason: 'location_selected' }
        : { status: 'unverified', value: desired, reason: 'location_needs_selection' };
    }
  };
}
