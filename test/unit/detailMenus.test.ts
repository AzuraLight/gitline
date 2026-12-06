import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as vm from "vm";
import { restoreFileFromCommit } from "../../src/gitPanelActions";
import { TempRepo } from "../helpers/tempRepo";

type Item = { label: string; danger?: boolean; run: () => void } | "-";

const menusJs = fs.readFileSync(path.resolve(__dirname, "../../../media/webview/menus.js"), "utf8");

function local<T>(v: T): T {
  if (Array.isArray(v)) {
    const list: unknown[] = [];
    for (const x of v as unknown[]) list.push(local(x));
    return list as unknown as T;
  }
  if (v && typeof v === "object" && (v as object).constructor?.name === "Object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v)) out[k] = local((v as Record<string, unknown>)[k]);
    return out as T;
  }
  return v;
}

function harness(initialFilter = "") {
  const posted: Array<{ type: string; [k: string]: unknown }> = [];
  const state = { pathFilter: initialFilter };
  const calls: string[] = [];
  const context = vm.createContext({ document: { getElementById: () => null, addEventListener: () => undefined } });
  vm.runInContext(
    "var window = {}; window.__shown = [];" +
      "window.GV = { contextMenu: { show: function (x, y, items) { window.__shown.push(items); } } };",
    context,
  );
  vm.runInContext(menusJs, context);
  const create = vm.runInContext("window.GV.createMenus", context) as (app: unknown) => {
    forDetailFile: (f: unknown, ctx: unknown, x: number, y: number) => void;
    forDetailFolder: (folderPath: string, ctx: unknown, x: number, y: number) => void;
    forDetailArea: (ctx: unknown, x: number, y: number) => void;
  };
  const app = {
    UI: {},
    state,
    actions: {
      filterByPath: (p: string) => {
        state.pathFilter = p;
        calls.push(`filter:${p}`);
      },
    },
    post: (type: string, extra?: Record<string, unknown>) => posted.push({ type, ...local(extra ?? {}) }),
  };
  const menus = create(app);
  const last = (): Item[] => local(vm.runInContext("window.__shown[window.__shown.length - 1] || []", context) as Item[]);
  const labelOf = (it: Item) => (it === "-" ? "—" : it.label);
  return {
    menus,
    state,
    calls,
    labels: () => last().map(labelOf),
    run: (label: string) => {
      const it = last().find((x) => x !== "-" && x.label === label) as Exclude<Item, "-"> | undefined;
      assert.ok(it, `item ${label} is in the menu: ${JSON.stringify(last().map(labelOf))}`);
      it!.run();
      return posted[posted.length - 1];
    },
  };
}

describe("detail pane menus: changed file", () => {
  it("shows open, revision, working file, filter, checkout, reveal and copy for a modified commit file", () => {
    const h = harness();
    h.menus.forDetailFile(
      { path: "src/a.ts", status: "M" },
      { mode: "commit", hash: "1234567abcdef" },
      0,
      0,
    );
    assert.deepStrictEqual(h.labels(), [
      "Open Changes",
      "Open File (Revision)",
      "Open file",
      "—",
      "Filter Graph by File",
      "—",
      "Checkout File from This Commit…",
      "—",
      "Reveal in File Explorer",
      "Reveal in Explorer View",
      "—",
      "Copy Path",
      "Copy Relative Path",
    ]);
    assert.deepStrictEqual(h.run("Open Changes"), {
      type: "openFileDiff",
      hash: "1234567abcdef",
      path: "src/a.ts",
      status: "M",
      oldPath: "",
    });
    assert.deepStrictEqual(h.run("Open File (Revision)"), {
      type: "openDetailFileAtRev",
      rev: "1234567abcdef",
      path: "src/a.ts",
      parent: false,
    });
    assert.deepStrictEqual(h.run("Checkout File from This Commit…"), {
      type: "restoreCommitFile",
      hash: "1234567abcdef",
      path: "src/a.ts",
      parent: false,
    });
    assert.deepStrictEqual(h.run("Copy Relative Path"), { type: "copyText", text: "src/a.ts" });
  });

  it("offers previous revision and restore-deleted for a deleted commit file", () => {
    const h = harness();
    h.menus.forDetailFile(
      { path: "src/gone.ts", status: "D" },
      { mode: "commit", hash: "abcdef1234567" },
      0,
      0,
    );
    const labels = h.labels();
    assert.ok(labels.includes("Open File (Previous Revision)"));
    assert.ok(labels.includes("Restore Deleted File…"));
    assert.deepStrictEqual(h.run("Open File (Previous Revision)"), {
      type: "openDetailFileAtRev",
      rev: "abcdef1234567",
      path: "src/gone.ts",
      parent: true,
    });
    assert.deepStrictEqual(h.run("Restore Deleted File…"), {
      type: "restoreCommitFile",
      hash: "abcdef1234567",
      path: "src/gone.ts",
      parent: true,
    });
  });

  it("uses compare/stash diff and revision targets without commit checkout", () => {
    const cmp = harness();
    cmp.menus.forDetailFile(
      { path: "src/b.ts", status: "R", oldPath: "src/old.ts" },
      { mode: "compare", a: "1111111", b: "2222222" },
      0,
      0,
    );
    assert.ok(!cmp.labels().includes("Checkout File from This Commit…"));
    assert.deepStrictEqual(cmp.run("Open Changes"), {
      type: "openCompareFileDiff",
      a: "1111111",
      b: "2222222",
      path: "src/b.ts",
      status: "R",
      oldPath: "src/old.ts",
    });
    assert.deepStrictEqual(cmp.run("Open File (Revision)"), {
      type: "openDetailFileAtRev",
      rev: "2222222",
      path: "src/b.ts",
      parent: false,
    });

    const st = harness();
    st.menus.forDetailFile(
      { path: "src/c.ts", status: "D" },
      { mode: "stash", hash: "stash@{0}" },
      0,
      0,
    );
    assert.deepStrictEqual(st.run("Open Changes"), {
      type: "openStashFileDiff",
      hash: "stash@{0}",
      path: "src/c.ts",
      oldPath: "",
    });
    assert.deepStrictEqual(st.run("Open File (Previous Revision)"), {
      type: "openDetailFileAtRev",
      rev: "stash@{0}^1",
      path: "src/c.ts",
      parent: false,
    });
  });

  it("toggles Clear file filter when the graph is already filtered to the file", () => {
    const h = harness("src/a.ts");
    h.menus.forDetailFile({ path: "src/a.ts", status: "M" }, { mode: "commit", hash: "1234567" }, 0, 0);
    assert.ok(h.labels().includes("Clear file filter"));
    h.run("Clear file filter");
    assert.deepStrictEqual(h.calls, ["filter:"]);
  });
});

describe("detail pane menus: folder and blank area", () => {
  it("folder menu filters by folder, expands/collapses all, reveals and copies paths", () => {
    const h = harness();
    let expanded = 0;
    let collapsed = 0;
    h.menus.forDetailFolder(
      "src/api",
      {
        mode: "commit",
        hash: "1234567",
        expandAll: () => expanded++,
        collapseAll: () => collapsed++,
      },
      0,
      0,
    );
    assert.deepStrictEqual(h.labels(), [
      "Filter Graph by Folder",
      "—",
      "Expand All",
      "Collapse All",
      "—",
      "Reveal in File Explorer",
      "Reveal in Explorer View",
      "—",
      "Copy Path",
      "Copy Relative Path",
    ]);
    h.run("Filter Graph by Folder");
    assert.strictEqual(h.state.pathFilter, "src/api");
    h.run("Expand All");
    h.run("Collapse All");
    assert.strictEqual(expanded, 1);
    assert.strictEqual(collapsed, 1);
    assert.deepStrictEqual(h.run("Reveal in File Explorer"), {
      type: "revealDetailFileInOs",
      path: "src/api",
      folder: true,
    });
    assert.deepStrictEqual(h.run("Copy Path"), { type: "copyDetailPath", path: "src/api" });
  });

  it("area menu toggles view, expands/collapses in tree mode, opens patch and copies SHA", () => {
    const h = harness("src/a.ts");
    let toggled = 0;
    h.menus.forDetailArea(
      {
        mode: "commit",
        hash: "1234567abcdef",
        fileView: "tree",
        hasFolders: true,
        toggleFileView: () => toggled++,
        expandAll: () => undefined,
        collapseAll: () => undefined,
      },
      0,
      0,
    );
    assert.deepStrictEqual(h.labels(), [
      "View as list",
      "Expand All",
      "Collapse All",
      "—",
      "Open patch view",
      "Copy SHA",
      "—",
      "Clear file filter",
    ]);
    h.run("View as list");
    assert.strictEqual(toggled, 1);
    assert.deepStrictEqual(h.run("Open patch view"), { type: "openCommitPatch", hash: "1234567abcdef" });
    assert.deepStrictEqual(h.run("Copy SHA"), { type: "copyText", text: "1234567abcdef" });
  });
});

describe("restoreFileFromCommit", function () {
  this.timeout(30_000);
  let repo: TempRepo;

  before(() => {
    repo = new TempRepo();
  });

  after(() => repo.dispose());

  it("checks out the file content from the chosen commit literally", async () => {
    repo.write("[a].txt", "v1\n");
    const c1 = repo.commitAll("v1");
    repo.write("[a].txt", "v2\n");
    repo.write("b.txt", "b2\n");
    repo.commitAll("v2");

    await restoreFileFromCommit(repo.root, c1, "[a].txt");
    assert.strictEqual(fs.readFileSync(path.join(repo.root, "[a].txt"), "utf8"), "v1\n");
    assert.strictEqual(fs.readFileSync(path.join(repo.root, "b.txt"), "utf8"), "b2\n");
    await assert.rejects(restoreFileFromCommit(repo.root, "--bad", "[a].txt"));
  });
});
