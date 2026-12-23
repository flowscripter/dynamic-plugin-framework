import path from "node:path";

const port = Number(process.argv[2] ?? 4517);
const origin = `http://localhost:${port}`;
const testsDir = path.resolve(import.meta.dir, "..");

async function buildModule(entrypoint: string): Promise<string> {
  const result = await Bun.build({
    entrypoints: [entrypoint],
    target: "browser",
  });
  if (!result.success) {
    throw new AggregateError(result.logs, `Failed to build ${entrypoint}`);
  }
  return result.outputs[0]!.text();
}

const harness = await buildModule(path.join(testsDir, "browser", "harness.ts"));
const plugin1 = await buildModule(
  path.join(testsDir, "fixtures", "ValidPlugin1.ts"),
);
const plugin2 = await buildModule(
  path.join(testsDir, "fixtures", "ValidPlugin2.ts"),
);

const PAGE = `<!DOCTYPE html>
<html>
  <head><title>dynamic-plugin-framework browser tests</title></head>
  <body><script type="module" src="/harness.js"></script></body>
</html>
`;

// Tokens whose vanishing plugin no longer serves, so parallel tests don't affect each other.
const vanished = new Set<string>();

function manifest(token: string) {
  return [
    {
      bundleUrl: `${origin}/plugins/plugin1.js`,
      extensionPoints: ["foo"],
      pluginData: { foo: "bar" },
      name: "plugin-1",
      version: "1.0.0",
    },
    {
      bundleUrl: `${origin}/plugins/plugin2.js`,
      extensionPoints: ["foo"],
      name: "plugin-2",
      version: "1.0.0",
      dependencies: [{ name: "plugin-1", versionRange: "^1.0.0" }],
    },
    {
      bundleUrl: `${origin}/vanishing/${token}/plugin.js`,
      extensionPoints: ["foo"],
      name: "vanishing",
      version: "1.0.0",
    },
  ];
}

function respond(body: string, contentType: string): Response {
  return new Response(body, {
    headers: { "Content-Type": contentType, "Cache-Control": "no-store" },
  });
}

const JS = "text/javascript";

Bun.serve({
  port,
  fetch(request) {
    const url = new URL(request.url);
    const parts = url.pathname.split("/");
    switch (url.pathname) {
      case "/":
        return respond(PAGE, "text/html");
      case "/harness.js":
        return respond(harness, JS);
      case "/plugins/plugin1.js":
        return respond(plugin1, JS);
      case "/plugins/plugin2.js":
        return respond(plugin2, JS);
      case "/manifest.json":
        return Response.json(
          manifest(url.searchParams.get("token") ?? "none"),
          {
            headers: { "Cache-Control": "no-store" },
          },
        );
    }
    if (
      parts[1] === "vanishing" &&
      parts[3] === "plugin.js" &&
      !vanished.has(parts[2]!)
    ) {
      return respond(plugin1, JS);
    }
    if (parts[1] === "vanish" && parts[2]) {
      vanished.add(parts[2]);
      return respond("ok", "text/plain");
    }
    return new Response("Not Found", { status: 404, statusText: "Not Found" });
  },
});

console.log(`Browser test server listening on ${origin}`);
