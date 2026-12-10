/**
 * ESLint flat config. Besides the usual TS/React rules it enforces rule 5:
 * no literal user-visible strings in JSX (use i18n keys instead).
 */
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import react from "eslint-plugin-react";
import globals from "globals";

export default tseslint.config(
  {
    ignores: [
      "dist",
      "worker/public",
      "worker/.wrangler",
      "src-tauri/target",
      "src-tauri/gen",
      "node_modules",
      ".superpowers",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    files: ["src/**/*.tsx"],
    plugins: { react },
    // Any text or string attribute in JSX must come from t("…").
    rules: {
      "react/jsx-no-literals": ["error", { noStrings: true, ignoreProps: true }],
      // ignoreProps skips className etc.; these props are user-visible text, so check them here.
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "JSXAttribute[name.name=/^(placeholder|title|alt|aria-label|label)$/] > Literal",
          message: "User-visible attribute text must come from t().",
        },
      ],
    },
  },
);
