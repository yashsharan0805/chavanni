/**
 * Whether letters typed now belong to this element, so page shortcuts must leave them alone. Our
 * dropdowns are buttons that jump to an option as you type, so they count along with text boxes.
 */
export function takesTyping(el: Element | null): boolean {
  return Boolean(
    el?.closest(
      "input, textarea, select, [contenteditable='true'], [role='combobox'], [role='listbox'], [role='menu']"
    )
  );
}
