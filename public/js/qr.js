// 純本地 SVG QR Code 產生器（不呼叫任何外部 API）
import qrcode from "../vendor/qrcode.js";

/**
 * 將任意 URL / 文字編成 SVG DOM 節點（crispEdges 像素風格）。
 * @param {string} text
 * @param {{ quiet?: number, label?: string }} [options]
 * @returns {SVGSVGElement}
 */
export function createQrSvgElement(text, options = {}) {
  const quiet = options.quiet == null ? 2 : options.quiet;
  const label = options.label || "配對用 QR Code";
  const qr = qrcode(0, "M");
  qr.addData(text, "Byte");
  qr.make();

  const count = qr.getModuleCount();
  const segments = [];
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; ) {
      if (qr.isDark(y, x)) {
        let w = 1;
        while (x + w < count && qr.isDark(y, x + w)) w++;
        segments.push(`M${x + quiet} ${y + quiet}h${w}v1h-${w}z`);
        x += w;
      } else {
        x++;
      }
    }
  }

  const size = count + quiet * 2;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", label);

  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("d", segments.join(""));
  svg.appendChild(path);

  return svg;
}
