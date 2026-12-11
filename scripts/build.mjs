import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const assets = new Map([
  ["/resume-assets/pdf.mjs", ["node_modules/pdfjs-dist/legacy/build/pdf.min.mjs", "text/javascript"]],
  ["/resume-assets/pdf.worker.mjs", ["node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs", "text/javascript"]],
  ["/resume-assets/fflate.mjs", ["node_modules/fflate/esm/browser.js", "text/javascript"]],
  ["/resume-assets/pdf-license.txt", ["node_modules/pdfjs-dist/LICENSE", "text/plain"]],
  ["/resume-assets/fflate-license.txt", ["node_modules/fflate/LICENSE", "text/plain"]],
]);
const entries = await Promise.all([...assets].map(async ([url, [path, type]]) =>
  [url, { type, content: await readFile(path, "utf8") }]));
const source = await readFile("worker/index.js", "utf8");
const marker = "const RESUME_ASSETS = {};";
if (!source.includes(marker)) throw new Error("Missing résumé asset marker in the worker.");
const worker = source.replace(marker, () => "const RESUME_ASSETS = " + JSON.stringify(Object.fromEntries(entries)) + ";");
await Promise.all([mkdir("dist/server", { recursive: true }), mkdir("dist/.openai", { recursive: true })]);
await Promise.all([
  writeFile("dist/server/index.js", worker),
  copyFile("worker/experience.js", "dist/server/experience.js"),
  copyFile("worker/discovery.js", "dist/server/discovery.js"),
  copyFile(".openai/hosting.json", "dist/.openai/hosting.json"),
]);
