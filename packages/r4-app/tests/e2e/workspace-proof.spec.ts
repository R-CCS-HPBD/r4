import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const widths = [360, 768, 1280, 1600] as const;

for (const width of widths) {
  test(`RW-1 conversation is responsive and accessible at ${width}px in both themes`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.setViewportSize({ width, height: width < 700 ? 900 : 960 });
    await page.goto("/app/next/rw1");
    await expect(page.getByText("Residual fit · station comparison", { exact: true }).first()).toBeVisible();
    await expect(page.locator("table thead")).toContainText("rms (s)");
    await expect(page.locator("table tbody")).toContainText("ST01");

    for (const theme of ["dark", "light"] as const) {
      if (theme === "light") await page.getByRole("button", { name: "Switch to light theme", exact: true }).click();
      const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(accessibility.violations, JSON.stringify(accessibility.violations, null, 2)).toEqual([]);
      await testInfo.attach(`conversation-${theme}-${width}`, {
        body: await page.screenshot({ path: testInfo.outputPath(`conversation-${theme}-${width}.png`), fullPage: false }),
        contentType: "image/png",
      });
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
    expect(errors).toEqual([]);
  });
}

test("commands are intercepted without inventing a turn, tool execution or history", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.goto("/app/next/rw1");
  const userRows = await page.locator(".rw1-message-user").count();
  await page.getByRole("textbox", { name: "Message the contract fixture" }).fill("Show the residual report");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "turn.queue" })).toContainText("nothing executed");
  await expect(page.locator(".rw1-message-user")).toHaveCount(userRows);
  await page.locator('.rw1-block[data-kind="task"]').click();
  await expect(page.getByText("Child task thread · fxagent00001", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "1-D ak135", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "question.answer" })).toContainText("1-D ak135");
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  await testInfo.attach("task-thread", { body: await page.screenshot({ path: testInfo.outputPath("task-thread.png") }), contentType: "image/png" });
});

test("Model Services and Workflow Workbench expose contracts rather than simulated success", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.goto("/app/next/rw1");
  await page.getByRole("button", { name: /Model Services/ }).click();
  await expect(page.getByRole("heading", { name: "Capability before model names" })).toBeVisible();
  await expect(page.getByText("no public /v1/audio/transcriptions", { exact: false })).toBeVisible();
  await testInfo.attach("model-services", { body: await page.screenshot({ path: testInfo.outputPath("model-services.png"), fullPage: true }), contentType: "image/png" });
  await page.getByRole("button", { name: /Workflows/ }).click();
  await expect(page.getByText("not a valid signed plan or execution receipt", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Commit requires real plan" })).toBeDisabled();
  await testInfo.attach("workflow-workbench", { body: await page.screenshot({ path: testInfo.outputPath("workflow-workbench.png"), fullPage: true }), contentType: "image/png" });
});
