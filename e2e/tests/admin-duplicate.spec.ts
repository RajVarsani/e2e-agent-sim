import { test, expect } from "../fixtures";
import { reset, adminLogin, createLetter } from "./helpers";

test.describe("Admin", () => {
  test.beforeEach(async () => { await reset(); });

  test("Duplicate creates a draft copy of a letter", async ({ page }) => {
    await adminLogin(page);
    await createLetter(page, "Quarterly update", "Numbers are up.", "Alice");
    await page.getByRole("row").filter({ hasText: "Quarterly update" }).getByRole("button", { name: "Duplicate" }).click();
    const copy = page.getByRole("row").filter({ hasText: "Copy of Quarterly update" });
    await expect(copy).toBeVisible();
    await expect(copy.getByRole("cell", { name: "draft" })).toBeVisible();
    await expect(copy.getByRole("cell", { name: "Alice Portal" })).toBeVisible();
  });
});
