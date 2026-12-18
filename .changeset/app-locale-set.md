---
'@sssb/kit': minor
'@sssb/create': patch
---

### An app chooses the languages it serves

**Kind.** seam

**Action.** optional

**What changed.** The active locale set is the app's: the identity seam's optional `locales` and `defaultLocale`
exports (`src/app-config/identity.ts`), chosen from the locales SSSB ships copy in, which
`@sssb/kit/core/locale` now exports as `SUPPORTED_LOCALES`. `LOCALES` and `DEFAULT_LOCALE` follow them everywhere SSSB
reads a locale (routing, the auth adapters, notifications, the Simulator), and the new `isLocale` says whether the app
serves one. Without the exports nothing changes: every supported locale, `en` first. A set that is empty, repeats a
locale or names one SSSB ships no copy in, or a default outside it, fails to load with a message naming it. With one
locale `ProfileScreen` shows no language field (it hides it whenever `locales` has fewer than two) and the Simulator no
language switch, and the conformance suite reads only the app's catalogs of the locales served. `LOCALES` is typed
`readonly [Locale, ...Locale[]]` rather than the literal tuple `['en', 'es']`. The generated app registers
`['en', 'es']` with `en` as the default, and its static demo starts in `DEFAULT_LOCALE`.

**To adopt.** To serve fewer languages, add to `src/app-config/identity.ts`
`export const locales: readonly Locale[] = ['en']` and `export const defaultLocale: Locale = 'en'`, with
`import type { Locale } from '@sssb/kit/core/locale'`; then drop the other catalogs from `messages/` and from
`src/demo-static/messages.ts`, whose `MESSAGES` the generated app now types
`Partial<Record<Locale, MessageTree>>`, read in `main.tsx` as `MESSAGES[locale] ?? MESSAGES[DEFAULT_LOCALE]`, passed to
`NextIntlClientProvider` only when there is one. In `src/demo-static/main.tsx`, start the locale state at `DEFAULT_LOCALE` from
`@sssb/kit/core/locale` instead of `'en'`.

**Now deletable.** A check that a value is a served locale written as `LOCALES.includes(value as Locale)` with a cast:
`isLocale(value)` narrows it.
