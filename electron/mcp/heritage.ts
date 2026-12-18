// Values identified in authority files (Wikidata, Iconclass) and heritage
// elements: their typology, their place and the whole they are part of.
import { z } from "zod";
import type { DatabaseColumn } from "../../shared/databases";
import type { AuthorityLink } from "../../shared/authority";
import { emptyElement, heritageScheme, isHeritageColumn, type HeritageElement } from "../../shared/heritage";
import { databaseRef, desktop, idRef, optionOf, propertyRef, READ, ToolError, WRITE, type ToolKit } from "./kit";

const SOURCE = z.enum(["wikidata", "osm", "town"]).describe("wikidata: identify; osm: place with OpenStreetMap; town: place at the centre of its town.");
type Source = z.infer<typeof SOURCE>;

export function registerHeritageTools(kit: ToolKit) {
  const { server, run, handler, resolveDatabase, resolveProperty } = kit;
  const columnOf = async (args: { database: string; property: string }) => resolveProperty(await resolveDatabase(args.database), args.property);
  async function heritageColumn(args: { database: string; property: string }): Promise<DatabaseColumn> {
    const column = await columnOf(args);
    if (!isHeritageColumn(column)) throw new ToolError(`«${column.name}» no es una propiedad de patrimonio.`);
    return column;
  }
  const label = (column: DatabaseColumn, id: string | null) => (id ? (column.options.find((o) => o.id === id)?.label ?? null) : null);

  server.registerTool(
    "imago_search_authority",
    {
      title: "Search Wikidata or Iconclass",
      description:
        "Candidates for a name in Wikidata (people, places, works; with Getty identifiers and coordinates) or Iconclass (iconographic subjects; search it in English, German, French or Italian). Only the text searched is sent. Check that a candidate is the right one before linking it with imago_set_authority_links.",
      inputSchema: {
        source: z.enum(["wikidata", "iconclass"]),
        query: z.string().trim().min(1).max(250),
        kind: z.enum(["person", "place", "subject"]).optional().describe("wikidata: only this kind."),
      },
      annotations: { ...READ, openWorldHint: true },
    },
    handler("imago_search_authority", "read", async (args: { source: string; query: string; kind?: string }) => ({
      candidates: await desktop(kit, "authoritySearch", { source: args.source, query: args.query, ...(args.kind ? { kind: args.kind } : {}) }),
    })),
  );

  server.registerTool(
    "imago_get_authority_links",
    {
      title: "Values linked to authorities",
      description: "The values of a select or multi-select property linked to Wikidata or Iconclass, with each link, and the values still without one.",
      inputSchema: { database: databaseRef, property: propertyRef },
      annotations: READ,
    },
    handler("imago_get_authority_links", "read", async (args: { database: string; property: string }) => {
      const column = await columnOf(args);
      const links: Record<string, AuthorityLink> = await run("authorityLinks", { columnId: column.id });
      return {
        property: column.name,
        linked: column.options.filter((o) => links[o.id]).map((o) => ({ value: o.label, link: links[o.id] })),
        unlinked: column.options.filter((o) => !links[o.id]).map((o) => o.label),
      };
    }),
  );

  server.registerTool(
    "imago_get_heritage",
    {
      title: "Heritage elements",
      description:
        "The elements of a heritage property (buildings, monuments, streets, works): typology, coordinates and where they come from, the whole each is part of, and the typology keys the property uses. Also the searches in the queue, the links applied in batches and, with proposals, what a finished search proposes for each element.",
      inputSchema: {
        database: databaseRef,
        property: propertyRef,
        proposals: SOURCE.optional(),
        limit: z.number().int().min(1).max(5000).optional().describe("Default 500 elements."),
        offset: z.number().int().min(0).optional(),
      },
      annotations: READ,
    },
    handler("imago_get_heritage", "read", async (args: { database: string; property: string; proposals?: Source; limit?: number; offset?: number }) => {
      const column = await heritageColumn(args);
      const elements: Record<string, HeritageElement> = await run("heritageElements", { columnId: column.id });
      const [jobs, batches, proposals] = await Promise.all([
        run("heritageJobs", { columnId: column.id }),
        run("heritageLinkBatches", { columnId: column.id }),
        args.proposals ? run("heritageProposals", { columnId: column.id, source: args.proposals }) : null,
      ]);
      const offset = args.offset ?? 0;
      return {
        property: column.name,
        total: column.options.length,
        elements: column.options.slice(offset, offset + (args.limit ?? 500)).map((o) => {
          const { optionId: _id, parentId, ...element } = elements[o.id] ?? emptyElement(o.id);
          return { element: o.label, partOf: label(column, parentId), ...element };
        }),
        typology: heritageScheme(column.config).groups.map((g) => ({ group: g.key, label: g.label, types: g.types.map((t) => ({ type: t.key, label: t.label })) })),
        jobs,
        batches,
        ...(proposals
          ? { proposals: (proposals as any[]).map(({ optionId, ...p }) => ({ element: label(column, optionId), ...p })) }
          : {}),
      };
    }),
  );

  server.registerTool(
    "imago_queue_heritage_search",
    {
      title: "Queue the identification of heritage [Administrator]",
      description:
        "[Administrator] Queues a search for the elements of a heritage property that still need it: in Wikidata, in OpenStreetMap, or by town. The names are sent to those services. It only proposes: review the results with imago_get_heritage (proposals) and imago_review_heritage.",
      inputSchema: { database: databaseRef, property: propertyRef, source: SOURCE },
      annotations: { ...WRITE, openWorldHint: true },
    },
    handler("imago_queue_heritage_search", "admin", async (args: { database: string; property: string; source: Source }) => {
      const column = await heritageColumn(args);
      const jobId: string | null = await run("heritageIdentifyStart", { columnId: column.id, source: args.source });
      return { jobId, ...(jobId ? {} : { note: "Nothing was pending for that source." }) };
    }),
  );

  if (!kit.writing) return;

  server.registerTool(
    "imago_set_authority_links",
    {
      title: "Link values to authorities",
      description:
        "Links values of a select or multi-select property to a record of Wikidata or Iconclass, as imago_search_authority returned it; link null removes the link. In a heritage property it also fills the coordinates where there are none, as one batch that imago_review_heritage can revert.",
      inputSchema: {
        database: databaseRef,
        property: propertyRef,
        links: z
          .array(z.object({ value: z.string().min(1).max(500), link: z.record(z.string(), z.unknown()).nullable().describe("A whole candidate of imago_search_authority.") }))
          .min(1)
          .max(500),
      },
      annotations: WRITE,
    },
    handler("imago_set_authority_links", "write", async (args: { database: string; property: string; links: { value: string; link: Record<string, unknown> | null }[] }) => {
      const column = await columnOf(args);
      const items = args.links.map((l) => ({ optionId: optionOf(column, l.value).id, link: l.link }));
      const added = items.filter((i) => i.link);
      if (isHeritageColumn(column) && added.length) {
        const removed = items.filter((i) => !i.link);
        if (removed.length) await run("authoritySet", { columnId: column.id, items: removed });
        const batch = await run("heritageApplyLinks", { columnId: column.id, items: added });
        return { property: column.name, linked: batch.applied, removed: removed.length, batchId: batch.id };
      }
      await run("authoritySet", { columnId: column.id, items });
      return { property: column.name, linked: added.length, removed: items.length - added.length };
    }),
  );

  server.registerTool(
    "imago_save_heritage",
    {
      title: "Describe heritage elements",
      description:
        "Adds elements to a heritage property or changes what is known of them: typology (the keys imago_get_heritage lists), coordinates and the element they are part of. Fields not given stay as they are; null clears them.",
      inputSchema: {
        database: databaseRef,
        property: propertyRef,
        elements: z
          .array(
            z.object({
              element: z.string().trim().min(1).max(500).describe("Its name; a new one is added unless createMissing is false."),
              group: z.string().max(40).nullable().optional(),
              type: z.string().max(40).nullable().optional(),
              latitude: z.number().min(-90).max(90).nullable().optional(),
              longitude: z.number().min(-180).max(180).nullable().optional(),
              partOf: z.string().min(1).max(500).nullable().optional(),
            }),
          )
          .min(1)
          .max(500),
        createMissing: z.boolean().optional().describe("Default true."),
      },
      annotations: WRITE,
    },
    handler("imago_save_heritage", "write", async (args: any) => {
      const column = await heritageColumn(args);
      const known = new Map<string, string>();
      for (const o of column.options) known.set(o.label.normalize("NFKC").trim().toLowerCase(), o.id).set(o.id, o.id);
      const find = (name: string) => known.get(name) ?? known.get(name.normalize("NFKC").trim().toLowerCase());
      const missing: string[] = args.elements.map((e: { element: string }) => e.element).filter((name: string) => !find(name));
      if (missing.length && args.createMissing === false) throw new ToolError(`No existen los elementos ${missing.map((m) => `«${m}»`).join(", ")}.`);
      // Everything named is checked before anything is written.
      const named = new Set(missing.map((m) => m.normalize("NFKC").trim().toLowerCase()));
      for (const e of args.elements) {
        if (e.partOf && !find(e.partOf) && !named.has(e.partOf.normalize("NFKC").trim().toLowerCase())) throw new ToolError(`No existe el elemento «${e.partOf}».`);
        if ((e.latitude == null) !== (e.longitude == null)) throw new ToolError(`«${e.element}»: indica latitud y longitud juntas.`);
      }
      for (const name of missing)
        known.set(name.normalize("NFKC").trim().toLowerCase(), await run("heritageAddElement", { columnId: column.id, label: name, link: null }));
      const current: Record<string, HeritageElement> = await run("heritageElements", { columnId: column.id });
      const items = args.elements.map((e: any) => {
        const optionId = find(e.element)!,
          before = current[optionId] ?? emptyElement(optionId);
        return {
          ...before,
          ...(e.group !== undefined ? { group: e.group, ...(e.type === undefined && e.group !== before.group ? { type: null } : {}) } : {}),
          ...(e.type !== undefined ? { type: e.type } : {}),
          ...(e.partOf !== undefined ? { parentId: e.partOf ? find(e.partOf)! : null } : {}),
          ...(e.latitude !== undefined ? { latitude: e.latitude, longitude: e.longitude, coordSource: e.latitude === null ? null : "manual", osm: null } : {}),
        };
      });
      await run("heritageSave", { columnId: column.id, items });
      return { property: column.name, saved: items.length, added: missing };
    }),
  );

  server.registerTool(
    "imago_review_heritage",
    {
      title: "Review heritage proposals",
      description:
        "Decides on what a heritage search proposed: accept or unaccept proposals, choose another of their candidates, dismiss them, apply every accepted one of a source as a batch, or revert a batch. Proposal and batch ids come from imago_get_heritage.",
      inputSchema: {
        action: z.enum(["accept", "unaccept", "choose", "dismiss", "apply", "revert"]),
        proposalIds: z.array(idRef).max(5000).optional().describe("accept, unaccept, choose (one) and dismiss."),
        candidate: z.number().int().min(0).max(20).optional().describe("choose: position of the candidate, from 0."),
        database: databaseRef.optional().describe("apply."),
        property: propertyRef.optional().describe("apply."),
        source: SOURCE.optional().describe("apply."),
        batchId: idRef.optional().describe("revert."),
      },
      annotations: WRITE,
    },
    handler("imago_review_heritage", "write", async (args: any) => {
      if (args.action === "revert") {
        if (!args.batchId) throw new ToolError("Indica batchId.");
        return { reverted: await run("heritageRevertBatch", { id: args.batchId }) };
      }
      if (args.action === "apply") {
        if (!args.database || !args.property || !args.source) throw new ToolError("Indica database, property y source.");
        const column = await heritageColumn(args);
        const batch = await run("heritageProposalsApply", { columnId: column.id, source: args.source });
        return batch ? { batchId: batch.id, applied: batch.applied } : { applied: 0, note: "No accepted proposals." };
      }
      if (!args.proposalIds?.length) throw new ToolError("Indica proposalIds.");
      if (args.action === "choose") {
        if (args.proposalIds.length !== 1 || args.candidate == null) throw new ToolError("«choose» necesita una sola propuesta y candidate.");
        await run("heritageProposalUpdate", { id: args.proposalIds[0], chosen: args.candidate });
      } else if (args.action === "dismiss") await run("heritageProposalsDismiss", { ids: args.proposalIds });
      else await run("heritageProposalsAccept", { ids: args.proposalIds, accepted: args.action === "accept" });
      return { action: args.action, proposals: args.proposalIds.length };
    }),
  );
}
