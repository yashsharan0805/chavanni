import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

/** Opens one of our dropdowns and picks an option by its visible text, as a person does. */
export async function pickOption(dropdown: HTMLElement, option: string | RegExp) {
  await userEvent.click(dropdown);
  await userEvent.click(await screen.findByRole("option", { name: option }));
}
