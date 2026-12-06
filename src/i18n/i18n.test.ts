/**
 * Guards the translation files: English and Spanish must expose exactly the
 * same keys, and no value may be empty, so no screen ever shows a missing or
 * blank string in either language.
 */
import { expect, test } from "vitest";
import en from "./en.json";
import es from "./es.json";

/** Flattens a nested translation object into dotted key paths. */
const keys = (o: object, p = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) =>
    typeof v === "object" ? keys(v as object, `${p}${k}.`) : [`${p}${k}`],
  );

/** Collects every leaf value of a nested translation object. */
const values = (o: object): unknown[] =>
  Object.values(o).flatMap((v) => (typeof v === "object" ? values(v as object) : [v]));

test("en and es have the same keys", () => {
  expect(keys(es).sort()).toEqual(keys(en).sort());
});

test("no empty translations", () => {
  [en, es].forEach((f) => values(f).forEach((v) => expect(v).not.toBe("")));
});
