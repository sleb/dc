import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** The axe tags the matrix runs (LLD 7 section 11.3): WCAG 2.0/2.1 A and AA, including colour contrast. */
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] as const;

export type Scheme = "light" | "dark";

/**
 * Scans the current screen in light and dark at the project's viewport (1280 desktop, 390 Pixel 7), with reduced motion,
 * and fails on any serious or critical violation. The screen's `data-screen` is part of the failure message, never any
 * card text or player name.
 */
export async function scan(page: Page, label: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const scheme of ["light", "dark"] as const) {
    await page.evaluate((theme) => {
      document.documentElement.dataset["theme"] = theme;
    }, scheme);
    const results = await new AxeBuilder({ page }).withTags([...AXE_TAGS]).analyze();
    const violations = results.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) }));
    expect(violations, `${label} (${scheme})`).toEqual([]);
  }
  await page.evaluate(() => {
    delete document.documentElement.dataset["theme"];
  });
}
