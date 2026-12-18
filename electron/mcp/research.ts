// What a researcher keeps of an analysis: saved statistics and agreement
// experiments, the methodological decisions of a database, and the values of
// a property written in several ways made one.
import { z } from "zod";
import type { ValueCluster } from "../../shared/cleanup";
import { databaseRef, DESTRUCTIVE, optionOf, propertyRef, READ, savedItem, ToolError, WRITE, type ToolKit } from "./kit";

export function registerResearchTools(kit: ToolKit) {
  const { server, run, handler, resolveDatabase, resolveProperty } = kit;

  server.registerTool(
    "imago_find_duplicate_values",
    {
      title: "Find values written in several ways",
      description:
        "Groups the values of a select, multi-select or text property that look like the same one written differently (case, accents, word order, small spelling differences), with how many records hold each and the form Imago suggests keeping. «same» groups are safe; check «similar» ones with the user. Nothing changes: imago_merge_values makes them one.",
      inputSchema: { database: databaseRef, property: propertyRef },
      annotations: READ,
    },
    handler("imago_find_duplicate_values", "read", async (args: { database: string; property: string }) => {
      const column = resolveProperty(await resolveDatabase(args.database), args.property);
      const clusters: ValueCluster[] = await run("valueClusters", { columnId: column.id });
      return {
        property: column.name,
        groups: clusters.map((c) => ({ kind: c.kind, values: c.members.map((m) => ({ value: m.value, records: m.count })), suggestion: c.suggestion })),
      };
    }),
  );

  if (!kit.writing) return;

  server.registerTool(
    "imago_merge_values",
    {
      title: "Merge values",
      description:
        "Makes several values of a property one, in every record that holds them: each group lists the values to join and the form to keep. One step of the history: imago_undo reverts it. Confirm with the user the groups that are not plainly the same.",
      inputSchema: {
        database: databaseRef,
        property: propertyRef,
        groups: z.array(z.object({ values: z.array(z.string().min(1).max(2000)).min(2).max(500), keep: z.string().trim().min(1).max(500) })).min(1).max(1000),
      },
      annotations: WRITE,
    },
    handler("imago_merge_values", "write", async (args: { database: string; property: string; groups: { values: string[]; keep: string }[] }) => {
      const column = resolveProperty(await resolveDatabase(args.database), args.property);
      const members = (values: string[]) => [...new Set(column.type === "text" ? values : values.map((v) => optionOf(column, v).id))];
      const groups = args.groups.map((g) => ({ members: members(g.values), target: g.keep }));
      if (groups.some((g) => g.members.length < 2)) throw new ToolError("Cada grupo necesita al menos dos valores distintos.");
      return { property: column.name, changedRecords: await run("valueMerge", { columnId: column.id, groups }) };
    }),
  );

  server.registerTool(
    "imago_save_decisions",
    {
      title: "Write methodological decisions",
      description:
        "Saves the methodological decisions of a database (Markdown): the criteria its records are coded and described by, which every assistant then follows. append adds to the end; replace puts your text in place of all of it, so read the current one first with imago_get_database and ask the user. Answers with the previous text, in case it has to go back.",
      inputSchema: { database: databaseRef, markdown: z.string().max(900_000), mode: z.enum(["append", "replace"]) },
      annotations: WRITE,
    },
    handler("imago_save_decisions", "write", async (args: { database: string; markdown: string; mode: "append" | "replace" }) => {
      const databaseId = (await resolveDatabase(args.database)).database.id;
      const previous: { markdown: string; updatedAt: string | null } = await run("decisionsGet", { databaseId });
      const current = previous.markdown.trimEnd();
      if (args.mode === "append" && !args.markdown.trim()) throw new ToolError("No hay texto que añadir.");
      const markdown = args.mode === "append" && current ? `${current}\n\n${args.markdown}` : args.markdown;
      const saved = await run("decisionsSave", { databaseId, markdown });
      return { ...saved, previous: current || null };
    }),
  );

  server.registerTool(
    "imago_save_statistic",
    {
      title: "Save a statistic",
      description:
        "Saves a statistic in a database's Statistics view, with the same options as imago_compute_statistic, so the user can open it and imago_compute_statistic can run it by name. replace changes one already saved. Try it first with imago_compute_statistic.",
      inputSchema: {
        database: databaseRef,
        name: z.string().trim().min(1).max(300),
        replace: z.string().min(1).max(300).optional().describe("Id or name of the saved statistic to change."),
        ...kit.shapes.statistic,
      },
      annotations: WRITE,
    },
    handler("imago_save_statistic", "write", async (args: any) => {
      const detail = await resolveDatabase(args.database),
        databaseId = detail.database.id;
      if (!args.kind) throw new ToolError("Indica kind.");
      const spec = kit.statisticSpec(detail, args);
      const replaced = args.replace ? savedItem<{ id: string; name: string }>(await run("statisticsList", { databaseId }), args.replace, "la estadística") : null;
      return run("statisticSave", { ...(replaced ? { id: replaced.id } : {}), databaseId, name: args.name, spec });
    }),
  );

  server.registerTool(
    "imago_save_agreement",
    {
      title: "Save an agreement experiment",
      description:
        "Runs an agreement analysis between coders, with the same options as imago_measure_agreement, and saves it with its data as they are now: the experiment stays the same if the records change later. Read it with imago_measure_agreement (saved).",
      inputSchema: {
        database: databaseRef,
        name: z.string().trim().min(1).max(300),
        ...kit.shapes.agreement,
        filters: kit.shapes.filters,
        filterLogic: kit.shapes.filterLogic,
      },
      annotations: WRITE,
    },
    handler("imago_save_agreement", "write", async (args: any) => {
      const result = await kit.runAgreement(await resolveDatabase(args.database), args);
      return run("agreementSave", { token: result.token, name: args.name });
    }),
  );

  server.registerTool(
    "imago_delete_saved_analysis",
    {
      title: "Delete a saved statistic or experiment",
      description: "Deletes a statistic or an agreement experiment the user saved. The records stay. It cannot be undone: ask the user first.",
      inputSchema: { database: databaseRef, kind: z.enum(["statistic", "agreement"]), saved: z.string().min(1).max(300).describe("Id or exact name.") },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_saved_analysis", "write", async (args: { database: string; kind: "statistic" | "agreement"; saved: string }) => {
      const databaseId = (await resolveDatabase(args.database)).database.id,
        statistic = args.kind === "statistic";
      const list: { id: string; name: string }[] = await run(statistic ? "statisticsList" : "agreementList", { databaseId });
      const item = savedItem(list, args.saved, statistic ? "la estadística" : "el experimento de concordancia");
      await run(statistic ? "statisticDelete" : "agreementDelete", { id: item.id });
      return { deleted: { id: item.id, name: item.name } };
    }),
  );
}
