import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");
const INDEX = path.join(ROOT, "index.ts");

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "browser-bundle-test-"));
});

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe("Browser bundle", () => {
  test("a module importing the main entry point builds with --target browser", async () => {
    const entry = path.join(tmpDir, "entry.ts");
    await Bun.write(
      entry,
      `import * as framework from ${JSON.stringify(INDEX)};\nconsole.log(Object.keys(framework));\n`,
    );

    const result = await Bun.build({
      entrypoints: [entry],
      target: "browser",
      outdir: path.join(tmpDir, "out"),
      throw: false,
    });

    expect(result.logs.map((log) => log.message)).toEqual([]);
    expect(result.success).toBeTrue();
  });

  test("no default import of node:os is left in src/", async () => {
    const files = (await readdir(path.join(ROOT, "src"), { recursive: true })).filter((f) =>
      f.endsWith(".ts"),
    );
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      const source = await Bun.file(path.join(ROOT, "src", file)).text();
      if (/import\s+\w+\s+from\s+["']node:os["']/.test(source)) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("importing the main entry point does not touch IndexedDB", async () => {
    const script = `
      Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        get() {
          throw new Error("indexedDB was touched");
        },
      });
      await import(${JSON.stringify(INDEX)});
      console.log("imported");
    `;
    const proc = Bun.spawn([process.execPath, "-e", script], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(stderr).toBe("");
    expect(stdout.trim()).toBe("imported");
    expect(exitCode).toBe(0);
  });
});
