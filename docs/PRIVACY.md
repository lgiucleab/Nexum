<!-- Draft: checked by the owner before publishing; not legal advice. -->

# NexumAI Studio Privacy Policy

Version 2026-12-16

This policy covers the sign-in and sync service that the NexumAI Studio desktop app uses. NexumAI Studio itself runs on your computer; the service only exists so you can sign in and sync between your devices.

## Who runs the service

The NexumAI runs it. To contact us, open an issue in the repository: [https://github.com/lgiucleab/Nexum](https://github.com/lgiucleab/Nexum)

## What the server stores

- Your name, email address and profile picture URL, as given by GitHub or Google when you sign in, or the email address you type to sign in with a code.
- Sign-in records and tokens.
- Encrypted sync data. It is encrypted on your computer and the server cannot read it.
- Your devices' public keys and pairing requests.
- Relay connections for phone control. They pass messages between your computer and your phone without keeping them.
- If you subscribe to Studio Pro: your subscription's status, price and renewal or end dates. Card and billing details stay with Stripe.

## What never leaves your computer

- Your CLI logins and credentials (Claude Code, Codex, Gemini, OpenCode). Signing in to them is always done by the official CLI on your computer.
- The private halves of your keys.

## Where it runs

On Cloudflare: Workers, D1 and Durable Objects. Sign-in codes are emailed through Resend, which receives your email address and the code. Studio Pro is sold through Stripe, the merchant of record (Stripe Managed Payments): it handles the checkout, your payment details, tax and the invoices under its own privacy policy, and receives your email address and your account's random id to link the subscription to your account.

## How long data is kept

Your data is kept until you delete your account. Signing out does not delete your account. After you delete it, only a marker stays: the account's random id and the time of deletion. It is kept so that your other computers cannot write to the deleted account again. Two other things can stay for a short time: sign-in verification records, which expire within minutes, and the phone-control relay channels of your other computers, until phone control is turned off on each of them.

## How to delete everything

In the app, go to Settings → Profile → Delete account. This cancels a running Studio Pro subscription and erases your sign-in, your subscription status, your encrypted synced data, and your paired devices and phones from the server. Stripe keeps its own records of past payments, as the law requires. Everything on your computers, and your CLI logins, stays where it is.

## What NexumAI Studio never does

- No ads.
- No selling of data.
- No analytics.

## Changes

Changes to this policy are published as dated versions in the repository.
