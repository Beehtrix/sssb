'use client'

import { Box, type MantineStyleProp, type MantineStyleProps } from '@mantine/core'
import type { CSSProperties, MouseEvent, ReactNode } from 'react'
import { partProps } from './parts'

/** A part of `AppHeader` that takes a class (`classNames`) and inline styles (`styles`), and carries `data-part`. */
export type AppHeaderPart = 'root' | 'brand' | 'appName' | 'tenant' | 'actions'

export interface AppHeaderProps extends Pick<MantineStyleProps, 'bg' | 'c' | 'p' | 'px' | 'py'> {
    tenantName: string
    controls: ReactNode
    nav?: ReactNode
    bell?: ReactNode
    /**
     * The product's display name — REQUIRED, and supplied by the app from its own catalog (the
     * `welcome.appName` convention both apps here follow).
     *
     * REQUIRED rather than optional, deliberately. One shared framework catalog cannot name two
     * products, so any fallback key here would hold whichever app was written first and render it
     * for every other app — silently, because a default that resolves is indistinguishable from a
     * default that is right. Requiring the prop moves that from a sentence in a docstring to
     * something the compiler checks (ADR-0012, docs/adopting-reference.md).
     */
    appName: ReactNode
    /**
     * Where the product's name leads: with it set, `appName` is wrapped in a link (an `a`, in the tab order), the usual
     * way home from a header. Left out, the name is plain content, as it always was. The link takes the name's colour
     * and shows no underline (a `bare` name leaves the underline to the app's own rules), and sits inside the `appName` part,
     * so that part's class and styles still reach the name.
     * Each host says where home is: the server's frame passes its dashboard, and `DemoShell` the welcome route.
     */
    homeHref?: string
    /**
     * Takes the product's name to home through the host's own router, so the page is not loaded again. It is handed
     * `homeHref` and called on an ordinary press only, a click or Enter on the link, with the browser's own
     * navigation prevented; a press with a modifier key held or with another button (open in a new tab, a middle
     * click) stays the browser's, as does a press something else already handled. The kit's screens know no router,
     * so the host supplies it: `(href) => router.push(href)` (with Next's typed routes, `href as Route`). Used only with `homeHref`; left out, the link is the
     * plain one and loads the page.
     */
    onHome?: (href: string) => void
    /**
     * The link's accessible name, from the app's catalog. Needed when `appName` is a logo with no text of its own; left
     * out, the link is named by the name's own text. It has no default: one framework catalog cannot name two products.
     * Used only with `homeHref`. With a name that shows text, leave it out or start it with that text, so the link's name
     * holds what a person sees (WCAG 2.5.3); and with `homeHref` set, `appName` holds no link or button of its own.
     */
    homeLabel?: string
    className?: string
    style?: MantineStyleProp
    /** A class for each part. */
    classNames?: Partial<Record<AppHeaderPart, string>>
    /** Inline styles for each part, over everything the header sets on it. */
    styles?: Partial<Record<AppHeaderPart, CSSProperties>>
    /**
     * Parts that carry none of the header's look (`true`: every part), so the app's classes decide it: the root's
     * background and padding, the gaps, the name's weight, and the tenant's size, line height and colour.
     */
    bare?: boolean | readonly AppHeaderPart[]
}

/** Lays a part out in a row; not the look, so `bare` keeps it (`styles` can still change it). */
const ROW: CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap' }

/** An ordinary press: the primary button, no modifier key, and nothing else has taken it. */
function goHome(event: MouseEvent<HTMLAnchorElement>, href: string, onHome: (href: string) => void) {
    if (event.defaultPrevented || event.button !== 0) return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onHome(href)
}

/**
 * Shell header for signed-in pages: app name left, notification bell + tenant switcher + user menu right.
 *
 * Restyling it needs no `!important`. Its elements carry no Mantine component class, so nothing but what it sets
 * inline competes with an app's stylesheet, layered or not:
 * - `bg`, `p`, `px` and `py` replace the root's background and padding, a responsive value too, and `c` sets its
 *   colour (the tenant keeps its own);
 * - `styles` sets inline styles on a part, and `style` on the root, over everything the header sets on it;
 * - `classNames` adds a class to a part. A class wins over anything the header does not set inline. Its look (the
 *   background, padding, gaps, weight, size, line height and colour) is inline, so a part the class should style is
 *   `bare`; its layout (a flex row) is inline too, changed through `styles`;
 * - every part carries `data-part`, and the root carries `data-sssb-app-header`, for a stylesheet that selects them.
 *
 * An app that wants a different header altogether writes its own from the same parts in its own page frame.
 */
export function AppHeader({
    tenantName,
    controls,
    nav,
    bell,
    appName,
    homeHref,
    onHome,
    homeLabel,
    className,
    style,
    classNames,
    styles,
    bare = false,
    bg,
    c,
    p,
    px,
    py,
}: AppHeaderProps) {
    // Only the style props it declares, and only those the app set: anything else a caller spreads in stays off the
    // element, and `px={undefined}` forwarded by a wrapper is no prop at all.
    const rootStyleProps = Object.fromEntries(
        Object.entries({ bg, c, p, px, py }).filter(([, value]) => value !== undefined),
    )
    const set = (...names: Array<'bg' | 'c' | 'p' | 'px' | 'py'>) => names.some((name) => name in rootStyleProps)
    const looks = (name: AppHeaderPart) => (bare === true ? false : bare === false ? true : !bare.includes(name))
    // A part's attributes: the look unless it is bare, then its own `styles`, its class, and `data-part`.
    const part = (name: AppHeaderPart, structure: CSSProperties, look: CSSProperties) =>
        partProps(name, { classNames, styles }, { structure, look, bare })
    // The root's look sits under the app's `styles.root` and `style`, and leaves out what the app's own style props set,
    // so those win too, a responsive value (a generated class, which an inline default would beat) included.
    const root = part(
        'root',
        { ...ROW, justifyContent: 'space-between' },
        {
            gap: 'var(--mantine-spacing-md)',
            ...(set('bg') ? {} : { background: 'var(--mantine-color-gray-0)' }),
            ...(set('p', 'px') ? {} : { paddingInline: 'var(--mantine-spacing-md)' }),
            ...(set('p', 'py') ? {} : { paddingBlock: 'var(--mantine-spacing-xs)' }),
        },
    )
    const rootClass = [className, classNames?.root].filter(Boolean).join(' ')
    return (
        <Box
            component="header"
            {...rootStyleProps}
            data-part="root"
            data-sssb-app-header=""
            style={style ? [root.style, style] : root.style}
            {...(rootClass ? { className: rootClass } : {})}
        >
            <Box {...part('brand', ROW, { gap: 'var(--mantine-spacing-xs)' })}>
                <Box component="span" {...part('appName', {}, { fontWeight: 700 })}>
                    {homeHref === undefined ? (
                        appName
                    ) : (
                        <a
                            href={homeHref}
                            {...(onHome === undefined ? {} : { onClick: (event) => goHome(event, homeHref, onHome) })}
                            style={{ color: 'inherit', ...(looks('appName') ? { textDecoration: 'none' } : {}) }}
                            {...(homeLabel === undefined ? {} : { 'aria-label': homeLabel })}
                        >
                            {appName}
                        </a>
                    )}
                </Box>
                <Box
                    component="span"
                    data-testid="active-tenant"
                    {...part(
                        'tenant',
                        {},
                        {
                            fontSize: 'var(--mantine-font-size-sm)',
                            lineHeight: 'var(--mantine-line-height-sm)',
                            color: 'var(--mantine-color-gray-7)',
                        },
                    )}
                >
                    {tenantName}
                </Box>
                {nav}
            </Box>
            <Box {...part('actions', ROW, { gap: 'var(--mantine-spacing-sm)' })}>
                {bell}
                {controls}
            </Box>
        </Box>
    )
}
