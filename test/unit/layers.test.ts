import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";

// src/core is the part without VS Code: unit tests load it directly. It must not import `vscode`,
// nor anything outside src/core (src/host, src/extension.ts) — not even types.

const root = path.resolve(__dirname, "../../..");
const coreDir = path.join(root, "src/core");

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? tsFiles(full) : e.name.endsWith(".ts") ? [full] : [];
  });
}

type Ref = { spec: string | null; pos: number; path?: boolean };

/**
 * Every module a file names: import / export … from, import = require, require(), import(),
 * `import("x")` in a type, and `/// <reference types | path>`. spec null = not a plain string;
 * path = a file path (`/// <reference path>`), relative even without "./".
 */
function references(sf: ts.SourceFile): Ref[] {
  const out: Ref[] = [];
  const add = (e: ts.Node | undefined, n: ts.Node) => out.push({ spec: e && ts.isStringLiteral(e) ? e.text : null, pos: n.getStart(sf) });
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n)) add(n.moduleSpecifier, n);
    else if (ts.isExportDeclaration(n) && n.moduleSpecifier) add(n.moduleSpecifier, n);
    else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) add(n.moduleReference.expression, n);
    else if (ts.isImportTypeNode(n)) add(ts.isLiteralTypeNode(n.argument) ? n.argument.literal : undefined, n);
    else if (ts.isCallExpression(n)) {
      const isRequire = ts.isIdentifier(n.expression) && n.expression.text === "require";
      if (isRequire || n.expression.kind === ts.SyntaxKind.ImportKeyword) add(n.arguments[0], n);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  for (const r of sf.typeReferenceDirectives) out.push({ spec: r.fileName, pos: r.pos });
  for (const r of sf.referencedFiles) out.push({ spec: r.fileName, pos: r.pos, path: true });
  return out;
}

describe("layers: src/core stays free of VS Code", () => {
  it("imports neither vscode nor anything outside src/core", () => {
    const files = tsFiles(coreDir);
    const seen: string[] = [];
    const bad: string[] = [];
    for (const file of files) {
      const sf = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      for (const { spec, pos, path: isPath } of references(sf)) {
        const at = `${path.relative(root, file)}:${sf.getLineAndCharacterOfPosition(pos).line + 1}`;
        if (spec === null) {
          bad.push(`${at} (module name is not a plain string)`);
          continue;
        }
        seen.push(spec);
        const local = isPath || spec.startsWith(".");
        const outside = local && path.relative(coreDir, path.resolve(path.dirname(file), spec)).startsWith("..");
        if (spec === "vscode" || outside) bad.push(`${at} ${spec}`);
      }
    }
    assert.ok(files.length >= 10, `read ${files.length} files under src/core`);
    assert.ok(seen.includes("crypto"), "gitExec.ts's crypto import was found");
    assert.deepStrictEqual(bad, []);
  });
});
