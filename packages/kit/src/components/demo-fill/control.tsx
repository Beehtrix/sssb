'use client'

import { Box, Button, Group, Stack, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { createContext, type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { tourToken } from '../../demo-static/tour/tokens'
import type { DemoFillAppKinds } from './app-kinds'
import {
    DemoFillContext,
    type DemoFillHost,
    type DemoFillKeeper,
    type DemoFillParts,
    type DemoFillProps,
    type DemoFillSources,
    type DemoSecret,
    type DemoSecretKind,
} from './context'

/**
 * The demo fill's control and its provider. SIMULATED WORLDS ONLY, and INTERNAL (no `exports` entry): only SSSB's
 * `SimulatorHost` (loaded with `import()` behind `isSimulated`) and the static demo's `DemoShell` import it, so a real
 * build holds none of it (`./real-build.test.ts` reads the kit's import graph to prove it, and the conformance suite's
 * `simulated-only` check an app's). A field renders the published slot, `DemoFill` (`@sssb/kit/components/demo-fill`),
 * which shows this control only beneath a provider.
 *
 * It is the one place outside the Simulator panel where the simulated world speaks in the product's pane
 * (`docs/decisions/2026-12-19-demo-fill.md`). It plays the product a real person would keep the secret in, their
 * authenticator app or their password manager, and says plainly that it is the demo's stand-in for it, outside the app
 * (`docs/decisions/2026-12-19-demo-fill-app-secrets.md`). It names no panel. For SSSB's own kinds it learns nothing the
 * world does not already hand over: becoming a person in the People tab signs them in with no code at all, and the tab
 * already shows their app's current code.
 */

const HEADING = {
    'authenticator-app': { named: 'demoFillInAuthenticatorApp', unnamed: 'demoFillInTheirAuthenticatorApp' },
    'password-manager': { named: 'demoFillInPasswordManager', unnamed: 'demoFillInTheirPasswordManager' },
} as const satisfies Record<DemoFillKeeper, { named: string; unnamed: string }>

/** Who a secret is, for the heading: the person it names, else the session's own. Null when the host cannot name them. */
export type DemoFillNameOf = (person: string | undefined) => string | null

interface Sources {
    sources: DemoFillSources
    nameOf: DemoFillNameOf
}

const SourcesContext = createContext<Sources>({ sources: {}, nameOf: () => null })

/** The person a secret names, if it names one. */
function personOf(secret: DemoSecret): string | undefined {
    return 'person' in secret ? secret.person : undefined
}

type Action = 'show' | 'copy' | 'fill' | 'save'

/** What the status line says after an action. */
type Said = 'nothing' | 'no-code-yet' | 'copied' | 'saved' | 'failed'

const SAID = {
    nothing: 'demoFillNothing',
    'no-code-yet': 'demoFillNoCodeYet',
    copied: 'demoFillCopied',
    saved: 'demoFillSaved',
    failed: 'demoFillFailed',
} as const satisfies Record<Said, string>

/**
 * The control. In fill mode the person's entry is masked until Show; Show, Copy and Fill each ask the source afresh
 * (an authenticator's code changes, and a secret may have been saved since). In save mode, Save keeps the value the
 * field offers. One action at a time: a press while one is answered is dropped, and an answer that comes after the
 * field has gone (the person moved on) is dropped too. A value with line breaks (a PEM key) is shown and filled with
 * them.
 */
function DemoFillControl({ secret, onFill, offerToSave, frame }: DemoFillProps) {
    const t = useTranslations('shell')
    const { sources, nameOf } = useContext(SourcesContext)
    const source = sources[secret.kind]
    const headingId = useId()
    const [pending, setPending] = useState<Action | null>(null)
    const [said, setSaid] = useState<Said | null>(null)
    const [shown, setShown] = useState<string | null>(null)
    // Read from a ref, since two presses can come before a render.
    const busy = useRef(false)
    const live = useRef(true)
    useEffect(() => {
        live.current = true
        return () => {
            live.current = false
        }
    }, [])
    const save = source?.save
    if (!source || (offerToSave !== undefined && !save)) return null
    const from = source

    /** Runs one action, holding the others off until it settles; what it answers goes in the status line. */
    async function act(action: Action, run: () => Promise<Said | null>) {
        if (busy.current) return
        busy.current = true
        setPending(action)
        setSaid(null)
        let outcome: Said | null = 'failed'
        try {
            outcome = await run()
        } catch {
            // Said as a failure: the world could not answer, or the clipboard refused.
        }
        busy.current = false
        if (!live.current) return
        setPending(null)
        setSaid(outcome)
    }

    /**
     * Runs `use` on the person's entry, or says why there is none. An app's codes are good once each: none left means
     * the next comes with the clock.
     */
    async function withEntry(use: (value: string) => Promise<Said | null>): Promise<Said | null> {
        const value = await from.entry(secret)
        if (value !== null && value !== '') return use(value)
        return secret.kind === 'authenticator-code' ? 'no-code-yet' : 'nothing'
    }

    const name = nameOf(personOf(secret))
    const copy = HEADING[from.keeper]
    const heading = name === null ? t(copy.unnamed) : t(copy.named, { name })
    const id = `demo-fill-${secret.kind}`
    const button = (action: Action, label: string, run: () => Promise<Said | null>, testId: string) => (
        <Button
            key={testId}
            variant={action === 'fill' || action === 'save' ? 'filled' : 'default'}
            size="compact-sm"
            loading={pending === action}
            disabled={pending !== null && pending !== action}
            onClick={() => void act(action, run)}
            data-testid={testId}
        >
            {label}
        </Button>
    )

    let actions: ReactNode
    if (offerToSave !== undefined) {
        actions = button(
            'save',
            said === 'saved' ? t('demoFillSaved') : t('demoFillSave'),
            async () => {
                await save?.(secret, offerToSave)
                return 'saved'
            },
            `${id}-save`,
        )
    } else {
        const fill = onFill
        actions = [
            shown === null
                ? button(
                      'show',
                      t('demoFillShow'),
                      () =>
                          withEntry(async (value) => {
                              if (live.current) setShown(value)
                              return null
                          }),
                      `${id}-show`,
                  )
                : button(
                      'show',
                      t('demoFillHide'),
                      async () => {
                          setShown(null)
                          return null
                      },
                      `${id}-show`,
                  ),
            button(
                'copy',
                t('demoFillCopy'),
                () =>
                    withEntry(async (value) => {
                        await navigator.clipboard.writeText(value)
                        return 'copied'
                    }),
                `${id}-copy`,
            ),
            button(
                'fill',
                t('demoFillFill'),
                () =>
                    withEntry(async (value) => {
                        if (live.current) fill(value)
                        return null
                    }),
                id,
            ),
        ]
    }

    const body = (
        <Stack gap={6}>
            {offerToSave === undefined ? (
                <Text
                    ff="monospace"
                    size="sm"
                    data-testid={`${id}-value`}
                    style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
                >
                    {shown ?? t('demoFillMasked')}
                </Text>
            ) : null}
            <Group gap="xs" wrap="wrap">
                {actions}
            </Group>
            <Text role="status" size="xs" data-testid={`${id}-status`}>
                {said === null ? null : t(SAID[said])}
            </Text>
        </Stack>
    )

    const parts: DemoFillParts = { kind: secret.kind, heading, standIn: t('demoFillStandIn'), body, headingId }
    return (
        <div data-demo-fill={secret.kind} data-demo-fill-mode={offerToSave === undefined ? 'fill' : 'save'}>
            {frame ? frame(parts) : <OutsideFrame parts={parts} />}
        </div>
    )
}

/**
 * SSSB's frame: the striped frame of things outside the app that the tour's cards wear (`outside-frame-bg`, so a theme
 * of the tour's frame reaches it too), around a panel headed by the keeper ("In Ana's authenticator app") and the line
 * that says it is the demo's stand-in, outside this app.
 */
function OutsideFrame({ parts }: { parts: DemoFillParts }) {
    return (
        <Box
            role="group"
            aria-labelledby={parts.headingId}
            data-testid={`demo-fill-${parts.kind}-frame`}
            style={{ background: tourToken('outside-frame-bg'), padding: 4, borderRadius: 8 }}
        >
            <Stack gap={4} p="xs" style={{ background: 'var(--mantine-color-body)', borderRadius: 6 }}>
                <Text id={parts.headingId} fw={700} size="sm">
                    {parts.heading}
                </Text>
                <Text size="xs">{parts.standIn}</Text>
                {parts.body}
            </Stack>
        </Box>
    )
}

/**
 * Turns the demo fill on for every `DemoFill` slot below it: `sources` answers SSSB's own kinds, `app` an app's
 * (`defineDemoFillKinds`), merged with them (an app's kinds are named `app:<name>`, so neither can stand for the
 * other's), and `nameOf` names the person for the heading. Pass stable values (`useMemo`): new ones re-render every
 * slot. A kind with no source shows no control, so a host adds one by adding its source (a simulated password, say).
 */
export function DemoFillProvider({
    sources,
    app,
    nameOf,
    children,
}: {
    sources: DemoFillSources
    app?: DemoFillAppKinds | undefined
    nameOf: DemoFillNameOf
    children: ReactNode
}) {
    const merged = useMemo<DemoFillSources>(() => ({ ...sources, ...app?.kinds }), [sources, app])
    const value = useMemo<Sources>(() => ({ sources: merged, nameOf }), [merged, nameOf])
    const host = useMemo<DemoFillHost>(() => {
        const kinds = (Object.keys(merged) as DemoSecretKind[]).filter((kind) => merged[kind] !== undefined)
        return {
            Control: DemoFillControl,
            kinds: new Set(kinds),
            saving: new Set(kinds.filter((kind) => typeof merged[kind]?.save === 'function')),
        }
    }, [merged])
    return (
        <SourcesContext.Provider value={value}>
            <DemoFillContext.Provider value={host}>{children}</DemoFillContext.Provider>
        </SourcesContext.Provider>
    )
}

/**
 * A host's `nameOf` over the people the Simulator lists (`person:<id>` keys) and its viewpoint, the session's own
 * person: the named person's name, else the viewpoint's.
 */
export function nameFromPeople(
    people: readonly { key: string; name: string | null }[],
    viewpoint: string | null,
): DemoFillNameOf {
    return (person) => {
        const key = person === undefined ? viewpoint : `person:${person}`
        return people.find((candidate) => candidate.key === key)?.name ?? null
    }
}
