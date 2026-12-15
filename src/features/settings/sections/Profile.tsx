/**
 * Settings → Profile: the user's name, alias, email and photo, and the avatar that
 * draws them (also used at the bottom of the rail). The photo is the sign-in
 * picture until the user chooses their own.
 */
import { UserIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import * as api from "../../../lib/api";
import type { ApiError, Profile } from "../../../lib/api";
import { useSettings } from "../../../stores/settings";
import { ROWS, SettingRow } from "../rows";
import { useSync } from "../../../stores/sync";
import { toAvatarPng } from "../avatar";
import { DeleteAccount } from "./DeleteAccount";

/** Up to two capital letters: first and last word of the name, else the email's first letter. */
export function initials(name: string | null, email: string | null): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  // Spread, not index, so a letter outside the BMP stays whole.
  const first = (w: string) => [...w][0] ?? "";
  if (words.length > 0)
    return (
      first(words[0]) + (words.length > 1 ? first(words[words.length - 1]) : "")
    ).toUpperCase();
  return email ? first(email).toUpperCase() : "";
}

/** The user's photo, else their initials, else a person glyph. */
export function UserAvatar({
  profile,
  className,
}: {
  profile: Profile | null;
  className?: string;
}) {
  const letters = initials(profile?.name ?? null, profile?.email ?? null);
  return (
    <Avatar className={className}>
      {profile?.photo && <AvatarImage src={profile.photo} alt={""} />}
      <AvatarFallback className="text-[12px] font-medium">
        {letters || <UserIcon aria-hidden className="size-[55%]" />}
      </AvatarFallback>
    </Avatar>
  );
}

/** The Profile section. */
export function ProfileSection() {
  const { t } = useTranslation();
  const profile = useSettings((s) => s.profile);
  const loadProfile = useSettings((s) => s.loadProfile);
  const signedIn = useSync((s) => s.status?.signedIn);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => void loadProfile(), [loadProfile]);

  /** Runs a photo change, then reads the profile again. */
  const change = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      await loadProfile();
    } catch (e) {
      const code = (e as Partial<ApiError>).code;
      // A file the webview cannot decode fails before the backend sees it.
      setError(
        t(`errors.${code ?? "profile.invalid_photo"}`, {
          defaultValue: t("errors.profile.invalid_photo"),
        }),
      );
    } finally {
      setBusy(false);
    }
  };

  const named = profile?.name || profile?.email;
  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-4 pb-4">
        <UserAvatar profile={profile} className="size-14 text-[18px]" />
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-medium">
            {profile?.name || t("settings.profile.noName")}
          </div>
          {profile?.email && (
            <div className="text-[13px] text-muted-foreground">{profile.email}</div>
          )}
          {profile?.source === "sync" && (
            <div className="text-[12.5px] text-faint">{t("settings.profile.fromSignIn")}</div>
          )}
        </div>
        <div className="flex gap-1.5">
          <Button type="button" size="sm" disabled={busy} onClick={() => picker.current?.click()}>
            {t("settings.profile.choosePhoto")}
          </Button>
          {profile?.source === "own" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void change(api.profileClearPhoto)}
            >
              {t("settings.profile.removePhoto")}
            </Button>
          )}
        </div>
        <input
          ref={picker}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void change(async () => api.profileSetPhoto(await toAvatarPng(file)));
          }}
        />
      </div>
      <div className={ROWS + " border-t border-border"}>
        {profile && <NameFields key={`${profile.name}|${profile.alias}`} profile={profile} />}
        {signedIn && <DeleteAccount />}
      </div>
      {profile?.needsSignInAgain ? (
        <Button
          type="button"
          variant="link"
          className="mt-2 h-auto p-0"
          onClick={() => useSettings.getState().show("sync")}
        >
          {t("settings.profile.signInAgain")}
        </Button>
      ) : (
        !named && (
          <p className="mt-2 text-[13px] text-muted-foreground">
            {t("settings.profile.signedOut")}
          </p>
        )
      )}
      {error && (
        <p role="alert" className="mt-2 text-[13.5px] text-red">
          {error}
        </p>
      )}
    </div>
  );
}

/** Full name and alias fields; each saves when it loses focus with a changed value. */
function NameFields({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const loadProfile = useSettings((s) => s.loadProfile);
  const [fullName, setFullName] = useState(profile.name ?? "");
  const [alias, setAlias] = useState(profile.alias ?? "");
  const save = () => {
    if (fullName.trim() === (profile.name ?? "") && alias.trim() === (profile.alias ?? "")) return;
    void api.profileSetNames(fullName, alias).then(loadProfile, () => {});
  };
  const input = "w-[260px] max-w-full";
  return (
    <>
      <SettingRow title={<label htmlFor="full-name">{t("settings.profile.fullName")}</label>}>
        <Input
          id="full-name"
          className={input}
          value={fullName}
          maxLength={80}
          onChange={(e) => setFullName(e.target.value)}
          onBlur={save}
        />
      </SettingRow>
      <SettingRow
        title={<label htmlFor="alias">{t("settings.profile.alias")}</label>}
        description={<span id="alias-hint">{t("settings.profile.aliasHint")}</span>}
      >
        <Input
          id="alias"
          className={input}
          value={alias}
          maxLength={80}
          aria-describedby="alias-hint"
          onChange={(e) => setAlias(e.target.value)}
          onBlur={save}
        />
      </SettingRow>
    </>
  );
}
