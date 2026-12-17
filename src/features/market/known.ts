/**
 * The built-in catalogue's display side: the connectors Plugins can add in one
 * click and the AI providers an OpenCode account can sign in to. Ids match
 * `src-tauri/src/market/known.rs`, which holds the addresses.
 */

/** Catalogue connectors: id (the server name in the CLI's config) and brand name. */
export const KNOWN_CONNECTORS: { id: string; name: string }[] = [
  { id: "github", name: "GitHub" },
  { id: "linear", name: "Linear" },
  { id: "notion", name: "Notion" },
  { id: "sentry", name: "Sentry" },
  { id: "supabase", name: "Supabase" },
  { id: "stripe", name: "Stripe" },
  { id: "vercel", name: "Vercel" },
  { id: "figma", name: "Figma" },
  { id: "atlassian", name: "Atlassian" },
  { id: "asana", name: "Asana" },
  { id: "cloudflare-docs", name: "Cloudflare Docs" },
  { id: "huggingface", name: "Hugging Face" },
  { id: "paypal", name: "PayPal" },
];

/** OpenCode providers: models.dev id and brand name. Logos are in `assets/logos/providers`. */
export const KNOWN_PROVIDERS: { id: string; name: string }[] = [
  { id: "openrouter", name: "OpenRouter" },
  { id: "anthropic", name: "Anthropic" },
  { id: "openai", name: "OpenAI" },
  { id: "google", name: "Google" },
  { id: "groq", name: "Groq" },
  { id: "mistral", name: "Mistral" },
  { id: "deepseek", name: "DeepSeek" },
  { id: "xai", name: "xAI" },
  { id: "togetherai", name: "Together AI" },
  { id: "fireworks-ai", name: "Fireworks AI" },
  { id: "cerebras", name: "Cerebras" },
  { id: "deepinfra", name: "Deep Infra" },
  { id: "perplexity", name: "Perplexity" },
  { id: "moonshotai", name: "Moonshot AI" },
  { id: "zai", name: "Z.AI" },
  { id: "github-copilot", name: "GitHub Copilot" },
  { id: "amazon-bedrock", name: "Amazon Bedrock" },
  { id: "azure", name: "Azure" },
];

/** Provider logo URLs by id (Lobe Icons, MIT). */
const PROVIDER_LOGOS = import.meta.glob<string>("../../assets/logos/providers/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});

/** The logo URL for provider `id`. */
export function providerLogo(id: string): string | undefined {
  return PROVIDER_LOGOS[`../../assets/logos/providers/${id}.svg`];
}
