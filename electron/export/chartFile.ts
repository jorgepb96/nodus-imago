// The files a chart can leave Imago as. The drawing arrives finished (its SVG
// and, for the formats made of pixels, a PNG at the chosen resolution, both
// made by the window that previewed it); here each format gets its wrapper.
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { app, BrowserWindow } from "electron";
import type { ChartExportInput } from "../../shared/chartExport";
import { chartDocx, chartWorkbook } from "./chartDocx";

export async function chartFile(data: ChartExportInput): Promise<Buffer> {
  if (data.format === "svg") return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n${data.svg}`, "utf8");
  if (data.format === "xlsx") return chartWorkbook(data.chart, data.sheet);
  const png = Buffer.from(data.png ?? []);
  if (data.format === "docx") {
    if (!data.native && !png.length) throw new Error("No se pudo crear la imagen del gráfico.");
    return chartDocx({ ...data, png: data.native ? png : await withResolution(png, data.dpi) });
  }
  if (!png.length) throw new Error("No se pudo crear la imagen del gráfico.");
  if (data.format === "png") return withResolution(png, data.dpi);
  // JPEG has no transparency; full colour resolution keeps the text clean.
  if (data.format === "jpeg")
    return sharp(png).flatten({ background: "#ffffff" }).withMetadata({ density: data.dpi }).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer();
  return sharp(png)
    .tiff({ compression: "lzw", xres: data.dpi / 25.4, yres: data.dpi / 25.4, resolutionUnit: "inch" })
    .toBuffer();
}
const withResolution = (png: Buffer, dpi: number) => sharp(png).withMetadata({ density: dpi }).png().toBuffer();

/** One page the size of the chart, vector and with its fonts embedded. */
export async function chartPdf(data: Pick<ChartExportInput, "svg" | "width" | "height">): Promise<Buffer> {
  const folder = path.join(app.getPath("temp"), `imago-chart-${randomUUID()}`);
  await fs.mkdir(folder, { recursive: true });
  const page = path.join(folder, "chart.html");
  const size = `${data.width.toFixed(3)}cm ${data.height.toFixed(3)}cm`;
  await fs.writeFile(
    page,
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>@page{size:${size};margin:0}html,body{margin:0;overflow:hidden}svg{display:block}</style></head><body>${data.svg}</body></html>`,
    "utf8",
  );
  const printer = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
  try {
    await printer.loadFile(page);
    return await printer.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, pageRanges: "1" });
  } finally {
    // Destroyed on the next tick: tearing it down at once races Chromium's own cleanup.
    setImmediate(() => {
      if (!printer.isDestroyed()) printer.destroy();
      void fs.rm(folder, { recursive: true, force: true });
    });
  }
}
