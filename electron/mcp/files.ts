// Files a model names by their path on this computer. In the window a system
// dialog stands between the app and the disk; here the checks do: whole paths
// only, only the kinds of file each tool works with (also behind a symbolic
// link), and nothing that exists is ever written over.
import fs from "node:fs/promises";
import path from "node:path";
import { ToolError } from "./kit";

const extensionOf = (file: string) => path.extname(file).slice(1).toLowerCase();

async function inspect(file: string) {
  if (!path.isAbsolute(file)) throw new ToolError(`«${file}» no es una ruta completa.`);
  try {
    const real = await fs.realpath(file);
    return { real, stat: await fs.stat(real) };
  } catch {
    throw new ToolError(`No existe «${file}» o Imago no puede leerlo.`);
  }
}

/** One file to read, of one of these kinds. */
export async function readableFile(file: string, extensions: string[]): Promise<string> {
  const { real, stat } = await inspect(file);
  if (!stat.isFile()) throw new ToolError(`«${file}» no es un archivo.`);
  if (!extensions.includes(extensionOf(file)) || !extensions.includes(extensionOf(real)))
    throw new ToolError(`«${path.basename(file)}» no es compatible. Formatos: ${extensions.join(", ")}.`);
  return file;
}

/**
 * Files to read among the paths given. A folder stands for the files of these
 * kinds directly in it; a file of another kind is listed as ignored.
 */
export async function readableFiles(paths: string[], extensions: string[], limit: number) {
  const files: string[] = [],
    ignored: string[] = [];
  const add = async (file: string) => {
    if (!extensions.includes(extensionOf(file)) || !extensions.includes(extensionOf(await fs.realpath(file)))) ignored.push(file);
    else if (!files.includes(file)) files.push(file);
  };
  for (const given of paths) {
    const { stat } = await inspect(given);
    if (stat.isDirectory()) {
      const entries = await fs.readdir(given, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })))
        if (entry.isFile() && !entry.name.startsWith(".")) await add(path.join(given, entry.name));
    } else await add(given);
    if (files.length > limit) throw new ToolError(`Son más de ${limit} archivos: repártelos en varias llamadas.`);
  }
  if (!files.length) throw new ToolError(`No hay archivos compatibles en esas rutas. Formatos: ${extensions.join(", ")}.`);
  return { files, ignored };
}

/** A new file to write, of one of these kinds, in a folder that exists. */
export async function writableFile(file: string, extensions: string[]): Promise<{ file: string; extension: string }> {
  if (!path.isAbsolute(file)) throw new ToolError(`«${file}» no es una ruta completa.`);
  const extension = extensionOf(file);
  if (!extensions.includes(extension)) throw new ToolError(`El archivo debe terminar en ${extensions.map((e) => `.${e}`).join(", ")}.`);
  const folder = await fs.stat(path.dirname(file)).catch(() => null);
  if (!folder?.isDirectory()) throw new ToolError(`No existe la carpeta «${path.dirname(file)}».`);
  if (await fs.lstat(file).catch(() => null)) throw new ToolError(`Ya existe «${file}»: elige otro nombre. Imago no sustituye archivos desde el MCP.`);
  return { file, extension };
}
