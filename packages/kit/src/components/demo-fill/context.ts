'use client'

import { type ComponentType, createContext, type ReactNode } from 'react'

/** The secrets SSSB's own fields ask for. */
export type KitSecretKind = 'authenticator-code' | 'backup-code' | 'setup-code' | 'password'

/** A secret an app keeps itself (an encryption key, say), named `app:<name>` so it can never be one of SSSB's. */
export type AppSecretKind = `app:${string}`

/**
 * A secret a field asks the demo fill for: what the simulated person would type there, or keep.
 *
 * - `authenticator-code`: the code their authenticator app shows now.
 * - `backup-code`: a backup code they wrote down when it was issued, and have not spent.
 * - `setup-code`: the code their app shows for the secret they are setting up, which the set-up page shows.
 * - `password`: their password, where the simulated world gives them one.
 * - `app:<name>`: a secret of the app's own, which the app's world answers (`defineDemoFillKinds`,
 *   `@sssb/kit/components/demo-fill/app-kinds`).
 *
 * `person` is whose, by person id, when the field knows it and there is no session yet: a sign-in's code step, for the
 * person being signed in. Absent, it is the session's own person. A set-up is only ever the session's own.
 */
export type DemoSecret =
    | { kind: 'authenticator-code' | 'backup-code' | 'password' | AppSecretKind; person?: string | undefined }
    | { kind: 'setup-code' }

export type DemoSecretKind = KitSecretKind | AppSecretKind

/** The product a real person would keep the secret in, which the demo fill stands in for. */
export type DemoFillKeeper = 'authenticator-app' | 'password-manager'

/**
 * Where a world keeps a kind of secret: what the person holds, and, where they can keep one they were just given, how
 * to keep it. SSSB's own kinds and an app's have this one shape.
 */
export interface DemoFillSource {
    /** The product a real person would keep it in: the heading names it ("In Ana's password manager"). */
    keeper: DemoFillKeeper
    /** What the person holds for `secret` now, or null when they hold nothing (nothing saved, no code left). */
    entry: (secret: DemoSecret) => Promise<string | null>
    /**
     * Keeps `value`, which the person was just given and chose to save, so a later `entry` in the same visit answers it.
     * Without it, nothing offers to save this kind.
     */
    save?: ((secret: DemoSecret, value: string) => Promise<void>) | undefined
}

/** A host's sources, by kind. A kind with none renders no control. */
export type DemoFillSources = Partial<Record<DemoSecretKind, DemoFillSource>>

/**
 * The control's parts, for an app that draws its own frame around them (`frame`): the heading and the stand-in line,
 * already translated, and the body (the masked value with Show, Copy and Fill, or Save, and the status line).
 */
export interface DemoFillParts {
    kind: DemoSecretKind
    /** "In Ana's password manager": the keeper, named for the person. */
    heading: string
    /** The line that says plainly the keeper is the demo's stand-in, outside the app. */
    standIn: string
    body: ReactNode
    /** For the frame's own labelling: put it on the heading, and label the frame by it (`aria-labelledby`). */
    headingId: string
    /** The control's test id prefix (`testId`, else `demo-fill-<kind>`): a frame of the app's own names itself `<testId>-frame`. */
    testId: string
}

interface DemoFillPresentation {
    /**
     * Draws the control in the app's own frame. Without it, SSSB's: the striped frame of things outside the app (the
     * tour's `outside-frame-bg`), headed by the keeper and the stand-in line.
     */
    frame?: ((parts: DemoFillParts) => ReactNode) | undefined
    /**
     * The test ids' prefix, for a page with more than one control of a kind (a save offer and an unlock field for the
     * same key, say), which a spec or a tour step tells apart by it: `<testId>-fill`, `-save`, `-show`, `-copy`,
     * `-value`, `-status` and `-frame`. Without it: `demo-fill-<kind>` for Fill, and `demo-fill-<kind>-save`, `-show`,
     * `-copy`, `-value`, `-status` and `-frame` for the rest.
     */
    testId?: string | undefined
}

/**
 * What a field hands the demo fill, in one of two modes:
 * - **fill**, beside a field (`onFill`): the person's entry, masked, with Show, Copy and Fill, which hands the value to
 *   `onFill` (put it in the field);
 * - **save**, beside a secret the person was just given (`offerToSave`): an offer to keep it, after which a fill of the
 *   same kind, later in the same visit, finds it. Only a kind whose source can `save` offers it.
 */
export type DemoFillProps = DemoFillPresentation &
    (
        | { secret: DemoSecret; onFill: (value: string) => void; offerToSave?: undefined }
        | { secret: DemoSecret; offerToSave: string; onFill?: undefined }
    )

/**
 * What a simulated host provides (`DemoFillProvider`, ./control.tsx): the control to render, and the kinds it has a
 * source for, with those that can save. INTERNAL: the published slot (../demo-fill.tsx) reads it, and nothing in a
 * real build provides it.
 */
export interface DemoFillHost {
    Control: ComponentType<DemoFillProps>
    kinds: ReadonlySet<DemoSecretKind>
    saving: ReadonlySet<DemoSecretKind>
}

export const DemoFillContext = createContext<DemoFillHost | null>(null)
