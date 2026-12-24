import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";

export interface OverflowResult {
  scrollWidth: number;
  innerWidth: number;
  offenders: string[];
}

/** Elements sticking out of the viewport that are not clipped inside their own scroll box. */
export async function measureSidewaysOverflow(page: Page): Promise<OverflowResult> {
  return await page.evaluate(() => {
    const vw = window.innerWidth;
    const offenders: string[] = [];
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      if (
        el.closest(".sr-only") ||
        el.classList.contains("sr-only") ||
        el.tagName === "SCRIPT" ||
        el.tagName === "STYLE" ||
        el.tagName === "LINK"
      ) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right <= vw + 1 && rect.left >= -1) continue;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      let insideScrollBox = false;
      let p = el.parentElement;
      while (p && p !== document.body) {
        const ps = getComputedStyle(p);
        const clipsX = ps.overflowX !== "visible";
        const clipsY = ps.overflowY !== "visible";
        if (clipsX || clipsY) {
          const pr = p.getBoundingClientRect();
          if (pr.right <= vw + 1 && pr.left >= -1) {
            insideScrollBox = true;
            break;
          }
        }
        p = p.parentElement;
      }
      if (insideScrollBox) continue;
      const cls = typeof (el as HTMLElement).className === "string" ? (el as HTMLElement).className : "";
      offenders.push(
        `${el.tagName.toLowerCase()} ${cls.slice(0, 100)} left=${Math.round(rect.left)} right=${Math.round(rect.right)} text=${(el.textContent || "").trim().slice(0, 70)}`
      );
    }
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: vw,
      offenders: offenders.slice(0, 12),
    };
  });
}

export async function addOverflowFailures(
  page: Page,
  label: string,
  failures: string[]
): Promise<void> {
  const result = await measureSidewaysOverflow(page);
  if (result.scrollWidth > result.innerWidth + 1) {
    failures.push(
      `${label}: page scrolls sideways (scrollWidth ${result.scrollWidth} > innerWidth ${result.innerWidth})`
    );
  }
  for (const offender of result.offenders) {
    failures.push(`${label}: element sticks out: ${offender}`);
  }
}

export async function addAxeFailures(
  page: Page,
  label: string,
  failures: string[]
): Promise<void> {
  const results = await new AxeBuilder({ page })
    // Base UI's invisible focus guards: they take focus only to pass it to the next control.
    .exclude("[data-base-ui-focus-guard]")
    .options({
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    })
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical"
  );
  for (const violation of serious) {
    const targets = violation.nodes
      .slice(0, 3)
      .map((n) => n.target.join(" "))
      .join("; ");
    failures.push(
      `${label}: axe ${violation.impact} ${violation.id} (${violation.nodes.length} node${
        violation.nodes.length === 1 ? "" : "s"
      }): ${targets}`
    );
  }
}

/** The words of every option in one of our dropdowns. Opens it, reads it and closes it again. */
export async function optionNames(dropdown: Locator): Promise<string[]> {
  const options = dropdown.page().getByRole("listbox").getByRole("option");
  await dropdown.click();
  await options.first().waitFor();
  const names = (await options.allTextContents()).map((name) => name.trim());
  await dropdown.page().keyboard.press("Escape");
  await options.first().waitFor({ state: "hidden" });
  return names;
}

/** Picks an option in one of our dropdowns by its words or its position, as a person does. */
export async function choose(dropdown: Locator, option: string | RegExp | number): Promise<void> {
  const options = dropdown.page().getByRole("listbox").getByRole("option");
  await dropdown.click();
  await (typeof option === "number"
    ? options.nth(option)
    : options.filter({ hasText: option }).first()
  ).click();
  await options.first().waitFor({ state: "hidden" });
}
