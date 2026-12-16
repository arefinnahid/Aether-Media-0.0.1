import { build } from "esbuild";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export async function importTsxModule<T = Record<string, any>>(relativePathFromRoot: string): Promise<T> {
  const entry = resolve(process.cwd(), relativePathFromRoot);
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    jsx: "automatic",
    write: false,
  });
  const code = result.outputFiles[0].text;
  const cacheDir = resolve(process.cwd(), "node_modules/.aether-tsx-test");
  mkdirSync(cacheDir, { recursive: true });
  const outFile = join(cacheDir, `bundle-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(outFile, code, "utf8");
  try {
    return await import(pathToFileURL(outFile).href);
  } finally {
    rmSync(outFile, { force: true });
  }
}
