# 1. Record architecture decisions

Date: 2026-12-06

## Status

Accepted

## Context

Nexum makes many decisions that are hard to reverse (how CLIs are driven, how accounts are isolated, how data is stored). Future contributors need to know why each one was made.

## Decision

Significant architecture decisions are recorded as short ADRs in `docs/adr/`, numbered in order, using this format (Context, Decision, Consequences). The decisions taken before the first commit are recorded in `docs/DESIGN.md` section 6.

## Consequences

Each significant change of direction adds a new ADR that supersedes the old one instead of editing it.
