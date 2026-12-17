/**
 * The model catalogue the model menu offers, per AI: its newest models (the
 * menu's main rows) and older ones (under "More models"). Ids are what each
 * CLI's `--model` takes; names are as the provider writes them. OpenCode's
 * models come live from the CLI instead, so it has no fixed list here.
 */
import type { ClientKind } from "../../lib/api";

/** One model: the CLI's id and its display name. */
export type Model = { id: string; name: string };

/** Newest (`main`) and older (`more`) models for each AI with a fixed list. */
export const MODELS: Record<Exclude<ClientKind, "open_code">, { main: Model[]; more: Model[] }> = {
  claude: {
    main: [
      { id: "claude-opus-5-5", name: "Opus 5.5" },
      { id: "claude-sonnet-5-5", name: "Sonnet 5.5" },
      { id: "claude-fable-5-2", name: "Fable 5.2" },
      { id: "claude-haiku-5-5", name: "Haiku 5.5" },
    ],
    more: [
      { id: "claude-fable-5-1", name: "Fable 5.1" },
      { id: "claude-haiku-4-5", name: "Haiku 4.5" },
      { id: "claude-sonnet-5", name: "Sonnet 5" },
      { id: "claude-opus-5", name: "Opus 5" },
      { id: "claude-fable-5", name: "Fable 5" },
      { id: "claude-opus-4-8", name: "Opus 4.8" },
      { id: "claude-opus-4-7", name: "Opus 4.7" },
      { id: "claude-opus-4-6", name: "Opus 4.6" },
    ],
  },
  codex: {
    main: [
      { id: "gpt-5.6", name: "GPT-5.6" },
      { id: "gpt-5.6-sol", name: "GPT-5.6 Sol" },
      { id: "gpt-5.6-terra", name: "GPT-5.6 Terra" },
      { id: "gpt-5.6-luna", name: "GPT-5.6 Luna" },
    ],
    more: [
      { id: "gpt-5.5", name: "GPT-5.5" },
      { id: "gpt-5.4", name: "GPT-5.4" },
      { id: "gpt-5.4-mini", name: "GPT-5.4 mini" },
      { id: "gpt-5.3-codex", name: "GPT-5.3 Codex" },
    ],
  },
  gemini: {
    main: [
      { id: "gemini-4-neon", name: "Gemini 4 Neon" },
      { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
      { id: "gemini-4-carbon", name: "Gemini 4 Carbon" },
      { id: "gemini-4-argon", name: "Gemini 4 Argon" },
    ],
    more: [
      { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
      { id: "gemini-3.7-flash", name: "Gemini 3.7 Flash" },
      { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite" },
    ],
  },
};

/** The catalogue's name for model `id`, if it has one. */
export function catalogName(id: string): string | undefined {
  for (const c of Object.values(MODELS))
    for (const m of [...c.main, ...c.more]) if (m.id === id) return m.name;
  return undefined;
}
