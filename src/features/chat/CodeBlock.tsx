/**
 * A code or diff block in the mockup's style: a bar with the file name or
 * language and a copy button, then the code. Diff lines get green/red rows.
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon, CopyIcon } from "../../components/icons";
import { cn } from "../../lib/cn";

/** Props: what the bar says, the raw text to copy, and the rendered body. */
type Props = { label: string; extra?: string; copyText: string; children: ReactNode };

/** The framed block. */
export function CodeBlock({ label, extra, copyText, children }: Props) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-[9px] border border-input bg-code font-mono text-[12px] leading-[1.6]">
      <div className="flex items-center justify-between gap-2 border-b border-border px-2.5 py-1 text-[11px] text-faint">
        <span className="truncate">{label}</span>
        <span className="flex items-center gap-2">
          {extra}
          <button
            type="button"
            aria-label={t(copied ? "chat.copied" : "chat.copy")}
            onClick={() => void navigator.clipboard.writeText(copyText).then(() => setCopied(true))}
            className="hover:text-foreground"
          >
            {copied ? <CheckIcon className="text-green" /> : <CopyIcon />}
          </button>
        </span>
      </div>
      <pre className="overflow-x-auto px-2.5 py-2 select-text">{children}</pre>
    </div>
  );
}

/** A unified diff for one file, with +/− counts in the bar. */
export function DiffBlock({ path, unified }: { path: string; unified: string }) {
  const lines = unified.replace(/\n$/, "").split("\n");
  // Header lines (+++ / ---) are not changes.
  const added = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
  const removed = lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
  return (
    <CodeBlock label={path} extra={`+${added} −${removed}`} copyText={unified}>
      {lines.map((l, i) => (
        <span
          key={i}
          className={cn(
            "block",
            l.startsWith("+") && !l.startsWith("+++") && "bg-green/10 text-green-text",
            l.startsWith("-") && !l.startsWith("---") && "bg-red/10 text-red-text",
            l.startsWith("@@") && "text-faint",
          )}
        >
          {l || " "}
        </span>
      ))}
    </CodeBlock>
  );
}
