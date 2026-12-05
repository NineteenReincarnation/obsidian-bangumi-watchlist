import { build, context } from "esbuild";

const watch = process.argv.includes("--watch");
const options = {
  entryPoints: ["src/main.ts"],
  bundle: true,
  platform: "browser",
  format: "cjs",
  target: "es2022",
  external: ["obsidian"],
  outfile: "main.js",
  minify: !watch,
  sourcemap: watch ? "inline" : false,
};

if (watch) {
  await (await context(options)).watch();
} else {
  await build(options);
}
