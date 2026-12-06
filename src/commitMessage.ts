import * as fs from "fs";
import * as path from "path";
import { runGitCommand } from "./gitExec";
import { readWorkingFiles, type WorkFile, type WorkFiles } from "./workTree";

/**
 * What an AI commit message is written from (1.15.0): the instructions, the repository's own style
 * and the change itself. No VS Code here — the model side is aiCommitMessage.ts, the prompt and the
 * answer are assembled and cleaned here so both can be tested without an editor.
 */

/** Enough of a diff to see the shape of a change; a whole refactor would bury the model. */
export const MAX_DIFF_CHARS = 12_000;
/** New files have no diff, so their beginning stands in for one — for a few of them only. */
export const MAX_UNTRACKED_PREVIEWS = 3;
const MAX_UNTRACKED_CHARS = 1_200;
const MAX_MESSAGE_LINES = 20;
const MAX_MESSAGE_CHARS = 1_000;

export type CommitMessageSettings = { provider: string; model: string; prompt: string };

export const DEFAULT_PROVIDER = "copilot";
export const DEFAULT_MODEL = "gpt-4o";

/**
 * Conventional Commits with a scope. Kept in step with the `gitline.commitMessage.prompt` default in
 * package.json: this one is the fallback for a setting the user emptied.
 */
export const DEFAULT_PROMPT = [
  "You write Git commit messages.",
  "",
  "Reply with the commit message only — no explanation, no quotes, no Markdown fences.",
  "",
  "Format: Conventional Commits with a scope.",
  "",
  "<type>(<scope>): <subject>",
  "",
  "- type: feat, fix, docs, style, refactor, perf, test, build, ci, chore or revert — whichever fits the change",
  "- scope: the module, folder or feature the change touches, in one word; leave it out only when nothing fits",
  "- subject: imperative mood, lowercase, no trailing period, at most 72 characters",
  "- add a short body — one or two sentences after a blank line — only when the reason for the change is not obvious from the subject",
  "- write in the language the repository's recent commit messages use",
].join("\n");

/** The instructions to follow: a prompt the user emptied falls back to the default. */
export function instructionsOf(prompt: string): string {
  const text = (prompt ?? "").trim();
  return text ? text : DEFAULT_PROMPT;
}

/** The whole user message: instructions, the repository's style, then the change. */
export function buildCommitPrompt(instructions: string, recentSubjects: string[], changeSummary: string): string {
  const parts: string[] = [instructionsOf(instructions)];
  const subjects = recentSubjects.map((s) => s.trim()).filter(Boolean);
  if (subjects.length) {
    parts.push("Recent commit subjects in this repository (follow their style and language):\n" + subjects.map((s) => `- ${s}`).join("\n"));
  }
  parts.push("The change to describe:\n\n" + changeSummary.trim());
  return parts.join("\n\n");
}

/**
 * The model's answer as a commit message: fences, a "Commit message:" label, wrapping quotes and
 * bold marks come off, blank lines collapse, and the answer is cut to a message-sized shape. An
 * answer with nothing usable in it returns "" (the caller says so instead of committing a blank).
 */
export function cleanGeneratedCommitMessage(raw: string): string {
  let text = (raw ?? "").replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").trim();
  if (!text) return "";

  // The whole answer in one fence (``` or ```text) — the fence is the model talking, not the message.
  const fenced = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fenced) text = fenced[1].trim();

  // A label some models put in front of their answer, in the languages Gitline speaks.
  text = text.replace(/^(?:commit\s+(?:message|msg)|message|커밋\s*메시지|提交(?:信息|消息))\s*[:：]\s*/i, "").trim();

  // One pair of quotes (or backticks) around everything.
  const quoted = /^(["'`])([\s\S]*)\1$/.exec(text);
  if (quoted) text = quoted[2].trim();

  const lines = text.split("\n").map((line) => {
    const trimmed = line.trimEnd();
    // A subject the model marked up instead of writing plainly.
    const bold = /^\s*\*\*([^*]+)\*\*\s*$/.exec(trimmed);
    if (bold) return bold[1].trim();
    const ticked = /^\s*`([^`]+)`\s*$/.exec(trimmed);
    if (ticked) return ticked[1].trim();
    return trimmed;
  });

  const body = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const cut = body.split("\n").slice(0, MAX_MESSAGE_LINES).join("\n");
  return cut.slice(0, MAX_MESSAGE_CHARS).trim();
}

/** The changed files as lines — new, changed and conflicted, each with git's status letter. */
function appendGroup(lines: string[], label: string, files: WorkFile[]): void {
  if (!files.length) return;
  lines.push(`${label}:`);
  for (const f of files) lines.push(`  ${f.status} ${f.orig ? `${f.orig} → ${f.path}` : f.path}`);
}

async function tryGit(cwd: string, args: string[]): Promise<string> {
  try {
    return await runGitCommand(cwd, args);
  } catch {
    return "";
  }
}

/** Staged changes when there are any, otherwise the unstaged ones: the diff the message describes. */
async function readDiff(cwd: string, files: WorkFiles): Promise<string> {
  let diff = await tryGit(cwd, ["diff", "--no-color", ...(files.staged.length ? ["--cached"] : [])]);
  if (!diff.trim() && files.staged.length) diff = await tryGit(cwd, ["diff", "--no-color"]);
  if (!diff.trim()) return "";
  if (diff.length > MAX_DIFF_CHARS) {
    return `Diff (truncated at ${MAX_DIFF_CHARS} characters):\n` + diff.slice(0, MAX_DIFF_CHARS) + "\n…";
  }
  return "Diff:\n" + diff;
}

/** A new file has no diff; its beginning stands in for one. Binary and huge files are skipped. */
async function readUntrackedPreviews(cwd: string, untracked: WorkFile[]): Promise<string> {
  const out: string[] = [];
  for (const f of untracked.slice(0, MAX_UNTRACKED_PREVIEWS)) {
    const abs = path.join(cwd, f.path);
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > 200_000) continue;
      const buf = fs.readFileSync(abs);
      if (buf.subarray(0, 4096).includes(0)) continue; // binary
      out.push(`New file ${f.path}:\n` + buf.toString("utf8").slice(0, MAX_UNTRACKED_CHARS));
    } catch {
      // A folder (a submodule) or a file that went away: the path alone still says something.
    }
  }
  return out.join("\n\n");
}

/** The change as the model gets it; "" when the working tree has nothing to describe. */
export async function readChangeSummary(cwd: string): Promise<string> {
  const files = await readWorkingFiles(cwd);
  const list: string[] = [];
  appendGroup(list, "Conflicted", files.conflicted);
  appendGroup(list, "Staged", files.staged);
  appendGroup(list, "Changed (not staged)", files.unstaged);
  appendGroup(list, "Untracked", files.untracked);
  if (!list.length) return "";
  const [diff, previews] = await Promise.all([readDiff(cwd, files), readUntrackedPreviews(cwd, files.untracked)]);
  return [list.join("\n"), diff, previews].filter((p) => p.trim()).join("\n\n");
}

/** The last few subjects: they tell the model the repository's language and style. */
export async function readRecentSubjects(cwd: string, count = 10): Promise<string[]> {
  const out = await tryGit(cwd, ["log", `-${count}`, "--format=%s"]);
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
