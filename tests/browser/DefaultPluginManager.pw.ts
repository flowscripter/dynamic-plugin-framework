import { expect, test } from "@playwright/test";
import type {} from "./harness.ts";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector("body[data-ready]", { state: "attached" });
});

test("loads, registers and instantiates through UrlListPluginRepository", async ({
  page,
}) => {
  const greetings = await page.evaluate(async () => {
    const { DefaultPluginManager, UrlListPluginRepository, sayHelloAll } =
      window.harness;
    const repository = new UrlListPluginRepository(
      new Set([
        {
          url: `${location.origin}/plugins/plugin1.js`,
          extensionPoints: ["foo"],
        },
        {
          url: `${location.origin}/plugins/plugin2.js`,
          extensionPoints: ["foo"],
        },
      ]),
    );
    return sayHelloAll(new DefaultPluginManager([repository]));
  });
  expect(greetings).toEqual(["hello", "hello again"]);
});

test("loads, registers and instantiates through HttpManifestPluginRepository", async ({
  page,
}) => {
  const greetings = await page.evaluate(async () => {
    const { DefaultPluginManager, manifestRepository, sayHelloAll } =
      window.harness;
    return sayHelloAll(
      new DefaultPluginManager([manifestRepository("default-manager")]),
    );
  });
  expect(greetings).toEqual(["hello", "hello", "hello again"]);
});
