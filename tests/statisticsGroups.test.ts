// Statistics with a second unit of analysis: the group each record belongs
// to. The arithmetic is checked on hand-made cases, and the reading of the
// groups on a throwaway collection with synthetic data.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cooccurrence, crosstab, frequency, numeric, trend, type FrequencyResult, type StatResult, type StatSpec } from "../shared/statistics";
import { schemas } from "../shared/validation";
import { Repository } from "../electron/db/repository";
import { Statistics } from "../electron/db/statistics";

const times = <T,>(n: number, value: T) => Array.from({ length: n }, () => value);
const measures = (r: FrequencyResult) =>
  Object.fromEntries(r.categories.map((c) => [c.label, [c.share, c.groupCount, c.groupShare, c.groupMean]]));

// Group A: 10 records (9 X, 1 Y). Group B: 2 records (both Y).
const VALUES = [...times(9, ["X"]), ["Y"], ["Y"], ["Y"]];
const GROUPS = [...times(10, ["A"]), ["B"], ["B"]];

test("frequency: share, groups that include the value and mean per group", () => {
  const r = frequency(VALUES, 20, GROUPS);
  assert.deepEqual(measures(r), { X: [0.75, 1, 0.5, 0.45], Y: [0.25, 2, 1, 0.55] });
  assert.deepEqual(r.grouping, { groups: 2, ungrouped: 0, multi: false });
});

test("frequency: records without a value stay in the denominators, those without a group only by record", () => {
  // A: X, empty. B: empty. One more X in no group.
  const r = frequency([["X"], [], [], ["X"]], 20, [["A"], ["A"], ["B"], []]);
  assert.deepEqual(measures(r), { X: [0.5, 1, 0.5, 0.25] });
  assert.deepEqual(r.grouping, { groups: 2, ungrouped: 1, multi: false });
  const none = frequency([["X"]], 20, [[]]);
  assert.deepEqual(measures(none), { X: [1, 0, 0, 0] });
  assert.equal(none.grouping!.groups, 0);
});

test("frequency: several groups per record, several values per record", () => {
  // The first record counts in full in A and in B; a repeated group counts once.
  const r = frequency([["X", "Y"], ["Y"]], 20, [["A", "B", "A"], ["B"]]);
  assert.deepEqual(measures(r), { Y: [1, 2, 1, 1], X: [0.5, 2, 1, 0.75] });
  assert.equal(r.grouping!.multi, true);
});

test("the limit cuts after calculating, in the order by record", () => {
  // Y is in more groups, but X has more records: the rows do not change.
  const full = frequency(VALUES, 20, GROUPS),
    cut = frequency(VALUES, 1, GROUPS);
  assert.deepEqual(cut.categories, [full.categories[0]]);
  assert.equal(cut.categories[0].label, "X");
  assert.equal(cut.other, 3);
});

test("crosstab: each record weighs 1/n of its group, with V and without p", () => {
  // A: 3 records r1·c1 and 1 r2·c2. B: 1 record r1·c2. One of B's has no column value.
  const rows = [["r1"], ["r1"], ["r1"], ["r2"], ["r1"], ["r1"]],
    cols = [["c1"], ["c1"], ["c1"], ["c2"], ["c2"], []],
    groups = [["A"], ["A"], ["A"], ["A"], ["B"], ["B"]];
  const r = crosstab(rows, cols, 12, groups),
    w = r.weighted!;
  assert.deepEqual([r.rows, r.cols], [["r1", "r2"], ["c1", "c2"]]);
  assert.deepEqual(w.counts, [[0.75, 1], [0, 0.25]]);
  assert.deepEqual([w.rowTotals, w.colTotals, w.total, w.groups], [[1.75, 0.25], [0.75, 1.25], 2, 2]);
  assert.deepEqual(w.rowShares, [[0.4286, 0.5714], [0, 1]]);
  assert.deepEqual(w.groupCounts, [[1, 1], [0, 1]]);
  // phi = |ad − bc| / √(row and column totals)
  assert.equal(w.cramersV, Math.round((0.75 * 0.25) / Math.sqrt(1.75 * 0.25 * 0.75 * 1.25) * 1000) / 1000);
  assert.equal("chi" in w || "p" in w, false);
  assert.deepEqual(r.counts, crosstab(rows, cols).counts);
  // The weights come from every value, also those the limit leaves out.
  const cut = crosstab([["a"], ["a"], ["b"]], [["c"], ["c"], ["c"]], 1, [["A"], ["A"], ["A"]]);
  assert.deepEqual(cut.weighted!.counts, [[0.6667]]);
});

test("trend: groups per period and, for each series, shares among the groups present in it", () => {
  const years = [1950, 1950, 1950, 1952, 1952, null],
    series = [["X"], ["X"], ["Y"], ["Y"], ["X"], ["X"]],
    groups = [["A"], ["A"], ["B"], ["A"], [], ["C"]];
  const r = trend(years, series, "year", 6, groups);
  assert.deepEqual(r.totals, [3, 0, 2]);
  assert.deepEqual(r.groupTotals, [2, 0, 1]);
  const x = r.series.find((s) => s.label === "X")!;
  assert.deepEqual(x.values, [2, 0, 1]);
  assert.deepEqual(x.shares, [0.6667, null, 0.5]);
  assert.deepEqual(x.groupCounts, [1, 0, 0]);
  assert.deepEqual(x.groupShares, [0.5, null, 0]);
  assert.deepEqual(x.groupMeans, [0.5, null, 0]);
  assert.deepEqual(r.grouping, { groups: 3, ungrouped: 1, multi: false });
  assert.deepEqual(trend([null], null, "year", 6, [["A"]]).groupTotals, []);
});

test("cooccurrence: groups where both labels share a record", () => {
  // B holds both labels, but in different records.
  const r = cooccurrence([["a", "b"], ["a", "b"], ["a"], ["b"]], 15, [["A"], ["A"], ["B"], ["B"]]);
  assert.equal(r.pairs[0].count, 2);
  assert.equal(r.pairs[0].groups, 1);
  assert.deepEqual(r.groupMatrix, [[2, 1], [1, 2]]);
});

test("numeric: mean and median of the groups' means", () => {
  const r = numeric([1, 2, 3, 10, null, 100, 50], 12, [["A"], ["A"], ["A"], ["B"], ["C"], ["D"], []]);
  assert.deepEqual(r.byGroup, { groups: 3, mean: 37.333, median: 10 });
  assert.deepEqual(r.grouping, { groups: 4, ungrouped: 1, multi: false });
  assert.deepEqual(numeric([null], 12, [["A"]]).byGroup, { groups: 0, mean: null, median: null });
});

test("without groups nothing is added, and with them the measures by record do not change", () => {
  const years = VALUES.map((_, i) => 1950 + (i % 3)),
    numbers = VALUES.map((_, i) => i);
  const pairs: [StatResult, StatResult][] = [
    [frequency(VALUES, 20), frequency(VALUES, 20, GROUPS)],
    [crosstab(VALUES, GROUPS), crosstab(VALUES, GROUPS, 12, GROUPS)],
    [cooccurrence(VALUES), cooccurrence(VALUES, 15, GROUPS)],
    [trend(years, VALUES), trend(years, VALUES, "year", 6, GROUPS)],
    [numeric(numbers), numeric(numbers, 12, GROUPS)],
  ];
  /** Every field of `plain` is in `grouped`, with the same value. */
  const within = (plain: unknown, grouped: unknown, at: string): void => {
    if (Array.isArray(plain)) return plain.forEach((v, i) => within(v, (grouped as unknown[])[i], `${at}[${i}]`));
    if (plain && typeof plain === "object")
      return Object.entries(plain).forEach(([k, v]) => within(v, (grouped as Record<string, unknown>)[k], `${at}.${k}`));
    assert.deepEqual(grouped, plain, at);
  };
  for (const [plain, grouped] of pairs) {
    assert.doesNotMatch(JSON.stringify(plain), /group|weighted|shares/i, plain.kind);
    within(plain, grouped, plain.kind);
  }
  // The exact result of the version before the groups existed.
  assert.deepEqual(frequency([["a"], ["a", "b"], []], 1), {
    kind: "frequency", records: 3, empty: 1, distinct: 2, mentions: 3, multi: true, other: 1,
    categories: [{ label: "a", count: 2, share: 0.6667 }],
  });
});

async function withRepo(run: (repo: Repository, stats: Statistics, root: string) => Promise<void> | void) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "imago-groups-")),
    repo = new Repository(root);
  try {
    await run(repo, new Statistics(repo), root);
  } finally {
    try {
      repo.close();
    } catch {
      /* The test may have closed it to reopen the collection. */
    }
    await fs.rm(root, { recursive: true, force: true });
  }
}
const idsOf = (repo: Repository, db: string) =>
  (repo.db.prepare("SELECT id FROM db_rows WHERE database_id=? ORDER BY position").all(db) as { id: string }[]).map((r) => r.id);

/** Twelve plates in two volumes with the same title, as in the basic case. */
function volumes(repo: Repository) {
  const plates = repo.importCsv(
    "Plates",
    ["Name", "Theme", "Tags", "Year", "Size", "Shelf", "Note"],
    ["title", "select", "multi_select", "number", "number", "select", "text"],
    VALUES.map(([v], i) => [`P${i + 1}`, v, i % 2 ? "t1, t2" : "t1", String(1950 + (i % 2)), String(i + 1), i < 6 ? "S1" : "S2", i === 0 ? "s.d." : i < 3 ? "n1" : ""]),
  );
  const sources = repo.create("Volumes", true, undefined, "sources"),
    title = sources.columns.find((c) => c.type === "title")!;
  const [a, b] = ["A", "B"].map(() => {
    const row = repo.createRow(sources.database.id);
    repo.setCell(row.id, title.id, "Same title", false);
    return row.id;
  });
  const rel = repo.addColumn(plates.database.id, "Kept in", "relation", { relationTargetDatabaseId: sources.database.id, relationInverseName: "Plates" });
  const ids = idsOf(repo, plates.database.id);
  ids.forEach((id, i) => repo.setCell(id, rel.id, JSON.stringify([i < 10 ? a : b])));
  const column = (name: string) => repo.detail(plates.database.id).columns.find((c) => c.name === name)!;
  return { db: plates.database.id, sources: sources.database.id, a, b, ids, rel, column };
}
const asFrequency = (r: StatResult) => {
  assert.equal(r.kind, "frequency");
  return r as FrequencyResult;
};

test("relations group by the linked record: two with the same title are two groups", () =>
  withRepo((repo, stats) => {
    const { db, ids, rel, b, column } = volumes(repo);
    const spec: StatSpec = { kind: "frequency", columnId: column("Theme").id, groupColumnId: rel.id };
    const r = asFrequency(stats.compute(db, ids, spec));
    assert.deepEqual(measures(r), { X: [0.75, 1, 0.5, 0.45], Y: [0.25, 2, 1, 0.55] });
    assert.deepEqual(r.grouping, { groups: 2, ungrouped: 0, multi: false, property: { id: rel.id, name: "Kept in", type: "relation" } });
    // The groups are those of the records a filter keeps.
    const onlyY = repo.literalIds({ databaseIds: [db], filters: [{ columnId: column("Theme").id, op: "any", value: [column("Theme").options.find((o) => o.label === "Y")!.id] }] });
    assert.deepEqual(measures(asFrequency(stats.compute(db, onlyY, spec))), { Y: [1, 2, 1, 1] });
    const onlyX = ids.slice(0, 9);
    assert.equal(stats.compute(db, onlyX, spec).grouping!.groups, 1);
    // A link to a record that is gone is no group.
    repo.db.prepare("UPDATE db_cells SET value_text=? WHERE row_id=? AND column_id=?").run(JSON.stringify(["gone"]), ids[0], rel.id);
    repo.db.prepare("UPDATE db_cells SET value_text=? WHERE row_id=? AND column_id=?").run(JSON.stringify(["gone", b]), ids[1], rel.id);
    const after = stats.compute(db, ids, spec);
    assert.deepEqual([after.grouping!.groups, after.grouping!.ungrouped, after.grouping!.multi], [2, 1, false]);
  }));

test("selects, multi-selects, texts and people can group; options by id, unknown texts are no group", () =>
  withRepo((repo, stats) => {
    const { db, ids, column } = volumes(repo);
    const by = (name: string) => stats.compute(db, ids, { kind: "frequency", columnId: column("Theme").id, groupColumnId: column(name).id }).grouping!;
    assert.deepEqual([by("Shelf").groups, by("Shelf").ungrouped], [2, 0]);
    assert.deepEqual([by("Tags").groups, by("Tags").multi], [2, true]);
    // «s.d.» is an unknown value, as for frequencies.
    assert.deepEqual([by("Note").groups, by("Note").ungrouped], [1, 10]);
    // Two options that end up with the same label are still two groups.
    const shelf = column("Shelf");
    repo.db.prepare("UPDATE db_select_options SET label='S1' WHERE column_id=?").run(shelf.id);
    assert.equal(by("Shelf").groups, 2);
    const people = repo.addColumn(db, "Who", "person", {});
    repo.setCell(ids[0], people.id, JSON.stringify([{ id: "p1", label: "Ana", kind: "person" }, { id: "p2", label: "Luis", kind: "person" }]));
    repo.setCell(ids[1], people.id, JSON.stringify([{ id: "p1", label: "Ana", kind: "person" }]));
    assert.deepEqual(by("Who"), { groups: 2, ungrouped: 10, multi: true, property: { id: people.id, name: "Who", type: "person" } });
  }));

test("the five kinds compute by group over a collection, and stay as they were without it", () =>
  withRepo((repo, stats) => {
    const { db, ids, rel, column } = volumes(repo);
    const id = (name: string) => column(name).id;
    const specs: StatSpec[] = [
      { kind: "frequency", columnId: id("Theme") },
      { kind: "crosstab", rowColumnId: id("Theme"), colColumnId: id("Shelf") },
      { kind: "cooccurrence", columnId: id("Tags") },
      { kind: "trend", yearColumnId: id("Year") },
      { kind: "trend", yearColumnId: id("Year"), seriesColumnId: id("Theme") },
      { kind: "numeric", columnId: id("Size") },
    ];
    for (const spec of specs) {
      const plain = stats.compute(db, ids, spec),
        grouped = stats.compute(db, ids, { ...spec, groupColumnId: rel.id });
      assert.equal(plain.grouping, undefined);
      assert.equal(grouped.grouping!.groups, 2, spec.kind);
      assert.ok(schemas.statisticSave.safeParse({ databaseId: db, name: "x", spec: { ...spec, groupColumnId: rel.id } }).success, spec.kind);
    }
    // Without a series, the property to group by is not taken for one.
    const years = stats.compute(db, ids, { ...specs[3], groupColumnId: rel.id });
    assert.equal(years.kind === "trend" && years.series.length, 0);
    assert.deepEqual(years.kind === "trend" && years.groupTotals, [2, 2]);
    const sizes = stats.compute(db, ids, { ...specs[5], groupColumnId: rel.id });
    assert.deepEqual(sizes.kind === "numeric" && sizes.byGroup, { groups: 2, mean: 8.5, median: 8.5 });
    const pairs = stats.compute(db, ids, { ...specs[2], groupColumnId: rel.id });
    assert.equal(pairs.kind === "cooccurrence" && pairs.pairs[0].groups, 2);
  }));

test("a grouped statistic is saved, reopened and survives losing its property", () =>
  withRepo((repo, stats, root) => {
    const { db, ids, rel, column } = volumes(repo);
    const theme = column("Theme").id;
    const old = stats.save({ databaseId: db, name: "By record", spec: { kind: "frequency", columnId: theme } });
    stats.save({ databaseId: db, name: "By volume", spec: { kind: "frequency", columnId: theme, groupColumnId: rel.id } });
    const other = repo.importCsv("Other", ["Name", "Kind"], ["title", "select"], [["a", "k"]]);
    assert.throws(() => stats.save({ databaseId: db, name: "x", spec: { kind: "frequency", columnId: theme, groupColumnId: other.columns[1].id } }), /no pertenece/);
    repo.close();

    const again = new Repository(root);
    try {
      const reopened = new Statistics(again),
        [first, second] = reopened.list(db);
      assert.deepEqual(first.spec, old.spec);
      assert.equal(second.spec.groupColumnId, rel.id);
      assert.equal(reopened.compute(db, ids, second.spec).grouping!.groups, 2);
      // Converted to a type that cannot group, then deleted: by record, and it says so.
      again.db.prepare("UPDATE db_columns SET type='number' WHERE id=?").run(rel.id);
      assert.equal(reopened.compute(db, ids, second.spec).groupingLost, "unsupported");
      again.db.prepare("UPDATE db_columns SET type='relation' WHERE id=?").run(rel.id);
      again.deleteColumn(rel.id);
      const lost = reopened.compute(db, ids, second.spec);
      assert.equal(lost.groupingLost, "deleted");
      const { groupingLost: _lost, ...rest } = lost;
      assert.deepEqual(rest, reopened.compute(db, ids, first.spec));
      // It can still be renamed.
      assert.equal(reopened.save({ ...second, name: "Renamed" }).name, "Renamed");
    } finally {
      again.close();
    }
  }));

test("the property that gathers the records is detected by what it links to, whatever its name", () =>
  withRepo((repo, stats) => {
    const { db, sources, rel, column } = volumes(repo);
    assert.deepEqual(stats.groupSuggestion(db), { columnId: rel.id });
    // Seen from the sources, the link spreads each record instead of gathering them.
    assert.equal(stats.groupSuggestion(sources), null);
    // A relation to people is not where a record was printed; a property named like a work is the last resort.
    repo.deleteColumn(rel.id);
    const people = repo.create("People", true, undefined, "people");
    repo.addColumn(db, "Author", "relation", { relationTargetDatabaseId: people.database.id });
    assert.equal(stats.groupSuggestion(db), null);
    repo.db.prepare("UPDATE db_columns SET name='Album' WHERE id=?").run(column("Shelf").id);
    assert.deepEqual(stats.groupSuggestion(db), { columnId: column("Album").id });
  }));

test("10,000 records in 150 groups", () =>
  withRepo((repo, stats) => {
    const plates = repo.importCsv(
      "Many",
      ["Name", "Theme", "Tags", "Year", "Size"],
      ["title", "select", "multi_select", "number", "number"],
      Array.from({ length: 10_000 }, (_, i) => [`P${i}`, `T${i % 37}`, `a${i % 11}, b${i % 7}, c${i % 5}`, String(1900 + (i % 60)), String(i % 90)]),
    );
    const sources = repo.create("Volumes", true, undefined, "sources"),
      rel = repo.addColumn(plates.database.id, "Kept in", "relation", { relationTargetDatabaseId: sources.database.id }),
      volumeIds = Array.from({ length: 150 }, () => repo.createRow(sources.database.id).id),
      ids = idsOf(repo, plates.database.id);
    const insert = repo.db.prepare("INSERT OR REPLACE INTO db_cells(row_id,column_id,value_text) VALUES(?,?,?)");
    repo.db.transaction(() => ids.forEach((id, i) => insert.run(id, rel.id, JSON.stringify([volumeIds[(i * i) % 150]]))))();
    const id = (name: string) => plates.columns.find((c) => c.name === name)!.id;
    const specs: StatSpec[] = [
      { kind: "frequency", columnId: id("Theme"), limit: 50 },
      { kind: "crosstab", rowColumnId: id("Theme"), colColumnId: id("Tags"), limit: 30 },
      { kind: "cooccurrence", columnId: id("Tags"), limit: 40 },
      { kind: "trend", yearColumnId: id("Year"), seriesColumnId: id("Theme") },
      { kind: "numeric", columnId: id("Size") },
    ];
    for (const spec of specs) {
      const clock = (s: StatSpec) => {
        const from = performance.now();
        stats.compute(plates.database.id, ids, s);
        return performance.now() - from;
      };
      clock(spec);
      const plain = clock(spec),
        grouped = clock({ ...spec, groupColumnId: rel.id });
      console.log(`${spec.kind}: ${plain.toFixed(0)} ms by record, ${grouped.toFixed(0)} ms with groups`);
      // Far above what it takes, so a slow machine passes and a quadratic loop does not.
      assert.ok(grouped < 5000, `${spec.kind} took ${grouped} ms`);
    }
    const from = performance.now();
    assert.deepEqual(stats.groupSuggestion(plates.database.id), { columnId: rel.id });
    console.log(`suggestion: ${(performance.now() - from).toFixed(0)} ms`);
  }));
