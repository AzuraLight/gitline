import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as vm from "vm";

/**
 * The working-changes right-click menus (1.15.0): which items a row offers, in which order, for
 * each list git shows it in. Loaded in a sandbox with a stub GV, since menus.js is plain webview JS.
 */

type Item = { label: string; danger?: boolean; run: () => void } | "-";

const menusJs = fs.readFileSync(path.resolve(__dirname, "../../../media/webview/menus.js"), "utf8");

/**
 * Copies arrays and plain objects into this realm. Values from the vm sandbox have that realm's
 * Object / Array prototypes (and v.map would build its arrays there too), which deepStrictEqual
 * treats as different from ours.
 */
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

/** Builds the menus with a recording context menu; returns what a menu shows and what it posts. */
function harness() {
  const posted: Array<{ type: string; [k: string]: unknown }> = [];
  const context = vm.createContext({ document: { getElementById: () => null, addEventListener: () => undefined } });
  vm.runInContext(
    "var window = {}; window.__shown = [];" +
      "window.GV = { contextMenu: { show: function (x, y, items) { window.__shown.push(items); } } };",
    context,
  );
  vm.runInContext(menusJs, context);
  const create = vm.runInContext("window.GV.createMenus", context) as (app: unknown) => {
    forWorkFile: (f: unknown, x: number, y: number) => void;
    forWorkFolder: (p: string, group: string, entries: unknown[], x: number, y: number) => void;
  };
  const app = { UI: {}, state: {}, post: (type: string, extra?: Record<string, unknown>) => posted.push({ type, ...local(extra ?? {}) }) };
  const menus = create(app);
  const last = (): Item[] => local(vm.runInContext("window.__shown[window.__shown.length - 1] || []", context) as Item[]);
  const labelOf = (it: Item) => (it === "-" ? "—" : it.label);
  return {
    menus,
    labels: () => last().map(labelOf),
    danger: () =>
      last()
        .filter((it): it is Exclude<Item, "-"> => it !== "-")
        .filter((it) => it.danger)
        .map((it) => it.label),
    run: (label: string) => {
      const it = last().find((x) => x !== "-" && x.label === label) as Exclude<Item, "-"> | undefined;
      assert.ok(it, `item ${label} is in the menu: ${JSON.stringify(last().map(labelOf))}`);
      it!.run();
      return posted[posted.length - 1];
    },
  };
}

const row = (group: string, extra: Record<string, unknown> = {}) => ({ path: "src/a.ts", status: "M", group, ...extra });

describe("working-changes menus: one file", () => {
  it("an unstaged file: open, HEAD, stage, discard, .gitignore, reveal, copy", () => {
    const h = harness();
    h.menus.forWorkFile(row("unstaged"), 0, 0);
    assert.deepStrictEqual(h.labels(), [
      "Open Changes", "Open file", "Open File (HEAD)",
      "—",
      "Stage Changes", "Discard changes",
      "—",
      "Reveal in File Explorer", "Reveal in Explorer View",
      "—",
      "Copy Path", "Copy Relative Path",
    ]);
    assert.deepStrictEqual(h.danger(), ["Discard changes"]);
  });

  it("a staged file: unstage instead of stage, and discarding is still offered", () => {
    const h = harness();
    h.menus.forWorkFile(row("staged"), 0, 0);
    assert.deepStrictEqual(h.labels().slice(4, 6), ["Unstage Changes", "Discard changes"]);
  });

  it("an untracked file: no diff and no HEAD version, delete instead of discard, .gitignore offered", () => {
    const h = harness();
    h.menus.forWorkFile({ path: "new.txt", status: "?", group: "untracked" }, 0, 0);
    const labels = h.labels();
    assert.ok(!labels.includes("Open Changes"), "untracked has no diff");
    assert.ok(!labels.includes("Open File (HEAD)"), "untracked has no committed side");
    assert.deepStrictEqual(labels.slice(0, 4), ["Open file", "—", "Stage Changes", "Delete file"]);
    assert.ok(labels.includes("Add to .gitignore"), "a new file can be ignored");
  });

  it("a conflicted file: staging is offered (that marks it resolved), discarding is not", () => {
    const h = harness();
    h.menus.forWorkFile({ path: "c.txt", status: "U", group: "conflicted" }, 0, 0);
    const labels = h.labels();
    assert.deepStrictEqual(labels.slice(4, 5), ["Stage Changes"]);
    assert.ok(!labels.includes("Discard changes"));
    assert.ok(!labels.includes("Delete file"));
  });

  it("a modified tracked file is not offered .gitignore: the line would do nothing", () => {
    const h = harness();
    h.menus.forWorkFile(row("unstaged"), 0, 0);
    assert.ok(!h.labels().includes("Add to .gitignore"));
  });

  it("each action posts the message the host understands, and Copy Path asks for the full path", () => {
    const h = harness();
    h.menus.forWorkFile(row("unstaged"), 0, 0);
    assert.deepStrictEqual(h.run("Stage Changes"), { type: "workStage", paths: ["src/a.ts"] });
    h.menus.forWorkFile(row("unstaged"), 0, 0);
    assert.deepStrictEqual(h.run("Discard changes"), { type: "workDiscardFile", path: "src/a.ts", group: "unstaged" });
    h.menus.forWorkFile(row("unstaged"), 0, 0);
    assert.deepStrictEqual(h.run("Open Changes"), { type: "openWorkDiff", path: "src/a.ts", group: "unstaged" });
    h.menus.forWorkFile(row("unstaged"), 0, 0);
    assert.deepStrictEqual(h.run("Copy Path"), { type: "copyWorkPath", path: "src/a.ts", folder: false });
    h.menus.forWorkFile(row("unstaged"), 0, 0);
    assert.deepStrictEqual(h.run("Copy Relative Path"), { type: "copyText", text: "src/a.ts" });
    // A file git already tracks cannot be ignored: the line would change nothing.
    h.menus.forWorkFile({ path: "new.txt", status: "?", group: "untracked" }, 0, 0);
    assert.deepStrictEqual(h.run("Add to .gitignore"), { type: "workAddToGitignore", path: "new.txt", folder: false });
  });

  it("a rename's HEAD version is its old path, so Open File (HEAD) carries it", () => {
    const h = harness();
    h.menus.forWorkFile(row("staged", { status: "R", orig: "src/old.ts" }), 0, 0);
    assert.deepStrictEqual(h.run("Open File (HEAD)"), { type: "openWorkFileHead", path: "src/a.ts", oldPath: "src/old.ts" });
  });
});

describe("working-changes menus: one folder", () => {
  const entries = [
    { path: "src/api/a.ts", status: "M", group: "unstaged" },
    { path: "src/api/b.ts", status: "M", group: "unstaged" },
  ];

  it("stages the files under it in one message, and discards them through the host's one confirmation", () => {
    const h = harness();
    h.menus.forWorkFolder("src/api", "unstaged", entries, 0, 0);
    assert.deepStrictEqual(h.labels().slice(0, 2), ["Stage Folder", "Discard Changes in Folder"]);
    assert.deepStrictEqual(h.danger(), ["Discard Changes in Folder"]);
    assert.deepStrictEqual(h.run("Stage Folder"), { type: "workStage", paths: ["src/api/a.ts", "src/api/b.ts"] });
    h.menus.forWorkFolder("src/api", "unstaged", entries, 0, 0);
    assert.deepStrictEqual(h.run("Discard Changes in Folder"), {
      type: "workDiscardFiles",
      items: [{ path: "src/api/a.ts", group: "unstaged" }, { path: "src/api/b.ts", group: "unstaged" }],
    });
  });

  it("in Staged Changes it unstages, and the folder itself is what reveal, copy and .gitignore act on", () => {
    const staged = [{ path: "src/api/a.ts", status: "M", group: "staged" }];
    const h = harness();
    h.menus.forWorkFolder("src/api", "staged", staged, 0, 0);
    assert.deepStrictEqual(h.labels().slice(0, 2), ["Unstage Folder", "Discard Changes in Folder"]);
    assert.deepStrictEqual(h.run("Unstage Folder"), { type: "workUnstage", paths: ["src/api/a.ts"] });
    h.menus.forWorkFolder("src/api", "staged", staged, 0, 0);
    assert.deepStrictEqual(h.run("Copy Path"), { type: "copyWorkPath", path: "src/api", folder: true });
    h.menus.forWorkFolder("src/api", "staged", staged, 0, 0);
    assert.deepStrictEqual(h.run("Reveal in File Explorer"), { type: "revealWorkFileInExplorer", path: "src/api", folder: true });
    h.menus.forWorkFolder("src/api", "staged", staged, 0, 0);
    assert.deepStrictEqual(h.run("Copy Relative Path"), { type: "copyText", text: "src/api" });
  });

  it("a folder of new files can be ignored as a folder; one holding tracked files cannot", () => {
    const fresh = harness();
    fresh.menus.forWorkFolder("src/api", "unstaged", [{ path: "src/api/a.ts", status: "?", group: "untracked" }], 0, 0);
    assert.deepStrictEqual(fresh.run("Add to .gitignore"), { type: "workAddToGitignore", path: "src/api", folder: true });

    const mixed = harness();
    mixed.menus.forWorkFolder("src/api", "unstaged", [
      { path: "src/api/a.ts", status: "?", group: "untracked" },
      { path: "src/api/b.ts", status: "M", group: "unstaged" },
    ], 0, 0);
    assert.ok(!mixed.labels().includes("Add to .gitignore"), "a tracked file cannot be ignored");
  });

  it("a conflicted folder offers no discard", () => {
    const h = harness();
    h.menus.forWorkFolder("src/api", "conflicted", [{ path: "src/api/a.ts", status: "U", group: "conflicted" }], 0, 0);
    assert.deepStrictEqual(h.labels().slice(0, 1), ["Stage Folder"]);
    assert.deepStrictEqual(h.danger(), []);
  });
});
