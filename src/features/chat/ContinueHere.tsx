/**
 * In place of the composer for a session made on another device: the chat
 * is read-only here, and "Continue here" starts a new local session whose
 * first message is a summary of this one, made by one run of the CLI.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ClientBadge } from "../../components/ClientBadge";
import type { Session } from "../../lib/api";
import { chatAccounts, useApp } from "../../stores/app";

/** The read-only box with the account picker and "Continue here". */
export function ContinueHere({ session }: { session: Session }) {
  const { t } = useTranslation();
  const accounts = useApp((s) => s.accounts);
  const status = useApp((s) => s.status);
  const project = useApp((s) => s.projects.find((p) => p.id === session.projectId));
  const continuing = useApp((s) => s.continuing === session.id);
  const continueHere = useApp((s) => s.continueHere);
  const chooseFolder = useApp((s) => s.chooseFolder);
  // Only accounts signed in on this device can run the summary.
  const usable = chatAccounts(accounts).filter((a) => {
    const st = status[a.id];
    return a.client === session.client && st !== undefined && st !== "unknown" && st.signedIn;
  });
  const [picked, setPicked] = useState<string | null>(null);
  const account = usable.find((a) => a.id === picked) ?? usable[0];
  const client = t(`clients.${session.client}`);

  return (
    <div className="mx-3.5 mb-3.5 flex flex-col gap-2.5 rounded-xl border border-input bg-background px-3.5 py-3">
      <p className="text-muted-foreground">{t("chat.remote.body")}</p>
      {usable.length === 0 ? (
        <p className="text-[12px] text-primary">{t("chat.remote.noAccount", { client })}</p>
      ) : (
        <>
          <div className="flex items-center gap-2.5">
            <label className="flex items-center gap-2">
              <span className="text-[12px] text-faint">{t("chat.remote.account")}</span>
              {account && <ClientBadge client={account.client} color={account.color} />}
              <select
                className="rounded-lg border border-input bg-muted px-2 py-1"
                value={account?.id}
                onChange={(e) => setPicked(e.target.value)}
              >
                {usable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            {project?.path ? (
              <button
                type="button"
                className="ml-auto rounded-lg bg-primary px-3.5 py-1.5 font-medium text-primary-foreground disabled:opacity-50"
                disabled={continuing || !account}
                onClick={() => account && void continueHere(session.id, account.id)}
              >
                {t(continuing ? "chat.remote.continuing" : "chat.remote.continue")}
              </button>
            ) : (
              <button
                type="button"
                className="ml-auto rounded-lg border border-input bg-muted px-3.5 py-1.5"
                onClick={() => void chooseFolder(session.projectId)}
              >
                {t("chat.remote.chooseFolderFirst")}
              </button>
            )}
          </div>
          {account && (
            <p className="text-[12px] text-faint">
              {t("chat.remote.usage", { client, account: account.name })}
            </p>
          )}
        </>
      )}
    </div>
  );
}
