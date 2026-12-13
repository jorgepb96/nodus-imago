export function assetUrl(id: string, revision?: string, variant: "thumb" | "preview" | "full" = "preview") {
  return `imago://asset/${id}/${variant}?v=${encodeURIComponent(revision ?? "")}`;
}
