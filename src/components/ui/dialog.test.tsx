/** Tests for the Dialog primitive. */
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import en from "../../i18n/en.json";
import { Dialog, DialogContent, DialogTitle } from "./dialog";

test("dialog close button has a translated label", () => {
  render(
    <Dialog open>
      <DialogContent>
        <DialogTitle>{en.app.title}</DialogTitle>
      </DialogContent>
    </Dialog>,
  );
  expect(screen.getByRole("button", { name: en.common.close })).toBeInTheDocument();
});
