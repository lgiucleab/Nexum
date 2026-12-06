/**
 * i18n setup. Every user-visible string in Nexum comes from these JSON files
 * (rule 5), so the interface works in English and Spanish from day one.
 * The language is the one the user picked in settings, else the OS locale,
 * falling back to English.
 */
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./en.json";
import es from "./es.json";

/** Picks "es" for any Spanish locale (es-ES, es-MX, …), otherwise "en". */
export function detectLanguage(locale: string = navigator.language): "en" | "es" {
  return locale.toLowerCase().startsWith("es") ? "es" : "en";
}

/** Where the user's language choice is kept between launches. */
const STORAGE_KEY = "nexum.language";

/** Switches the interface language and remembers it. */
export function setLanguage(lng: "en" | "es") {
  localStorage.setItem(STORAGE_KEY, lng);
  void i18n.changeLanguage(lng);
}

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, es: { translation: es } },
  lng: detectLanguage(localStorage.getItem(STORAGE_KEY) ?? navigator.language),
  fallbackLng: "en",
  // React already escapes rendered text, so i18next must not double-escape it.
  interpolation: { escapeValue: false },
});

export default i18n;
