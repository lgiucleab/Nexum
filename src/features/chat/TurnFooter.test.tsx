/** Tests for the turn footer line. */
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { TurnFooter } from "./TurnFooter";

test("transcript renders a turn footer without missing parts", () => {
  render(
    <TurnFooter
      item={{
        kind: "turn",
        key: "0",
        costUsd: null,
        durationMs: 18000,
        fiveHourPct: 31,
        isError: false,
        folded: false,
      }}
    />,
  );
  expect(screen.getByText("18 s · 5-hour limit 31%")).toBeInTheDocument();
});

test("turn footer shows cost, and nothing for an empty turn", () => {
  const { container, rerender } = render(
    <TurnFooter
      item={{
        kind: "turn",
        key: "0",
        costUsd: 0.0412,
        durationMs: null,
        fiveHourPct: null,
        isError: false,
        folded: false,
      }}
    />,
  );
  expect(screen.getByText("$0.04")).toBeInTheDocument();
  rerender(
    <TurnFooter
      item={{
        kind: "turn",
        key: "0",
        costUsd: null,
        durationMs: null,
        fiveHourPct: null,
        isError: false,
        folded: false,
      }}
    />,
  );
  expect(container).toBeEmptyDOMElement();
});

test("a folded turn leaves its duration to the fold", () => {
  render(
    <TurnFooter
      item={{
        kind: "turn",
        key: "0",
        costUsd: null,
        durationMs: 18000,
        fiveHourPct: 31,
        isError: false,
        folded: true,
      }}
    />,
  );
  expect(screen.getByText("5-hour limit 31%")).toBeInTheDocument();
});
