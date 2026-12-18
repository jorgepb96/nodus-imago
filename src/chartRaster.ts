// Measures text and turns a chart's SVG into pixels with the window's own
// engine, so the images match the preview letter by letter.
import type { Measure } from "../shared/chartSvg";

let context: CanvasRenderingContext2D | null = null;
const pen = () => (context ??= document.createElement("canvas").getContext("2d")!);

export const canvasMeasure =
  (font: string): Measure =>
  (text, size, bold) => {
    const c = pen();
    // Measured large and scaled down: small sizes round each letter.
    c.font = `${bold ? 700 : 400} 100px "${font}", Arial, Helvetica, sans-serif`;
    return (c.measureText(text).width * size) / 100;
  };

const FONTS = ["Arial", "Aptos", "Calibri", "Helvetica", "Verdana", "Times New Roman", "Cambria", "Georgia", "Garamond", "Palatino"];
/** The usual fonts of a document that this computer has. */
export function installedFonts(): string[] {
  const c = pen(),
    width = (family: string) => {
      c.font = `100px ${family}`;
      return c.measureText("Mgi Wñ 0123 fi").width;
    },
    generic = { mono: width("monospace"), serif: width("serif") };
  return FONTS.filter(
    (f) => f === "Arial" || width(`"${f}", monospace`) !== generic.mono || width(`"${f}", serif`) !== generic.serif,
  );
}

/** Chromium does not draw canvases beyond this area. */
const MAX_PIXELS = 200_000_000;
export async function rasterise(svg: string, points: { width: number; height: number }, dpi: number): Promise<Uint8Array> {
  const width = Math.round((points.width / 72) * dpi),
    height = Math.round((points.height / 72) * dpi);
  if (width * height > MAX_PIXELS || Math.max(width, height) > 16000)
    throw new Error("El gráfico es demasiado grande para esa resolución: elige menos ppp o un tamaño menor.");
  const url = URL.createObjectURL(
    new Blob([svg.replace(/ width="[\d.]+cm" height="[\d.]+cm"/, ` width="${width}" height="${height}"`)], { type: "image/svg+xml" }),
  );
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")!.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    if (!blob) throw new Error("No se pudo crear la imagen del gráfico.");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}
