'use client'

import { Button, Group, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { DemoFillContext, type DemoFillHost, type DemoFillProps, type DemoSecret, type DemoSecretKind } from './context'

/**
 * The demo fill's control and its provider. SIMULATED WORLDS ONLY, and INTERNAL (no `exports` entry): only SSSB's
 * `SimulatorHost` (loaded with `import()` behind `isSimulated`) and the static demo's `DemoShell` import it, so a real
 * build holds none of it (`./real-build.test.ts` reads the import graph to prove it). A field renders the published
 * slot, `DemoFill` (`@sssb/kit/components/demo-fill`), which shows this control only beneath a provider.
 *
 * It is the one place outside the Simulator panel where the simulated world speaks in the product's pane: a fill
 * control on a secret field, labelled as the demo's and naming no panel (`docs/decisions/2026-12-19-demo-fill.md`). It
 * learns nothing the world does not already hand over: becoming a person in the People tab signs them in with no code
 * at all, and the tab already shows their app's current code.
 */

/** Where a value comes from: what the simulated person would type for `secret`, or `null` when they have none. */
export type DemoFillSource = (secret: DemoSecret) => Promise<string | null>

/** A host's sources, by kind. A kind with none renders no control. */
export type DemoFillSources = Partial<Record<DemoSecretKind, DemoFillSource>>

const LABEL = {
    'authenticator-code': 'demoFillAuthenticatorCode',
    'backup-code': 'demoFillBackupCode',
    'setup-code': 'demoFillSetupCode',
    password: 'demoFillPassword',
} as const satisfies Record<DemoSecretKind, string>

const SourcesContext = createContext<DemoFillSources>({})

/**
 * One press fills the field with what its source answers, and focus stays with the caller's `onFill`. While the
 * source answers the button spins and cannot be pressed again; an answer that comes after the field has gone (the
 * person moved on) is dropped. With nothing to fill (no code left, no factor) it says so where it is, in a status line.
 */
function DemoFillControl({ secret, onFill }: DemoFillProps) {
    const t = useTranslations('shell')
    const source = useContext(SourcesContext)[secret.kind]
    const [busy, setBusy] = useState(false)
    const [nothing, setNothing] = useState(false)
    // A press while one is answered is dropped: read from a ref, since two presses can come before a render.
    const asking = useRef(false)
    const live = useRef(true)
    useEffect(() => {
        live.current = true
        return () => {
            live.current = false
        }
    }, [])
    if (!source) return null

    async function fill(from: DemoFillSource) {
        if (asking.current) return
        asking.current = true
        setBusy(true)
        setNothing(false)
        let value: string | null = null
        try {
            value = await from(secret)
        } catch {
            // Shown as nothing to fill: the world could not answer.
        }
        asking.current = false
        if (!live.current) return
        setBusy(false)
        if (value === null || value === '') setNothing(true)
        else onFill(value)
    }

    return (
        <Group gap="xs" wrap="wrap" data-demo-fill={secret.kind}>
            <Button
                variant="light"
                color="orange"
                size="compact-sm"
                loading={busy}
                onClick={() => void fill(source)}
                data-testid={`demo-fill-${secret.kind}`}
            >
                {t(LABEL[secret.kind])}
            </Button>
            <Text role="status" size="xs" c="gray.7" data-testid={`demo-fill-${secret.kind}-status`}>
                {nothing
                    ? // An app's codes are good once each: after the last one was used, the next comes with the clock.
                      t(secret.kind === 'authenticator-code' ? 'demoFillNoCodeYet' : 'demoFillNothing')
                    : null}
            </Text>
        </Group>
    )
}

/**
 * Turns the demo fill on for every `DemoFill` slot below it, with `sources` answering each kind. Pass a stable object
 * (`useMemo`): a new one re-renders every slot. A kind left out of `sources` shows no control, so a host adds one by
 * adding its source (a simulated password, say).
 */
export function DemoFillProvider({ sources, children }: { sources: DemoFillSources; children: ReactNode }) {
    const host = useMemo<DemoFillHost>(
        () => ({
            Control: DemoFillControl,
            kinds: new Set(
                (Object.keys(sources) as DemoSecretKind[]).filter((kind) => typeof sources[kind] === 'function'),
            ),
        }),
        [sources],
    )
    return (
        <SourcesContext.Provider value={sources}>
            <DemoFillContext.Provider value={host}>{children}</DemoFillContext.Provider>
        </SourcesContext.Provider>
    )
}
