import { test, expect } from "../fixtures";
import { reset, adminLogin, createLetter } from "./helpers";

test.describe("Letters", () => {
  test.beforeEach(async () => {
    await reset();
  });

  test("S7 Admin duplicates a letter", async ({ page }) => {
    const title = "Quarterly update";
    await adminLogin(page);
    await createLetter(page, title, "Numbers for the quarter.", "Alice");

    const original = page.getByRole("row").filter({ hasText: title }).filter({ hasNotText: "Copy of" });
    await expect(original).toBeVisible();
    await original.getByRole("button", { name: "Duplicate" }).click();

    const copy = page.getByRole("row").filter({ hasText: `Copy of ${title}` });
    await expect(copy).toBeVisible();
    await expect(copy).toContainText(/draft/i);
    await expect(copy).toContainText("Alice Portal");

    // Original is unchanged.
    await expect(original).toHaveCount(1);
    await expect(original).toContainText(/draft/i);
    await expect(original).toContainText("Alice Portal");
  });
});
