import { isCsvFileHeader } from "./databaseCsv";
import type { DatabaseColumn } from "./databases";
import { IMAGE_EXTENSIONS } from "./imageMatching";

/** Notion CSVs list attachments as comma-separated, URL-encoded relative paths. */
export function decodeNotionFileReferences(value: string): (string | null)[] {
  return value.split(",").map((reference) => {
    try {
      const path = decodeURIComponent(reference.trim());
      return path && !/^(?:\/|[a-z][a-z\d+.-]*:)|[\\\r\n\0]/i.test(path) ? path : null;
    } catch {
      return null;
    }
  });
}

/** Earlier imports stored the encoded paths in ordinary text properties. */
export function legacyNotionImagePaths(
  column: Pick<DatabaseColumn, "type" | "name">,
  databaseName: string | undefined,
  value: string | null | undefined,
): string[] {
  if (column.type !== "text" || !databaseName || !value || !isCsvFileHeader(column.name) || !/%[\da-f]{2}/i.test(value))
    return [];
  const paths: string[] = [];
  for (const path of decodeNotionFileReferences(value)) {
    if (!path) return [];
    const parts = path.split("/");
    const folder = parts[0].replace(/(?:\s+|_)[0-9a-f]{32}$/i, "");
    const extension = /\.([a-z]+)$/i.exec(parts.at(-1)!)?.[1].toLowerCase();
    if (parts.length < 3 || parts.some((part) => !part || part === "." || part === "..") ||
      folder.normalize("NFC") !== databaseName.normalize("NFC") || !extension || !IMAGE_EXTENSIONS.includes(extension))
      return [];
    paths.push(path);
  }
  return paths;
}
