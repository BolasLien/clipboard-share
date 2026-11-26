import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const srcPath = resolve(root, "node_modules/qrcode-generator/dist/qrcode.js");
const outPath = resolve(root, "public/vendor/qrcode.js");

const raw = readFileSync(srcPath, "utf8");
mkdirSync(dirname(outPath), { recursive: true });

// 包裝成乾淨的瀏覽器 ES Module（不依賴全域變數、不需 inline script）
const esm = `// Bundled from qrcode-generator (MIT License) for local offline QR generation\nconst module = { exports: {} };\nconst exports = module.exports;\n${raw}\nexport default module.exports;\n`;
writeFileSync(outPath, esm, "utf8");
console.log("Wrote", outPath);
