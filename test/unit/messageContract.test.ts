import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";

// The webview (plain JS) and the host (TypeScript) agree on message `type`s by name only: renaming
// one side compiles and runs, and the message is then dropped. These checks read both sides' source.

const root = path.resolve(__dirname, "../../..");
const webviewDir = path.join(root, "media/webview");

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
}

function walk(node: ts.Node, visit: (n: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (c) => walk(c, visit));
}

function where(sf: ts.SourceFile, node: ts.Node): string {
  return `${path.relative(root, sf.fileName)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
}

const protocolFile = path.join(root, "src/host/protocol.ts");
const workFile = path.join(root, "src/host/workTreePanel.ts");
let program: ts.Program | undefined;

/** One program for both files, built on first use with the project's compiler settings. */
function getProgram(): ts.Program {
  if (!program) {
    const config = ts.parseJsonConfigFileContent(ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile).config, ts.sys, root);
    program = ts.createProgram([protocolFile, workFile], config.options);
  }
  return program;
}

/** The members of a union type alias, through the type checker (follows aliases in other files). */
function unionMembers(file: string, aliasName: string): { members: ts.Type[]; at: ts.Node } {
  const sf = getProgram().getSourceFile(file);
  assert.ok(sf, `${file} is in the program`);
  const alias = sf.statements.find((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === aliasName);
  assert.ok(alias, `type ${aliasName} in ${file}`);
  const union = getProgram().getTypeChecker().getTypeAtLocation(alias.name);
  assert.ok(union.isUnion(), `${aliasName} is a union`);
  return { members: union.types, at: alias };
}

function literal(t: ts.Type, what: string): string {
  assert.ok(t.isStringLiteral(), `${what} is not one string: ${getProgram().getTypeChecker().typeToString(t)}`);
  return t.value;
}

/** `type` of every member of HostMessage (src/host/protocol.ts). */
function hostMessageTypes(): Set<string> {
  const checker = getProgram().getTypeChecker();
  const { members, at } = unionMembers(protocolFile, "HostMessage");
  return new Set(members.map((m) => {
    const prop = checker.getPropertyOfType(m, "type");
    assert.ok(prop, `a HostMessage member has no type: ${checker.typeToString(m)}`);
    return literal(checker.getTypeOfSymbolAtLocation(prop, at), "HostMessage type");
  }));
}

/** Property names of `var handlers = { … }` in main.js: the types the webview acts on. */
function webviewHandlerTypes(): Set<string> {
  const sf = parse(path.join(webviewDir, "main.js"));
  const out = new Set<string>();
  walk(sf, (n) => {
    if (!ts.isVariableDeclaration(n) || !ts.isIdentifier(n.name) || n.name.text !== "handlers") return;
    assert.ok(n.initializer && ts.isObjectLiteralExpression(n.initializer), "handlers is an object literal");
    for (const p of n.initializer.properties) {
      assert.ok(p.name && ts.isIdentifier(p.name), `handler name is not a plain name at ${where(sf, p)}`);
      out.add(p.name.text);
    }
  });
  return out;
}

/**
 * String values of `var NAME = { … }` in the same file (only `prop`'s when given). Null unless there
 * is exactly one such object and every value in it is a string.
 */
function objectStrings(sf: ts.SourceFile, name: string, prop?: string): string[] | null {
  const objects: ts.ObjectLiteralExpression[] = [];
  walk(sf, (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer && ts.isObjectLiteralExpression(n.initializer)) {
      objects.push(n.initializer);
    }
  });
  if (objects.length !== 1) return null;
  const values: string[] = [];
  for (const p of objects[0].properties) {
    if (!ts.isPropertyAssignment(p) || !ts.isStringLiteral(p.initializer)) return null;
    if (prop === undefined || (ts.isIdentifier(p.name) && p.name.text === prop)) values.push(p.initializer.text);
  }
  return values;
}

/** The types a `post(...)` first argument can be; null when it cannot be worked out from the source. */
function sentTypes(sf: ts.SourceFile, e: ts.Expression): string[] | null {
  if (ts.isStringLiteral(e)) return [e.text];
  const both = (a: string[] | null, b: string[] | null) => (a && b ? a.concat(b) : null);
  if (ts.isConditionalExpression(e)) return both(sentTypes(sf, e.whenTrue), sentTypes(sf, e.whenFalse));
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
    return both(sentTypes(sf, e.left), sentTypes(sf, e.right));
  }
  if (ts.isElementAccessExpression(e) && ts.isIdentifier(e.expression)) return objectStrings(sf, e.expression.text);
  if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) {
    const v = objectStrings(sf, e.expression.text, e.name.text);
    return v && v.length ? v : null;
  }
  return null;
}

/** Every type the webview sends: first argument of `post(...)` / `x.post(...)` in media/webview. */
function webviewSentTypes(): { types: Set<string>; unresolved: string[] } {
  const types = new Set<string>();
  const unresolved: string[] = [];
  for (const name of fs.readdirSync(webviewDir).filter((f) => f.endsWith(".js"))) {
    const sf = parse(path.join(webviewDir, name));
    walk(sf, (n) => {
      if (!ts.isCallExpression(n)) return;
      const callee = n.expression;
      const isPost = (ts.isIdentifier(callee) && callee.text === "post") || (ts.isPropertyAccessExpression(callee) && callee.name.text === "post");
      if (!isPost) return;
      const got = n.arguments.length ? sentTypes(sf, n.arguments[0]) : null;
      if (got) got.forEach((t) => types.add(t));
      else unresolved.push(where(sf, n));
    });
  }
  return { types, unresolved };
}

/**
 * What the host routes: `….type === "x"` in panelWebview.ts, plus WorkMessageType (workTreePanel.ts),
 * which the panel routes as a whole and whose switch the compiler holds to the list.
 */
function hostHandledTypes(): Set<string> {
  const out = new Set<string>();
  const isTypeAccess = (e: ts.Expression) => ts.isPropertyAccessExpression(e) && e.name.text === "type";
  walk(parse(path.join(root, "src/host/panelWebview.ts")), (n) => {
    if (!ts.isBinaryExpression(n) || n.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return;
    if (isTypeAccess(n.left) && ts.isStringLiteral(n.right)) out.add(n.right.text);
    if (isTypeAccess(n.right) && ts.isStringLiteral(n.left)) out.add(n.left.text);
  });
  for (const m of unionMembers(workFile, "WorkMessageType").members) out.add(literal(m, "WorkMessageType"));
  return out;
}

const sorted = (s: Iterable<string>) => [...s].sort();

describe("webview ↔ host message types", function () {
  this.timeout(60_000);

  it("the webview has a handler for every HostMessage, and nothing else", () => {
    const host = hostMessageTypes();
    const webview = webviewHandlerTypes();
    assert.ok(host.has("graphPayload") && host.has("opDone"), sorted(host).join(" "));
    assert.ok(webview.has("graphPayload"), sorted(webview).join(" "));
    assert.deepStrictEqual(sorted(webview), sorted(host));
  });

  it("the host handles every type the webview sends", () => {
    const { types, unresolved } = webviewSentTypes();
    assert.deepStrictEqual(unresolved, [], "post(...) calls whose type cannot be read from the source");
    const handled = hostHandledTypes();
    for (const known of ["requestGraph", "workStage", "openFileDiff"]) assert.ok(types.has(known), `webview sends ${known}`);
    assert.ok(handled.has("requestGraph") && handled.has("workStage"), sorted(handled).join(" "));
    assert.deepStrictEqual(sorted(types).filter((t) => !handled.has(t)), []);
  });
});
