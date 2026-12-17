/**
 * The logo next to an installed plugin, skill or connector: the real brand
 * mark (from simple-icons, bundled, never fetched) when the name matches a
 * known service, else its first letter on a tile coloured from the name.
 */
import {
  type SimpleIcon,
  siAirtable,
  siAnthropic,
  siAsana,
  siAtlassian,
  siBitbucket,
  siBox,
  siBrave,
  siClickup,
  siCloudflare,
  siConfluence,
  siDatadog,
  siDiscord,
  siDocker,
  siDropbox,
  siDuckduckgo,
  siFigma,
  siFirebase,
  siGithub,
  siGitlab,
  siGmail,
  siGooglecalendar,
  siGoogledrive,
  siGooglegemini,
  siGrafana,
  siHuggingface,
  siHubspot,
  siIntercom,
  siJira,
  siKubernetes,
  siLinear,
  siMiro,
  siMongodb,
  siNetlify,
  siNotion,
  siNpm,
  siObsidian,
  siPaypal,
  siPostgresql,
  siPosthog,
  siPrisma,
  siPuppeteer,
  siRedis,
  siSentry,
  siShopify,
  siStripe,
  siSupabase,
  siTerraform,
  siTodoist,
  siVercel,
  siZapier,
} from "simple-icons";

/** Known services, matched against the item's name (more specific first). */
const KNOWN: [string, SimpleIcon][] = [
  ["googlecalendar", siGooglecalendar],
  ["googledrive", siGoogledrive],
  ["gdrive", siGoogledrive],
  ["gemini", siGooglegemini],
  ["gmail", siGmail],
  ["github", siGithub],
  ["gitlab", siGitlab],
  ["bitbucket", siBitbucket],
  ["linear", siLinear],
  ["notion", siNotion],
  ["figma", siFigma],
  ["sentry", siSentry],
  ["stripe", siStripe],
  ["supabase", siSupabase],
  ["vercel", siVercel],
  ["cloudflare", siCloudflare],
  ["postgres", siPostgresql],
  ["confluence", siConfluence],
  ["jira", siJira],
  ["atlassian", siAtlassian],
  ["asana", siAsana],
  ["docker", siDocker],
  ["mongo", siMongodb],
  ["redis", siRedis],
  ["puppeteer", siPuppeteer],
  ["hubspot", siHubspot],
  ["intercom", siIntercom],
  ["shopify", siShopify],
  ["airtable", siAirtable],
  ["discord", siDiscord],
  ["zapier", siZapier],
  ["netlify", siNetlify],
  ["firebase", siFirebase],
  ["prisma", siPrisma],
  ["todoist", siTodoist],
  ["clickup", siClickup],
  ["paypal", siPaypal],
  ["miro", siMiro],
  ["dropbox", siDropbox],
  ["kubernetes", siKubernetes],
  ["terraform", siTerraform],
  ["datadog", siDatadog],
  ["grafana", siGrafana],
  ["posthog", siPosthog],
  ["brave", siBrave],
  ["duckduckgo", siDuckduckgo],
  ["obsidian", siObsidian],
  ["anthropic", siAnthropic],
  ["box", siBox],
  ["npm", siNpm],
  ["huggingface", siHuggingface],
];

/** The known service whose key is in `name` (lower case, no spaces or dashes). */
export function knownService(name: string): SimpleIcon | undefined {
  const flat = name.toLowerCase().replace(/[\s_\-.]/g, "");
  return KNOWN.find(([key]) => flat.includes(key))?.[1];
}

/** A stable hue for `name`'s letter tile. */
function hue(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

/** Perceived brightness of a `RRGGBB` colour, 0–255. */
function brightness(hex: string): number {
  const n = parseInt(hex, 16);
  return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000;
}

/** The 30px logo tile for `name`; decorative (the name is written beside it). */
export function ServiceLogo({ name }: { name: string }) {
  const icon = knownService(name);
  if (icon) {
    // Very dark marks (GitHub, Notion, Vercel) go white on black, the rest white on their colour.
    const dark = brightness(icon.hex) < 40;
    return (
      <span
        aria-hidden
        data-testid="service-logo"
        className="grid size-[30px] flex-none place-items-center rounded-lg"
        style={{ background: dark ? "#fff" : `#${icon.hex}` }}
      >
        <svg viewBox="0 0 24 24" width={17} height={17} fill={dark ? "#000" : "#fff"}>
          <path d={icon.path} />
        </svg>
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className="grid size-[30px] flex-none place-items-center rounded-lg text-[14px] font-bold text-white"
      style={{ background: `hsl(${hue(name)} 35% 38%)` }}
    >
      {(name.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase()}
    </span>
  );
}
