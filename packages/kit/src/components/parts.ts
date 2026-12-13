import { Box, Container, type MantineSize } from '@mantine/core'
import {
    createContext,
    createElement,
    useContext,
    type CSSProperties,
    type ElementType,
    type ReactNode,
    type Ref,
} from 'react'

/**
 * A part of one of SSSB's page screens that takes a class (`classNames`) and inline styles (`styles`), and carries
 * `data-part`. Buttons are named by weight, which follows how each looks, so one name means the same on every screen:
 * `primaryButton` (filled in the theme's colour), `dangerButton` (red, filled or outlined) and `secondaryButton` (every
 * other, a cancel included). Every button is also `button`.
 */
export type ScreenPart =
    'root' | 'heading' | 'card' | 'table' | 'button' | 'primaryButton' | 'secondaryButton' | 'dangerButton'

/** A button's weight: which of the three weighted parts it is, beside `button`. */
export type ButtonWeight = 'primary' | 'secondary' | 'danger'

/** How a page screen sits in an app's frame and how its parts look, by `ScreenLayout` or by the screen's own props. */
export interface ScreenLayoutOptions {
    /**
     * The screen sits inside an app's own page: it renders no `main` landmark, sets no width and no vertical padding.
     * It keeps its own `h1`, which a screen's `headingId` removes.
     */
    embedded?: boolean | undefined
    /** A class for each part, added to the part's own. */
    classNames?: Partial<Record<ScreenPart, string | undefined>> | undefined
    /** Inline styles for each part, over everything the screen sets on it. */
    styles?: Partial<Record<ScreenPart, CSSProperties | undefined>> | undefined
    /**
     * Cards carry no border, padding or radius of the screen's setting. What is left is the default padding, radius and
     * background of Mantine's Card stylesheet, none of it inline, so an app's `card` class loaded after Mantine's styles
     * replaces it. Buttons keep Mantine's look, which an app restyles through its Mantine theme.
     */
    bare?: boolean | undefined
}

/** What every page screen takes beside its own props: the layout keys, and `headingId`. */
export interface ScreenLayoutProps extends ScreenLayoutOptions {
    /**
     * The id of the app's own heading for this page. The screen then renders no `h1`, and where it would move focus to
     * its `h1` it focuses this element instead, so give it `tabIndex={-1}`.
     */
    headingId?: string | undefined
}

export const ScreenLayoutContext = createContext<ScreenLayoutOptions>({})

/** The attributes `partProps` gives a part's element. */
export interface PartProps {
    'data-part': string
    style: CSSProperties
    className?: string
}

/**
 * A part's attributes: its structure, its look unless it is bare, then its own `styles` (in the order of `names`), its
 * classes, and `data-part` naming every one of `names`, space-separated, so a stylesheet selects any of them with
 * `[data-part~="…"]`. `AppHeader` moves onto it in a later change, which exports it then.
 */
function partProps<P extends string>(
    names: P | readonly P[],
    layout: {
        classNames?: Partial<Record<P, string | undefined>> | undefined
        styles?: Partial<Record<P, CSSProperties | undefined>> | undefined
    },
    {
        structure = {},
        look = {},
        bare = false,
    }: { structure?: CSSProperties; look?: CSSProperties; bare?: boolean | readonly P[] } = {},
): PartProps {
    const list: readonly P[] = typeof names === 'string' ? [names as P] : (names as readonly P[])
    const looks = bare === true ? false : bare === false ? true : !list.some((name) => bare.includes(name))
    const style: CSSProperties = { ...structure, ...(looks ? look : {}) }
    for (const name of list) Object.assign(style, layout.styles?.[name])
    const className = list
        .map((name) => layout.classNames?.[name])
        .filter(Boolean)
        .join(' ')
    return { 'data-part': list.join(' '), style, ...(className ? { className } : {}) }
}

/** A Mantine `Card`'s props for the `card` part: the screen's border, padding and radius unless cards are bare. */
export type CardPartProps = PartProps & { withBorder?: boolean; padding?: 'lg'; radius?: 'md' }

/** A page screen's layout, the screen's props over `ScreenLayout`'s, key by key, and the attributes of its parts. */
export interface ScreenParts {
    embedded: boolean
    /** The `root`, `heading` or `table` part. */
    part: (name: 'root' | 'heading' | 'table', structure?: CSSProperties) => PartProps
    card: (structure?: CSSProperties) => CardPartProps
    /** Every button is `button` and the part of its weight. */
    button: (weight: ButtonWeight, structure?: CSSProperties) => PartProps
}

/**
 * `inner` over `outer`: each of `embedded` and `bare` from `inner` when set, `classNames` and `styles` part by part.
 * A screen's props over `ScreenLayout`'s, and a `ScreenLayout` over one around it.
 */
export function mergeLayout(outer: ScreenLayoutOptions, inner: ScreenLayoutOptions) {
    return {
        embedded: inner.embedded ?? outer.embedded,
        bare: inner.bare ?? outer.bare,
        classNames: { ...outer.classNames, ...defined(inner.classNames) },
        styles: { ...outer.styles, ...defined(inner.styles) },
    }
}

/** The entries that are set: a part given `undefined` keeps what the outer layout gives it. */
function defined<T extends object>(entries: T | undefined): Partial<T> {
    return Object.fromEntries(Object.entries(entries ?? {}).filter(([, value]) => value !== undefined)) as Partial<T>
}

/**
 * Reads a page screen's layout: each of `embedded` and `bare` from the screen's props when set, else `ScreenLayout`'s;
 * `classNames` and `styles` part by part, the props' entry for a part over the context's.
 */
export function useScreenParts(props: ScreenLayoutOptions): ScreenParts {
    const merged = mergeLayout(useContext(ScreenLayoutContext), props)
    const embedded = merged.embedded ?? false
    const bare = merged.bare ?? false
    const layout = { classNames: merged.classNames, styles: merged.styles }
    return {
        embedded,
        part: (name, structure) => partProps(name, layout, structure ? { structure } : {}),
        card: (structure) => ({
            ...partProps('card', layout, structure ? { structure } : {}),
            ...(bare ? {} : { withBorder: true, padding: 'lg' as const, radius: 'md' as const }),
        }),
        button: (weight, structure) =>
            partProps<ScreenPart>(['button', `${weight}Button`], layout, structure ? { structure } : {}),
    }
}

/** What `py="xl"` gave a whole-page screen's root (Mantine's `py` is `paddingBlock`). */
const PAGE_PADDING: CSSProperties = { paddingBlock: 'var(--mantine-spacing-xl)' }

/**
 * A page screen's root, the `root` part: a `main` of the screen's width with vertical padding, or, embedded, a plain
 * `div` with neither.
 */
export function ScreenRoot({
    parts,
    size,
    children,
    ref,
    testId,
}: {
    parts: ScreenParts
    size: MantineSize
    children: ReactNode
    ref?: Ref<HTMLDivElement>
    testId?: string
}) {
    // The page's vertical padding is the root's structure, not Mantine's `py`, whose inline style would beat `styles.root`.
    const root = {
        ...parts.part('root', parts.embedded ? undefined : PAGE_PADDING),
        ...(testId ? { 'data-testid': testId } : {}),
        ref,
    }
    // Mantine's polymorphic props are more than `createElement` can check; the props here are Box's and Container's own.
    return parts.embedded
        ? createElement(Box as ElementType, root, children)
        : createElement(Container as ElementType, { component: 'main', size, ...root }, children)
}
