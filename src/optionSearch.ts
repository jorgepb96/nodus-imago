const fold = (text: string) =>
  text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim().replace(/\s+/g, " ");

const words = (text: string) => text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const strength = { partial: 1, equivalent: 2, exact: 3 } as const;
type MatchKind = keyof typeof strength;

/** Search a local option list, keeping its original order among equally close matches. */
export function optionSearch(query: string) {
  const needle = fold(query);
  const terms = words(needle);
  const unordered = [...terms].sort().join(" ");

  return <T extends { label: string }>(options: readonly T[]): { option: T; kind: MatchKind }[] => {
    if (!needle) return options.map((option) => ({ option, kind: "partial" }));

    const matches = options.flatMap((option): { option: T; kind: MatchKind }[] => {
      const label = fold(option.label);
      if (label === needle) return [{ option, kind: "exact" }];
      if (!label.includes(needle) && (!terms.length || !terms.every((term) => label.includes(term)))) return [];
      const kind = unordered && words(label).sort().join(" ") === unordered ? "equivalent" : "partial";
      return [{ option, kind }];
    });
    return matches.sort((a, b) => strength[b.kind] - strength[a.kind]);
  };
}
