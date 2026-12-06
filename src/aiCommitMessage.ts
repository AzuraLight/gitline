import * as vscode from "vscode";
import {
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  buildCommitPrompt,
  cleanGeneratedCommitMessage,
  readChangeSummary,
  readRecentSubjects,
  type CommitMessageSettings,
} from "./commitMessage";
import { AiMessageError } from "./commitMessageError";

/**
 * The AI side of "Generate commit message" (1.15.0): VS Code's language model API — the same models
 * Copilot Chat uses, with the user's own consent and quota. The panel asks; nothing is generated
 * without a click. The provider picks the vendor and the model its family (or id), the prompt is the
 * instruction text; commitMessage.ts builds the request and cleans the answer.
 */

/** The model API is 1.90+ and still absent on older builds: typed structurally so it can be checked. */
type ChatModel = {
  name: string;
  id: string;
  vendor: string;
  family: string;
  sendRequest(
    messages: unknown[],
    options?: unknown,
    token?: vscode.CancellationToken,
  ): Thenable<{ text: AsyncIterable<string> }>;
};
type ChatSelector = { vendor?: string; family?: string; id?: string };
type LmApi = { selectChatModels(selector?: ChatSelector): Thenable<ChatModel[]> };
type MessageCtor = { User(content: string, name?: string): unknown };

function lmApi(): LmApi | null {
  const lm = (vscode as unknown as { lm?: LmApi }).lm;
  return lm && typeof lm.selectChatModels === "function" ? lm : null;
}

function messageCtor(): MessageCtor | null {
  const ctor = (vscode as unknown as { LanguageModelChatMessage?: MessageCtor }).LanguageModelChatMessage;
  return ctor && typeof ctor.User === "function" ? ctor : null;
}

/** The configured provider / model, with the defaults filled in for empty settings. */
export function readCommitMessageSettings(): CommitMessageSettings {
  const config = vscode.workspace.getConfiguration("gitline.commitMessage");
  const provider = (config.get<string>("provider", DEFAULT_PROVIDER) ?? "").trim();
  const model = (config.get<string>("model", DEFAULT_MODEL) ?? "").trim();
  return {
    provider: provider || DEFAULT_PROVIDER,
    model: model || DEFAULT_MODEL,
    prompt: config.get<string>("prompt", "") ?? "",
  };
}

/**
 * The model to ask: the configured vendor and family first, then the same vendor's id, then any
 * model of that vendor (a family name that VS Code renamed still works), and as a last resort the
 * family across vendors — a provider id that is not installed must not leave the button dead when a
 * model is right there. Throws "no-models" with what is available.
 */
export async function pickChatModel(settings: CommitMessageSettings): Promise<ChatModel> {
  const lm = lmApi();
  if (!lm) throw new AiMessageError("no-api");
  const vendor = settings.provider.trim();
  const model = settings.model.trim();
  const tries: ChatSelector[] = [];
  if (vendor && model) tries.push({ vendor, family: model }, { vendor, id: model });
  if (vendor) tries.push({ vendor });
  if (model) tries.push({ family: model }, { id: model });
  for (const selector of tries) {
    const models = await lm.selectChatModels(selector);
    if (models.length) return models[0];
  }
  // Nothing matched any selector: name every model that could be used instead.
  const available = await lm.selectChatModels();
  const names = available
    .map((m) => `${m.vendor}/${m.family || m.id}`)
    .filter((n, i, all) => all.indexOf(n) === i);
  throw new AiMessageError("no-models", names.join(", "));
}

/**
 * Generates the message for the working tree of `root`. Throws AiMessageError when there is nothing
 * to describe, no model, or the model refuses or returns nothing usable.
 */
export async function generateCommitMessage(
  root: string,
  settings: CommitMessageSettings,
  token: vscode.CancellationToken,
): Promise<string> {
  const [summary, subjects] = await Promise.all([readChangeSummary(root), readRecentSubjects(root)]);
  if (!summary.trim()) throw new AiMessageError("no-changes");
  // Before the consent dialog: a user without a model should not be asked to allow one.
  const model = await pickChatModel(settings);
  const ctor = messageCtor();
  if (!ctor) throw new AiMessageError("no-api");
  const request = buildCommitPrompt(settings.prompt, subjects, summary);
  let response: { text: AsyncIterable<string> };
  try {
    // The justification is what VS Code's one-time consent dialog shows the user.
    response = await model.sendRequest(
      [ctor.User(request)],
      { justification: vscode.l10n.t("Gitline writes a commit message from your uncommitted changes.") },
      token,
    );
  } catch (e: unknown) {
    throw new AiMessageError("refused", describeModelError(e));
  }
  let raw = "";
  for await (const chunk of response.text) {
    raw += chunk;
    if (token.isCancellationRequested) break;
  }
  const message = cleanGeneratedCommitMessage(raw);
  if (!message) throw new AiMessageError("empty-answer");
  return message;
}

/** A model error as the reason the user can act on (not allowed, out of quota, gone). */
function describeModelError(e: unknown): string {
  const error = e as { code?: unknown; message?: unknown };
  const code = typeof error?.code === "string" ? error.code : "";
  if (code === "NoPermissions") {
    return vscode.l10n.t("Gitline is not allowed to use this AI model. Allow it when VS Code asks, or in the AI settings.");
  }
  if (code === "Blocked") {
    return vscode.l10n.t("This AI model's quota is used up right now. Try again later, or pick another model.");
  }
  if (code === "NotFound") {
    return vscode.l10n.t("This AI model is no longer available. Pick another one in the settings.");
  }
  return typeof error?.message === "string" && error.message.trim() ? error.message.trim() : String(e);
}
