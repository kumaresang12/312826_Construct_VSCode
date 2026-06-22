/**
 * esbuild build script for the Canvas VS Code extension.
 *
 * Builds:
 * - Extension host: src/extension.ts to dist/extension.js (CJS, Node)
 * - Webviews: webview/<name>/index.tsx to dist/webview/<name>/index.js (IIFE, browser)
 *
 * Usage:
 * - node esbuild.js           — one-off build
 * - node esbuild.js --watch   — watch mode
 * - node esbuild.js --production — minified production bundle
 */

const esbuild = require("esbuild");
const { readdirSync, existsSync } = require("fs");
const path = require("path");

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

/** @type {import('esbuild').Plugin} */
const esbuildProblemMatcherPlugin = {
  name: "esbuild-problem-matcher",
  setup(build) {
    build.onStart(() => {
      console.log("[watch] build started");
    });
    build.onEnd((result) => {
      result.errors.forEach(({ text, location }) => {
        console.error(`\u2718 [ERROR] ${text}`);
        if (location == null) return;
        console.error(
          `    ${location.file}:${location.line}:${location.column}:`
        );
      });
      console.log("[watch] build finished");
    });
  },
};

/**
 * Discovers webview entry points by scanning webview/<name>/index.tsx.
 * @returns {string[]} Entry point paths relative to project root
 */
function discoverWebviewEntryPoints() {
  const webviewDir = path.join(__dirname, "webview");
  if (!existsSync(webviewDir)) {
    return [];
  }
  return readdirSync(webviewDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join("webview", d.name, "index.tsx"))
    .filter((p) => existsSync(p));
}

async function main() {
  const extensionCtx = await esbuild.context({
    entryPoints: ["src/extension.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    outfile: "dist/extension.js",
    external: ["vscode"],
    logLevel: "warning",
    // Prevent navigator global conflict in newer Node.js (code-server compatibility).
    // Node 21+ exposes navigator as a built-in global; Zod's schema init checks for
    // it and throws a PendingMigrationError. Explicitly undefine it for the extension
    // host bundle so the check is skipped.
    define: { "navigator": "undefined" },
    plugins: [esbuildProblemMatcherPlugin],
  });

  const webviewEntryPoints = discoverWebviewEntryPoints();
  let webviewCtx;

  if (webviewEntryPoints.length > 0) {
    webviewCtx = await esbuild.context({
      entryPoints: webviewEntryPoints,
      bundle: true,
      format: "iife",
      minify: production,
      sourcemap: false, // avoid TrustedScript/CSP issues in Cursor webview
      sourcesContent: false,
      platform: "browser",
      outdir: "dist/webview",
      jsx: "automatic",
      loader: { ".ttf": "dataurl" },
      logLevel: "warning",
      plugins: [esbuildProblemMatcherPlugin],
    });
  }

  if (watch) {
    await extensionCtx.watch();
    if (webviewCtx) {
      await webviewCtx.watch();
    }
    // Ensure resources are available in dist during watch builds
    const resourcesSrc = path.join(__dirname, 'resources');
    const resourcesDest = path.join(__dirname, 'dist', 'resources');
    if (existsSync(resourcesSrc)) {
      try {
        require('fs').cpSync(resourcesSrc, resourcesDest, { recursive: true });
        console.log('[watch] copied resources to dist/resources');
      } catch (e) {
        console.warn('[watch] failed copying resources to dist:', e?.message ?? e);
      }
    }
  } else {
    await extensionCtx.rebuild();
    await extensionCtx.dispose();
    if (webviewCtx) {
      await webviewCtx.rebuild();
      await webviewCtx.dispose();
    }

    // Copy the resources folder into dist so packaged extension has static assets
    const resourcesSrc = path.join(__dirname, 'resources');
    const resourcesDest = path.join(__dirname, 'dist', 'resources');
    if (existsSync(resourcesSrc)) {
      try {
        require('fs').cpSync(resourcesSrc, resourcesDest, { recursive: true });
        console.log('[build] copied resources to dist/resources');
      } catch (e) {
        console.warn('[build] failed copying resources to dist:', e?.message ?? e);
      }
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
