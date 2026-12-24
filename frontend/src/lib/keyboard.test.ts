import { afterEach, describe, expect, it } from "vitest";
import { takesTyping } from "./keyboard";

const element = (html: string, selector: string) => {
  document.body.innerHTML = html;
  return document.querySelector(selector);
};

describe("takesTyping", () => {
  afterEach(() => document.body.replaceChildren());

  it.each([
    ["a text box", "<input id='x'>"],
    ["a browser dropdown", "<select id='x'></select>"],
    ["our dropdown, which is a button", "<button id='x' role='combobox'></button>"],
    ["an option in an open list", "<div role='listbox'><div id='x' role='option'></div></div>"],
  ])("keeps letters for %s", (_name, html) => expect(takesTyping(element(html, "#x"))).toBe(true));

  it("leaves them to page shortcuts anywhere else", () => {
    expect(takesTyping(element("<button id='x'></button>", "#x"))).toBe(false);
    expect(takesTyping(document.body)).toBe(false);
    expect(takesTyping(null)).toBe(false);
  });
});
