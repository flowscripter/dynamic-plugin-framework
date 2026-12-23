import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SHARED_PACKAGE = "@flowscripter-test/compiled-shared";
const SRC_DIR = path.resolve(import.meta.dir, "../../src");
const BUILD_TIMEOUT_MS = 120_000;

interface HostOutput {
  isValidPlugin: boolean;
  error?: string;
  instanceOf?: boolean;
}

async function run(cmd: string[], cwd: string): Promise<string> {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(
      `${cmd.join(" ")} exited with ${exitCode}\n${stdout}\n${stderr}`,
    );
  }
  return stdout;
}

describe("Compiled host executable Tests", () => {
  let tempDir: string;
  let hostExecutable: string;
  let pluginBundle: string;
  let server: ReturnType<typeof Bun.serve>;

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "compiled-host-"));
    const buildDir = path.join(tempDir, "build");
    const packageDir = path.join(
      buildDir,
      "node_modules",
      ...SHARED_PACKAGE.split("/"),
    );
    await mkdir(packageDir, { recursive: true });
    await Bun.write(
      path.join(packageDir, "package.json"),
      JSON.stringify({
        name: SHARED_PACKAGE,
        version: "1.2.0",
        type: "module",
        main: "index.js",
      }),
    );
    await Bun.write(
      path.join(packageDir, "index.js"),
      "export class SharedError extends Error {}\n",
    );

    await Bun.write(
      path.join(buildDir, "plugin.ts"),
      `import { SharedError } from "${SHARED_PACKAGE}";
export default {
  sharedModules: { "${SHARED_PACKAGE}": "^1.0.0" },
  extensionDescriptors: [
    { extensionPoint: "foo", factory: { create: () => Promise.resolve(new SharedError()) } },
  ],
};
`,
    );
    await run(
      [
        process.execPath,
        "build",
        "plugin.ts",
        "--target=bun",
        `--external=${SHARED_PACKAGE}`,
        "--outfile=dist/plugin.js",
      ],
      buildDir,
    );
    pluginBundle = await Bun.file(
      path.join(buildDir, "dist", "plugin.js"),
    ).text();

    await Bun.write(
      path.join(buildDir, "host.ts"),
      `import * as shared from "${SHARED_PACKAGE}";
import loadPlugin from ${JSON.stringify(path.join(SRC_DIR, "plugin_manager", "util", "PluginLoader.ts"))};
import { registerSharedModules } from ${JSON.stringify(path.join(SRC_DIR, "shared", "SharedModules.ts"))};

const [url, cacheDir, mode] = process.argv.slice(2);
if (mode === "register") {
  registerSharedModules({ "${SHARED_PACKAGE}": { version: "1.2.0", exports: shared } });
}
const result = await loadPlugin(url!, cacheDir!, "repo");
let instanceOf: boolean | undefined;
if (result.isValidPlugin) {
  const extension = await result.plugin!.extensionDescriptors[0]!.factory.create();
  instanceOf = extension instanceof shared.SharedError;
}
console.log(JSON.stringify({ isValidPlugin: result.isValidPlugin, error: result.error?.message, instanceOf }));
`,
    );
    hostExecutable = path.join(
      buildDir,
      process.platform === "win32" ? "host.exe" : "host",
    );
    await run(
      [
        process.execPath,
        "build",
        "host.ts",
        "--compile",
        `--outfile=${hostExecutable}`,
      ],
      buildDir,
    );

    server = Bun.serve({
      port: 0,
      fetch: (req) =>
        new URL(req.url).pathname === "/plugin.js"
          ? new Response(pluginBundle, {
              headers: { "content-type": "text/javascript" },
            })
          : new Response("not found", { status: 404 }),
    });
  }, BUILD_TIMEOUT_MS);

  afterAll(async () => {
    await server?.stop(true);
    await rm(tempDir, { recursive: true, force: true });
  });

  async function runHost(cacheName: string, mode: string): Promise<HostOutput> {
    const cacheDir = path.join(tempDir, "fetched", cacheName);
    await mkdir(cacheDir, { recursive: true });
    const stdout = await run(
      [
        hostExecutable,
        `http://localhost:${server.port}/plugin.js`,
        cacheDir,
        mode,
      ],
      cacheDir,
    );
    return JSON.parse(stdout.trim()) as HostOutput;
  }

  test("Bundle keeps the shared package as a bare import", () => {
    const imports = new Bun.Transpiler({ loader: "js" }).scanImports(
      pluginBundle,
    );
    expect(imports.map((i) => i.path)).toContain(SHARED_PACKAGE);
  });

  test(
    "Registered shared module is supplied to a fetched bundle and shares class identity",
    async () => {
      const output = await runHost("registered", "register");

      expect(output.error).toBeUndefined();
      expect(output.isValidPlugin).toBeTrue();
      expect(output.instanceOf).toBeTrue();
    },
    BUILD_TIMEOUT_MS,
  );

  test(
    "Unregistered shared module is rejected by the preflight",
    async () => {
      const output = await runHost("unregistered", "none");

      expect(output.isValidPlugin).toBeFalse();
      expect(output.error).toEqual(
        `Plugin from http://localhost:${server.port}/plugin.js imports '${SHARED_PACKAGE}' which is not provided by the host (register it with registerSharedModules)`,
      );
    },
    BUILD_TIMEOUT_MS,
  );
});
