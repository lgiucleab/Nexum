/**
 * The CLI's reply as Markdown (GitHub flavor). Fenced code uses CodeBlock;
 * links show their address on hover but do not open (no opener plugin yet).
 */
import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Tip } from "../../components/ui/tooltip";
import { CodeBlock } from "./CodeBlock";
import { rehypeWords } from "./smoothText";

/** Element overrides: Nexum's code blocks, inert links, compact spacing. */
const components: Components = {
  pre({ children }) {
    // react-markdown wraps fenced code as <pre><code class="language-x">.
    const code = (children as { props?: { className?: string; children?: unknown } })?.props;
    const text = String(code?.children ?? "").replace(/\n$/, "");
    const language = code?.className?.replace("language-", "") ?? "";
    return (
      <CodeBlock label={language} copyText={text}>
        {text}
      </CodeBlock>
    );
  },
  code({ children }) {
    return (
      <code className="rounded border border-border bg-code px-1 font-mono text-[13px]">
        {children}
      </code>
    );
  },
  a({ href, children }) {
    return (
      <Tip label={href}>
        <span className="text-primary underline decoration-primary/40">{children}</span>
      </Tip>
    );
  },
  ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
  h1: ({ children }) => <h1 className="mt-1 text-[18px] font-semibold">{children}</h1>,
  h2: ({ children }) => <h2 className="mt-1 text-[16.5px] font-semibold">{children}</h2>,
  h3: ({ children }) => <h3 className="font-semibold">{children}</h3>,
  table: ({ children }) => (
    <table className="border-collapse text-[13px] [&_td]:border [&_td]:border-input [&_td]:px-2 [&_th]:border [&_th]:border-input [&_th]:px-2">
      {children}
    </table>
  ),
};

/**
 * Renders `text` as Markdown. Memoized on the text: while a reply streams,
 * only the reply that changed is parsed again, not every earlier one.
 * `live`: each word fades in as it first appears.
 */
export const Markdown = memo(function Markdown({ text, live }: { text: string; live?: boolean }) {
  return (
    // Reading size: 15px with 1.65 line height and 12px between blocks.
    <div className="flex flex-col gap-3 text-[15px] leading-[1.65] select-text">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={live ? [rehypeWords] : []}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
