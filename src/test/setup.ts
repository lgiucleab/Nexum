/**
 * Vitest setup: DOM matchers, automatic cleanup between tests, and i18n in
 * English so tests can look up the same text the user sees.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import i18n from "../i18n";

void i18n.changeLanguage("en");
afterEach(() => cleanup());
