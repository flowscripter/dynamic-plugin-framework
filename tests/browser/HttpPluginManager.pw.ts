import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type {} from "./harness.ts";

async function open(page: Page): Promise<void> {
  await page.goto("/");
  await page.waitForSelector("body[data-ready]", { state: "attached" });
}

function listInstalled(page: Page, token: string): Promise<string[]> {
  return page.evaluate(async (token) => {
    const names: string[] = [];
    for await (const d of window.harness
      .httpPluginManager(token)
      .listInstalled()) {
      names.push(d.name);
    }
    return names.sort();
  }, token);
}

function install(
  page: Page,
  token: string,
  name: string,
  includeDependencies = false,
) {
  return page.evaluate(
    async ([token, name, includeDependencies]) => {
      const manager = window.harness.httpPluginManager(token);
      for await (const d of manager.search({})) {
        if (d.name === name) {
          await manager.install(d, { includeDependencies });
          return;
        }
      }
      throw new Error(`${name} is not in the manifest`);
    },
    [token, name, includeDependencies] as const,
  );
}

function uninstall(page: Page, token: string, name: string) {
  return page.evaluate(
    async ([token, name]) => {
      const manager = window.harness.httpPluginManager(token);
      for await (const d of manager.listInstalled()) {
        if (d.name === name) {
          await manager.uninstall(d.pluginId);
          return;
        }
      }
      throw new Error(`${name} is not installed`);
    },
    [token, name] as const,
  );
}

function sayHelloInstalled(page: Page, token: string): Promise<string[]> {
  return page.evaluate(
    (token) =>
      window.harness.sayHelloAll(window.harness.httpPluginManager(token)),
    token,
  );
}

let token: string;

test.beforeEach(async ({ page }) => {
  token = randomUUID();
  await open(page);
});

test("an installed plugin survives a reload, imported from its original URL", async ({
  page,
  baseURL,
}) => {
  await install(page, token, "plugin-1");

  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.reload();
  await page.waitForSelector("body[data-ready]", { state: "attached" });

  expect(await listInstalled(page, token)).toEqual(["plugin-1"]);
  expect(await sayHelloInstalled(page, token)).toEqual(["hello"]);
  expect(requests).toContain(`${baseURL}/plugins/plugin1.js`);
  expect(
    requests.filter(
      (url) => url.startsWith("blob:") || url.startsWith("data:"),
    ),
  ).toEqual([]);

  await uninstall(page, token, "plugin-1");
  await page.reload();
  await page.waitForSelector("body[data-ready]", { state: "attached" });
  expect(await listInstalled(page, token)).toEqual([]);
  expect(await sayHelloInstalled(page, token)).toEqual([]);
});

test("installs dependencies and refuses to uninstall a dependency first", async ({
  page,
}) => {
  await install(page, token, "plugin-2", true);
  expect(await listInstalled(page, token)).toEqual(["plugin-1", "plugin-2"]);

  await expect(uninstall(page, token, "plugin-1")).rejects.toThrow(
    "depends on it",
  );

  await uninstall(page, token, "plugin-2");
  await uninstall(page, token, "plugin-1");
  expect(await listInstalled(page, token)).toEqual([]);
});

test("a plugin whose URL no longer serves stays listed and fails to load", async ({
  page,
  baseURL,
}) => {
  await install(page, token, "vanishing");
  await page.request.get(`/vanish/${token}`);
  await page.reload();
  await page.waitForSelector("body[data-ready]", { state: "attached" });

  const url = `${baseURL}/vanishing/${token}/plugin.js`;
  expect(await listInstalled(page, token)).toEqual(["vanishing"]);

  const result = await page.evaluate(async (url) => {
    const { isValidPlugin, error } = await window.harness.loadPlugin(url);
    return { isValidPlugin, message: error?.message };
  }, url);
  expect(result.isValidPlugin).toBe(false);
  expect(result.message).toContain(`Failed to import plugin from ${url}`);

  expect(await sayHelloInstalled(page, token)).toEqual([]);
});
