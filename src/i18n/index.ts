/**
 * i18n setup. Every user-visible string in Nexum comes from these JSON files
 * (rule 5), so the interface works in English and Spanish from day one.
 * The initial language follows the OS/browser locale and falls back to English.
 */
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./en.json";
import es from "./es.json";

/** Picks "es" for any Spanish locale (es-ES, es-MX, …), otherwise "en". */
export function detectLanguage(locale: string = navigator.language): "en" | "es" {
  return locale.toLowerCase().startsWith("es") ? "es" : "en";
}

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, es: { translation: es } },
  lng: detectLanguage(),
  fallbackLng: "en",
  // React already escapes rendered text, so i18next must not double-escape it.
  interpolation: { escapeValue: false },
});

export default i18n;
