// The catalogue entries of the chat's models, for their thinking levels: as in
// Nodus, the picker offers what the provider's live catalogue publishes and
// never infers levels from a model's name. Each provider's catalogue is read
// once and kept ten minutes, shared by every chat view.
import { useEffect, useMemo, useState } from "react";
import type { ModelChoice, ProviderModel } from "../../../shared/aiConfig";
import type { ReasoningInfo } from "../../../shared/chatReasoning";

type Provider = Exclude<ModelChoice["provider"], "local">;
const catalogs = new Map<Provider, { at: number; models: Promise<ProviderModel[]> }>();
function catalog(provider: Provider) {
  const cached = catalogs.get(provider);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.models;
  const models = window.imago.call("listProviderModels", { provider }).catch(() => {
    catalogs.delete(provider);
    return [] as ProviderModel[];
  });
  catalogs.set(provider, { at: Date.now(), models });
  return models;
}

/** The thinking information of each model given, once its provider's catalogue is read. */
export function useModelInfo(choices: (ModelChoice | null)[]): (choice: ModelChoice | null) => ReasoningInfo | undefined {
  const providers = [...new Set(choices.flatMap((c) => (c && c.provider !== "local" ? [c.provider] : [])))].sort().join(",");
  const [loaded, setLoaded] = useState<Record<string, ProviderModel[]>>({});
  useEffect(() => {
    let active = true;
    for (const provider of providers ? (providers.split(",") as Provider[]) : [])
      void catalog(provider).then((models) => active && setLoaded((current) => ({ ...current, [provider]: models })));
    return () => {
      active = false;
    };
  }, [providers]);
  return useMemo(
    () => (choice) => {
      if (!choice || choice.provider === "local") return undefined;
      const found = loaded[choice.provider]?.find((m) => m.id === choice.model);
      return found ? { reasoningLevels: found.reasoningLevels, reasoningMandatory: found.reasoningMandatory } : undefined;
    },
    [loaded],
  );
}
