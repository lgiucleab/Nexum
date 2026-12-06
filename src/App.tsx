/**
 * Root component. In phase 0 it only shows the app title; the debug screen
 * for the spikes is mounted here in a later task.
 */
import { useTranslation } from "react-i18next";

/** Top-level application shell. */
export default function App() {
  const { t } = useTranslation();
  return (
    <main className="flex h-screen flex-col items-center justify-center gap-2">
      <h1 className="text-2xl font-semibold">{t("app.title")}</h1>
      <p className="text-sm text-neutral-400">{t("app.tagline")}</p>
    </main>
  );
}
