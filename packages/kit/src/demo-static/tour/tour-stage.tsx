'use client'

import { Avatar, Box, FocusTrap, Group, SimpleGrid, Stack, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import {
    createContext,
    type CSSProperties,
    type KeyboardEvent,
    type MouseEvent,
    type PointerEvent,
    type ReactElement,
    type ReactNode,
    type RefObject,
    type SyntheticEvent,
    useContext,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from 'react'
import { JobTimeline } from '../../components/job-timeline'
import type { ActorLogEntry } from '../../components/simulator/actor-runtime'
import type { WorldJobLike } from '../../components/simulator/jobs-app'
import type { MailItem } from '../../components/simulator/mail-app'
import { useFollowEnd } from './follow-end'
import { OUTSIDE_FRAME_BG, OutsideBadge, OutsideHeading } from './outside-frame'
import { motionMs, prefersReducedMotion, REDUCED_MOTION_QUERY, tourPace } from './pace'
import { tourToken } from './tokens'

/**
 * The TOUR STAGE: the one layer a running tour puts between the viewer and the app (safeinsights/sssb#520, #522).
 *
 * - The **shield** (`TourShield`) is a transparent fixed layer over the whole page, the Simulator panel included, just
 *   under the tour bar. It is the click guard: a viewer's click lands on it, never on the app, so it cannot change the
 *   world under the story. The driver's clicks pass untouched, because `HTMLElement.click()` dispatches straight to
 *   its element with no hit-testing; the shield only ever sees a real pointer.
 * - The **dialog** (`TourDialog`) is the card the tour shows over it: the guard's "you're in a guided tour" prompt, and
 *   the stage's cards (safeinsights/sssb#522; the cast switcher, `TourCastStage`). Every card is a labelled
 *   `role="dialog"`, with Esc as the caller says. The prompt is a modal: it holds the focus, and its two buttons are
 *   the viewer's choice. A stage card is not (safeinsights/sssb#664): it has no button, the tour bar alone moves the
 *   tour, and the focus stays on the bar (`StageCardContext`).
 *
 * Nothing here renders outside a tour: the Simulator's own feedback stays inside its panel, as it always has.
 *
 * Z-INDEX BUDGET (extends ./tour-overlay.tsx's): spotlight 1100, shield and stage 1190, bar 1200,
 * guard prompt 1250, cursor 1300. The bar sits above the shield, so Next always works; the cursor travels over a card.
 */

const SHIELD_Z = 1190
/** The bar's height as the overlay publishes it while a tour runs (./tour-overlay.tsx `CLEARANCE_PROPERTY`). */
const CLEARANCE = '--sssb-tour-clearance'
/** A stage card sits on the shield's layer, after it in the page, so above it. */
export const STAGE_Z = SHIELD_Z
export const PROMPT_Z = 1250

/** Marks the tour's own controls (the bar, the report, a dialog): the keyboard guard leaves keys aimed at them alone. */
export const TOUR_CONTROL_ATTR = 'data-tour-control'

/**
 * Whether the viewer asked for less motion. Read when the component first renders (a dialog only ever mounts on the
 * client, so its first frame already knows), and followed when it changes.
 */
export function usePrefersReducedMotion(): boolean {
    const [reduced, setReduced] = useState(prefersReducedMotion)
    useEffect(() => {
        if (typeof window.matchMedia !== 'function') return
        const query = window.matchMedia(REDUCED_MOTION_QUERY)
        const onChange = (event: MediaQueryListEvent) => setReduced(event.matches)
        query.addEventListener('change', onChange)
        return () => query.removeEventListener('change', onChange)
    }, [])
    return reduced
}

/**
 * Stops a pointer event here: nothing under the shield sees it, and no document listener added after React's own (a
 * menu's click-outside) does. Immediate, because React may listen on the document itself (Next hydrates `document`),
 * where a plain `stopPropagation` would still let the document's later listeners run.
 */
function swallow(event: SyntheticEvent) {
    event.preventDefault()
    event.stopPropagation()
    event.nativeEvent.stopImmediatePropagation()
}

/**
 * Stops a press (and a touch, which React listens to passively, so it cannot be cancelled) from reaching the document,
 * WITHOUT cancelling it: for the tour's own controls, whose buttons still need their focus and their click. A menu the
 * ghost opened closes on a press its click-outside hears; a press on the bar or a dialog must not close it.
 */
export function stopPress(event: SyntheticEvent) {
    event.stopPropagation()
    event.nativeEvent.stopImmediatePropagation()
}

/**
 * `stopPress`, and a pointer press on one of the bar's BUTTONS takes no focus: the click still fires, and the keyboard
 * still reaches and presses every button (Tab then goes on from wherever the focus was, not from the button pressed). Pressed while a script has the app's menu open (a combobox it is about to
 * pick from), a focus move to Next would close that menu under the script, and the pick would miss. A field of the
 * bar's own (its speed) still takes focus on a press.
 */
export function stopPressKeepFocus(event: SyntheticEvent) {
    stopPress(event)
    if (event.target instanceof Element && event.target.closest('button')) event.preventDefault()
}

/** Whether a box scrolls along one axis, the way the wheel turned (`delta`'s sign). */
function canScroll(node: Element, axis: 'x' | 'y', delta: number): boolean {
    const style = getComputedStyle(node)
    const overflow = axis === 'y' ? style.overflowY : style.overflowX
    if (overflow !== 'auto' && overflow !== 'scroll') return false
    const [position, size, extent] =
        axis === 'y'
            ? [node.scrollTop, node.clientHeight, node.scrollHeight]
            : [node.scrollLeft, node.clientWidth, node.scrollWidth]
    if (extent <= size) return false
    return delta > 0 ? position + size < extent : position > 0
}

/**
 * The scroll box under a point, below the shield: the nearest ancestor of what is there that can scroll the way the
 * wheel turned. Null when there is none, and the page itself scrolls, as it would without the shield.
 */
function scrollerAt(x: number, y: number, axis: 'x' | 'y', delta: number, shield: Element): Element | null {
    if (typeof document.elementsFromPoint !== 'function') return null
    const below = document.elementsFromPoint(x, y).find((element) => element !== shield)
    for (let node = below ?? null; node && node !== document.body && node !== document.documentElement;) {
        if (canScroll(node, axis, delta)) return node
        node = node.parentElement
    }
    return null
}

/** Nodes that render nothing, which `aria-hidden` has no use on. */
const NOT_RENDERED = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'TEMPLATE', 'NOSCRIPT', 'TITLE', 'HEAD'])

/**
 * While the shield guards, the app (and the Simulator panel) is hidden from assistive technology: an activation
 * from a screen reader does not hit-test, so the shield alone would let it press an app control (safeinsights/sssb#581).
 * Every sibling of the path to the tour's own controls (the bar, the report, a dialog), or to the shield while none is up
 * yet, gets `aria-hidden`, so the controls stay outside what is hidden wherever the host mounts them. Never `inert`: that would refuse the driver's `focus()`
 * before it types. A node the page adds later is hidden too; what this hid is shown again when the guard goes.
 */
function useHiddenFromAssistiveTech(shield: { current: Element | null }) {
    useEffect(() => {
        // What was there before, by node: an `aria-hidden="false"` the page wrote is put back as it was.
        const made = new Map<Element, string | null>()
        const settle = () => {
            const kept = new Set<Element>()
            // The shield is up before the bar is (while a start builds its world), so it anchors the path too.
            const anchors = [
                ...document.querySelectorAll(`[${TOUR_CONTROL_ATTR}]`),
                ...(shield.current ? [shield.current] : []),
            ]
            for (const control of anchors)
                for (let node: Element | null = control; node && node !== document.body; node = node.parentElement)
                    kept.add(node)
            for (const node of kept) {
                for (const sibling of node.parentElement?.children ?? []) {
                    // Hidden already (by the page, or a modal's hide-the-rest): not ours to touch or to undo.
                    if (
                        kept.has(sibling) ||
                        NOT_RENDERED.has(sibling.tagName) ||
                        sibling.getAttribute('aria-hidden') === 'true'
                    )
                        continue
                    // Focus left inside what is about to be hidden would sit in a subtree no reader can reach.
                    const focused = document.activeElement
                    if (focused instanceof HTMLElement && sibling.contains(focused)) focused.blur()
                    made.set(sibling, sibling.getAttribute('aria-hidden'))
                    sibling.setAttribute('aria-hidden', 'true')
                }
            }
        }
        settle()
        const observer = new MutationObserver(settle)
        observer.observe(document.body, { childList: true, subtree: true })
        return () => {
            observer.disconnect()
            for (const [node, before] of made) {
                // Only what is still ours: a page that has since hidden the node itself keeps its say.
                if (node.getAttribute('aria-hidden') !== 'true') continue
                if (before === null) node.removeAttribute('aria-hidden')
                else node.setAttribute('aria-hidden', before)
            }
        }
    }, [shield])
}

/**
 * Whether a key is an element's `accesskey` chord (Alt, or Ctrl+Option on a Mac, with the key), which the browser
 * activates on its own, past the shield. The guard holds it while a tour runs (safeinsights/sssb#581). Only a key some
 * element on the page declares counts: every other chord is still the browser's own (a reload, a zoom).
 */
export function isAccessKeyChord(event: Pick<KeyboardEvent, 'altKey' | 'metaKey' | 'key' | 'code'>): boolean {
    // Cmd+Option is the browser's (developer tools, say), never an accesskey chord.
    if (!event.altKey || event.metaKey) return false
    const keys = new Set([event.key.toLowerCase()])
    // A Mac's Option writes another character with the letter, so the physical key says which one was pressed.
    const physical = /^(?:Key|Digit)(.)$/.exec(event.code ?? '')
    if (physical?.[1]) keys.add(physical[1].toLowerCase())
    for (const element of document.querySelectorAll('[accesskey]'))
        for (const declared of (element.getAttribute('accesskey') ?? '').split(/\s+/))
            if (declared !== '' && keys.has(declared.toLowerCase())) return true
    return false
}

/**
 * The shield. `onPoint` hears where a viewer clicked, in viewport coordinates, so the engine can tell a click on the
 * step's own advance target (it counts as Next) from a stray one (it opens the prompt).
 */
export function TourShield({ onPoint }: { onPoint: (x: number, y: number) => void }) {
    const ref = useRef<HTMLDivElement | null>(null)
    useHiddenFromAssistiveTech(ref)
    useEffect(() => {
        // The wheel still reads: a scroll box under the shield (the Simulator panel's list, an app's own) scrolls as
        // it would, and the page scrolls when there is none. Non-passive, so a scroll the shield hands on is not
        // also the page's.
        const shield = ref.current
        if (!shield) return
        const onWheel = (event: WheelEvent) => {
            // Ctrl+wheel (and a trackpad pinch) is the browser's zoom, never a scroll.
            if (event.ctrlKey) return
            const axis = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? 'x' : 'y'
            const delta = axis === 'x' ? event.deltaX : event.deltaY
            const scroller = scrollerAt(event.clientX, event.clientY, axis, delta, shield)
            if (!scroller) return
            event.preventDefault()
            scroller.scrollBy(axis === 'x' ? { left: delta } : { top: delta })
        }
        shield.addEventListener('wheel', onWheel, { passive: false })
        return () => shield.removeEventListener('wheel', onWheel)
    }, [])
    return (
        <Box
            ref={ref}
            aria-hidden
            data-testid="tour-shield"
            onPointerDown={swallow}
            onMouseDown={swallow}
            onTouchStart={stopPress}
            onClick={(event) => {
                swallow(event)
                onPoint(event.clientX, event.clientY)
            }}
            onDoubleClick={swallow}
            onContextMenu={swallow}
            style={{ position: 'fixed', inset: 0, zIndex: SHIELD_Z, background: 'transparent' }}
        />
    )
}

/**
 * A STAGE card's part in the tour (safeinsights/sssb#664), which the overlay provides around the opening page, the cast
 * switcher and a show action's card, and never around the guard's prompt. A `TourDialog` inside it is no modal:
 * - it holds no focus (no trap, no `aria-modal`): the overlay puts the focus on the bar's Next when the card comes up
 *   (unless it is on another of the bar's controls), and Tab moves between the bar and the card's scroll regions: the
 *   card's panel (`<test id>-panel`, inside its frame), a stop only while it scrolls, and a log or a timeline in it;
 * - a press on the backdrop raises the guard's prompt (`onAsk`) at once, and a press on the card after
 *   `DOUBLE_PRESS_MS`, but for a drag (a selection, a touch scroll), a press that ends a text selection (a second press
 *   in that time among them), and a press on a scrollbar;
 * - Enter on the card is the bar's Next (`onNext`), and Esc is the prompt (the card's `onEscape`);
 * - its heading and its text carry `headingId` and `bodyId`, which the bar's Next is described by.
 */
export interface StageCardRole {
    headingId: string
    bodyId: string
    onAsk: () => void
    onNext: () => void
    /**
     * Where the story is: it changes with every Next, step and card. A press on the card asks only after
     * `DOUBLE_PRESS_MS`, and not if the story has moved on since the press went down, or is `busy`.
     */
    story: string
    /** An advance is running, or the prompt is up: a late ask would land on either. */
    busy: boolean
}

export const StageCardContext = createContext<StageCardRole | null>(null)

/** How far a press may travel between down and up and still be a press, not a drag, in px. */
const DRAG_PX = 6

/** Where a stage card's press went down, and whether on the card itself (not on its backdrop). */
interface PressStart {
    x: number
    y: number
    onCard: boolean
}

/** Whether a press at a point lies on a scrollbar of the box it landed on (the scrollbar is part of its target). */
function onScrollbar(target: EventTarget | null, x: number, y: number): boolean {
    if (!(target instanceof Element)) return false
    const style = getComputedStyle(target)
    const scrolling = (overflow: string) => overflow === 'auto' || overflow === 'scroll'
    const box = target.getBoundingClientRect()
    const left = x - box.left - target.clientLeft
    const top = y - box.top - target.clientTop
    return (
        (scrolling(style.overflowY) && target.scrollHeight > target.clientHeight && left >= target.clientWidth) ||
        (scrolling(style.overflowX) && target.scrollWidth > target.clientWidth && top >= target.clientHeight)
    )
}

/**
 * Whether a stage card's press is a stray one, which asks. Not when it went down on the card and then travelled (a drag:
 * a selection, a touch scroll), ended a text selection in the card (a shift-press, or the second press of a double),
 * or landed on a scrollbar.
 */
function strayPress(event: MouseEvent, start: PressStart | null, card: HTMLElement | null): boolean {
    if (event.detail > 1) return false
    if (!start?.onCard) return true
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRAG_PX) return false
    if (selectsIn(card)) return false
    return !onScrollbar(event.target, event.clientX, event.clientY)
}

/** Whether the page's text selection is in `card`, and selects something. */
function selectsIn(card: HTMLElement | null): boolean {
    const selection = typeof window.getSelection === 'function' ? window.getSelection() : null
    return (
        selection !== null &&
        !selection.isCollapsed &&
        selection.toString().trim() !== '' &&
        card?.contains(selection.anchorNode ?? null) === true
    )
}

/**
 * How long a stray press on a stage card waits before it asks, in ms: a second press in that time (a double press that
 * selects a word) is a selection, not a stray press. A press on the backdrop asks at once.
 */
export const DOUBLE_PRESS_MS = 300

/** Whether a box's content is taller than the box, followed as either changes size. */
export function useScrolls(ref: RefObject<HTMLElement | null>, watch: boolean): boolean {
    const [scrolls, setScrolls] = useState(false)
    useLayoutEffect(() => {
        const node = ref.current
        if (!watch || !node) return
        const measure = () => setScrolls(node.scrollHeight > node.clientHeight)
        measure()
        if (typeof ResizeObserver !== 'function') return
        const observer = new ResizeObserver(measure)
        observer.observe(node)
        for (const child of node.children) observer.observe(child)
        return () => observer.disconnect()
    }, [ref, watch])
    return scrolls
}

export interface TourDialogProps {
    /** The card's heading, at the head of its panel; with the frame's label it names the dialog. */
    heading: ReactNode
    children?: ReactNode
    /**
     * The card's buttons, rendered right-aligned under the content: the guard's prompt's two. A stage card has none
     * (safeinsights/sssb#664).
     */
    actions?: ReactNode
    /** What Esc does inside the card. */
    onEscape: () => void
    zIndex: number
    testId: string
    /** The card's width, as a CSS length. A card with a lot to show (the email's body) asks for more than the default. */
    width?: string | undefined
    /** The id of the element that says what the card is about, read with its heading when it opens. */
    describedBy?: string | undefined
    /**
     * The outside frame (./outside-frame.tsx) instead of the plain one: the card shows something outside the product. Its
     * badge is the frame's label, and `heading` is drawn as the place, with what plays it under it. Null or left out: the
     * plain frame, labelled "Guided tour".
     */
    outside?: OutsideView | null | undefined
    /** What the card shows under its main frame, in frames of its own (`TourFrame`): the actor's job. */
    below?: ReactNode
    /**
     * The card takes the room above the bar, up to `FILL_MAX`, and its panel's content may grow into it (the email's body
     * fills the panel). Left out, the card is as tall as its content, and no taller than the room.
     */
    fill?: boolean | undefined
}

/** The panel's padding, in px: the sticky actions take it back (`bottom`), so it is named once. */
const PANEL_PADDING = 16
/** The frame's top edge, where its label sits, and its other three edges, in px (safeinsights/sssb#677). */
const FRAME_TOP = 40
const FRAME_EDGE = 10
/** The tallest a filling card grows, as a CSS length: past it a big screen gains nothing from a taller email. */
const FILL_MAX = '760px'

/**
 * One FRAME of a card (safeinsights/sssb#677): a thick edge round one panel, about 10 px at the sides and the foot and 40
 * at the top, where its label sits at the left. The plain frame is the tour's own (`frame-bg`, its label in
 * `frame-label-fg`); the outside frame (`outside`) wears the stripes of `outside-frame-bg` and its badge as the label. The
 * frame never scrolls: `panel` is what scrolls, inside it, so all four edges stay in view.
 *
 * `TourDialog` draws a card's main frame with this; a card puts a second one below it (`below`, the actor's job).
 */
export function TourFrame({
    label,
    labelId,
    outside,
    testId,
    grow,
    children,
}: {
    /** The plain frame's label (the outside frame's is its badge). */
    label: ReactNode
    labelId: string
    outside?: OutsideView | null | undefined
    testId: string
    /** The frame takes what room its card has, and gives it to its panel. */
    grow?: boolean | undefined
    /** The panel: what scrolls inside the frame. */
    children: ReactNode
}) {
    return (
        <Box
            data-testid={outside ? 'tour-outside-frame' : testId}
            style={{
                position: 'relative',
                display: 'flex',
                flexDirection: 'column',
                // The frame shrinks to the room it has, and the panel inside it scrolls: the frame itself never does.
                flex: grow ? '1 1 auto' : '0 1 auto',
                minHeight: 0,
                padding: `${FRAME_TOP}px ${FRAME_EDGE}px ${FRAME_EDGE}px`,
                background: outside ? OUTSIDE_FRAME_BG : tourToken('frame-bg'),
                borderRadius: 14,
                boxShadow: '0 18px 60px rgba(0,0,0,0.45)',
            }}
        >
            <Box
                style={{
                    position: 'absolute',
                    top: 0,
                    left: 14,
                    right: 14,
                    height: FRAME_TOP,
                    display: 'flex',
                    alignItems: 'center',
                    minWidth: 0,
                }}
            >
                {outside ? (
                    <OutsideBadge outside={outside} id={labelId} />
                ) : (
                    <Text
                        id={labelId}
                        component="span"
                        size="sm"
                        fw={700}
                        data-testid={`${testId}-label`}
                        style={{
                            color: tourToken('frame-label-fg'),
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                        }}
                    >
                        {label}
                    </Text>
                )}
            </Box>
            {children}
        </Box>
    )
}

/** The panel inside a frame: the card's own surface (`dialog-*`), which scrolls when its content is taller than its room. */
export function framePanelStyle(grow: boolean | undefined): CSSProperties {
    return {
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--mantine-spacing-md)',
        flex: grow ? '1 1 auto' : '0 1 auto',
        minHeight: 0,
        overflowY: 'auto',
        background: tourToken('dialog-bg'),
        color: tourToken('dialog-fg'),
        borderWidth: 1,
        borderStyle: 'solid',
        borderColor: tourToken('dialog-border'),
        borderRadius: 8,
        padding: PANEL_PADDING,
    }
}

/**
/** The kinds of card the stage backdrop is coloured by (safeinsights/sssb#678): its token is `<kind>-backdrop`. */
export type StageKind = 'scene' | 'card' | 'dialog'

/**
 * The ONE backdrop of the stage (safeinsights/sssb#674, #678): the dim and the blur behind every card, held between two
 * cards in a row so the page never comes back up between them, and coloured by the kind of card on top: `scene` for the
 * opening page and a switch scene, `card` for the email, job and actor cards, `dialog` for the guard's prompt. A change
 * of kind is a transition of its colour over the card's fade (none at Fast or under reduced motion, `motionMs`), and one
 * blur serves all three, dropped under reduced motion. It takes no press: a press around a card lands on that card's own
 * layer (`TourDialog`), and one while no card is up on the shield under it. The overlay mounts and fades it
 * (./tour-overlay.tsx).
 */
export function StageBackdrop({ kind, zIndex }: { kind: StageKind; zIndex: number }) {
    const reduced = usePrefersReducedMotion()
    const tween = motionMs(tourPace().cardFadeInMs)
    return (
        <Box
            aria-hidden
            data-testid="tour-stage-backdrop"
            data-kind={kind}
            data-reduced-motion={reduced ? 'true' : undefined}
            style={{
                position: 'fixed',
                inset: 0,
                zIndex,
                pointerEvents: 'none',
                background: tourToken(`${kind}-backdrop`),
                transition: tween > 0 ? `background-color ${tween}ms ease` : undefined,
                backdropFilter: reduced ? undefined : 'blur(6px)',
                WebkitBackdropFilter: reduced ? undefined : 'blur(6px)',
            }}
        />
    )
}

/** Whether a media query matches, followed as the screen changes (true before the first read, as on a wide screen). */
export function useMediaMatch(media: string): boolean {
    const [matches, setMatches] = useState(true)
    useEffect(() => {
        if (typeof window.matchMedia !== 'function') return
        const query = window.matchMedia(media)
        const follow = () => setMatches(query.matches)
        follow()
        query.addEventListener('change', follow)
        return () => query.removeEventListener('change', follow)
    }, [media])
    return matches
}

/**
 * A card over the stage's dimmed, blurred page (`StageBackdrop`), drawn as a frame round one panel (`TourFrame`,
 * safeinsights/sssb#677), with anything `below` it in frames of its own. Outside a stage (the guard's
 * prompt) it is a modal: focus moves into the card when it opens and goes back where it was when it closes. Inside one
 * (`StageCardContext`) it is a stage card, as that says, and its panel is the scroll region Tab reaches.
 */
export function TourDialog({
    heading,
    children,
    actions,
    onEscape,
    zIndex,
    testId,
    width,
    describedBy,
    outside,
    below,
    fill,
}: TourDialogProps) {
    const t = useTranslations('simulator')
    const stage = useContext(StageCardContext)
    const modal = stage === null
    const ownHeadingId = useId()
    const headingId = stage?.headingId ?? ownHeadingId
    const labelId = useId()
    const cardRef = useRef<HTMLDivElement | null>(null)
    const panelRef = useRef<HTMLDivElement | null>(null)
    const pressRef = useRef<PressStart | null>(null)
    const askTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const pressStoryRef = useRef<string | undefined>(undefined)
    // The stage's part as it is now, for an ask that comes after the press.
    const liveStageRef = useRef(stage)
    useEffect(() => {
        liveStageRef.current = stage
    })
    useEffect(() => () => clearTimeout(askTimerRef.current), [])
    // A stage card's panel is a stop for Tab only while it scrolls: a keyboard then reaches what is below the fold.
    const scrolls = useScrolls(panelRef, !modal)
    // Whatever held the focus when the card was asked for, read as it first renders: a card opened from outside React's
    // own events (the browser's Back, a script) has its focus trap focus its button before an effect could read it.
    const [previous] = useState(() =>
        // The page itself is nowhere to hand it back to (the overlay gives it to the bar's Next while a card is up).
        typeof document !== 'undefined' &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
            ? document.activeElement
            : null,
    )

    useEffect(() => {
        // Hand focus back to whatever held it once the card closes: the viewer's place, not the top of the page. Not to a
        // control that has gone, nor to one of the card's own. A stage card never took it.
        if (!modal) return
        const card = cardRef.current
        return () => {
            if (!previous?.isConnected || card?.contains(previous)) return
            // Not over a focus the viewer or the overlay has put somewhere since (the overlay gives a stage card's Next
            // the focus as the prompt fades).
            const focused = document.activeElement
            if (focused && focused !== document.body && !card?.contains(focused) && !focused.closest('[inert]')) return
            // Not into a stage card (a press on its scroll region focused it, then asked: the bar's Next has the focus
            // while a card is up), nor into what the shield hides from assistive technology.
            if (previous.closest('[role="dialog"]:not([aria-modal="true"]), [aria-hidden="true"]')) return
            previous.focus({ preventScroll: true })
        }
    }, [previous, modal])

    useEffect(() => {
        // The control that held the focus can go while the card stays: the focus then falls to the page, under a modal.
        // Take it back to the card itself, which its label and heading name. A stage card leaves the focus to the bar.
        const card = cardRef.current
        if (!card || !modal) return
        const keep = () => {
            const active = document.activeElement
            if (card.isConnected && (active === null || active === document.body)) card.focus({ preventScroll: true })
        }
        const onFocusOut = () => setTimeout(keep, 0)
        card.addEventListener('focusout', onFocusOut)
        const observer = new MutationObserver(keep)
        observer.observe(card, { childList: true, subtree: true })
        return () => {
            card.removeEventListener('focusout', onFocusOut)
            observer.disconnect()
        }
    }, [modal])

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            // A held Esc's repeats would close the prompt and raise it again, over and over.
            if (!event.repeat) onEscape()
            return
        }
        // Enter on a stage card is the bar's Next; a held Enter's repeats are not, as on the page (./use-tours.tsx).
        const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
        if (stage && event.key === 'Enter' && plain && !event.repeat && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.stopPropagation()
            stage.onNext()
        }
    }

    function pressDown(event: PointerEvent, onCard: boolean) {
        pressRef.current = { x: event.clientX, y: event.clientY, onCard }
        // A second press on the card: the first was half of a double, which selects; it does not ask.
        if (onCard) clearTimeout(askTimerRef.current)
        if (onCard) pressStoryRef.current = stage?.story
    }

    function pressUp(event: MouseEvent) {
        const start = pressRef.current
        pressRef.current = null
        if (!stage || !strayPress(event, start, cardRef.current)) return
        // One ask for one press sequence: a card press still waiting gives way to this one.
        clearTimeout(askTimerRef.current)
        if (!start?.onCard) {
            stage.onAsk()
            return
        }
        const story = pressStoryRef.current
        askTimerRef.current = setTimeout(() => {
            const card = cardRef.current
            // Not from a card on its way out, nor over a selection the press made, nor once the story has moved on or
            // is busy (an advance, a prompt raised another way).
            if (!card?.isConnected || card.closest('[inert]') || selectsIn(card)) return
            const live = liveStageRef.current
            if (!live || live.busy || live.story !== story) return
            live.onAsk()
        }, DOUBLE_PRESS_MS)
    }

    // A modal holds the focus in a trap; a stage card has none. The trap clones the card with a ref of its own, so the
    // card's is handed to it (`innerRef`), or the card's ref would stay empty.
    const trapIfModal = (node: ReactElement) =>
        modal ? (
            <FocusTrap active innerRef={cardRef}>
                {node}
            </FocusTrap>
        ) : (
            node
        )

    // The card's own pointer handlers stop the press there, so the backdrop's see only a press on the backdrop itself.
    return (
        <Box
            data-testid={`${testId}-backdrop`}
            {...{ [TOUR_CONTROL_ATTR]: '' }}
            onPointerDown={(event) => {
                swallow(event)
                pressDown(event, false)
            }}
            onMouseDown={swallow}
            onTouchStart={stopPress}
            onClick={(event) => {
                swallow(event)
                pressUp(event)
            }}
            style={{
                position: 'fixed',
                inset: 0,
                zIndex,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 16,
                // The tour bar sits above the stage: the card is laid out in the room above it, in view with the bar.
                paddingBottom: `calc(16px + var(${CLEARANCE}, 0px))`,
                // It paints nothing: the one stage backdrop (`StageBackdrop`, under it) dims the page, held between cards
                // (safeinsights/sssb#674). This layer is where a press around the card lands.
            }}
        >
            {trapIfModal(
                <Box
                    ref={cardRef}
                    role="dialog"
                    aria-modal={modal ? 'true' : undefined}
                    // Named by the frame's label and the panel's heading together: a reader hears "Guided tour" or the
                    // outside badge first (safeinsights/sssb#677).
                    aria-labelledby={`${labelId} ${headingId}`}
                    aria-describedby={describedBy}
                    data-testid={testId}
                    data-frame={outside ? 'outside' : 'plain'}
                    // A modal is focusable itself, so one with nothing to press still takes the focus the trap holds: it
                    // then rests on the dialog, which its label and heading name. A stage card takes no focus, not even
                    // from a press: its panel is the Tab stop, while it scrolls.
                    tabIndex={modal ? -1 : undefined}
                    data-autofocus={modal && !actions ? true : undefined}
                    onKeyDown={onKeyDown}
                    // The backdrop swallows clicks; the card's own buttons must still get theirs, and no press reaches
                    // the document.
                    onClick={(event) => {
                        event.stopPropagation()
                        pressUp(event)
                    }}
                    onPointerDown={(event) => {
                        stopPress(event)
                        pressDown(event, true)
                    }}
                    onMouseDown={stopPress}
                    onTouchStart={stopPress}
                    style={{
                        width: width ?? 'min(560px, 100%)',
                        // The backdrop fills the viewport less its padding (the bar's room included): the card fits in it,
                        // and a filling card takes that room, up to `FILL_MAX`.
                        maxHeight: '100%',
                        height: fill ? `min(100%, ${FILL_MAX})` : undefined,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: FRAME_EDGE,
                        color: tourToken('dialog-fg'),
                    }}
                >
                    <TourFrame
                        label={t('tourFrameLabel')}
                        labelId={labelId}
                        outside={outside}
                        testId={`${testId}-frame`}
                        grow={fill}
                    >
                        <Box
                            ref={panelRef}
                            data-testid={`${testId}-panel`}
                            tabIndex={!modal && scrolls ? 0 : undefined}
                            style={framePanelStyle(fill)}
                        >
                            {outside ? (
                                <OutsideHeading outside={outside} id={headingId} place={heading} />
                            ) : (
                                <Text id={headingId} fw={700} size="lg" style={{ color: tourToken('dialog-fg') }}>
                                    {heading}
                                </Text>
                            )}
                            {children === undefined || children === null ? null : (
                                <Stack
                                    gap="md"
                                    id={stage?.bodyId}
                                    // A filling card's content grows into the panel's room (the email's body takes it).
                                    style={fill ? { flex: '1 0 auto' } : undefined}
                                >
                                    {children}
                                </Stack>
                            )}
                            {actions ? (
                                // Stuck to the foot of the panel's scroll, so a panel taller than its room leaves its buttons
                                // in view (the focus the dialog gives its first choice is then seen). It sticks at the panel's
                                // edge, not at the edge of its content, so `bottom` is the panel's padding taken back (actions
                                // stuck at 0 would show the last 16 px of content below them). The padding and the negative
                                // margin cancel, so a panel that fits is laid out as if they were not there.
                                <Group
                                    justify="flex-end"
                                    gap="xs"
                                    data-testid={`${testId}-actions`}
                                    style={{
                                        position: 'sticky',
                                        bottom: -PANEL_PADDING,
                                        background: tourToken('dialog-bg'),
                                        padding: '10px 0',
                                        margin: '-10px 0',
                                    }}
                                >
                                    {actions}
                                </Group>
                            ) : null}
                        </Box>
                    </TourFrame>
                    {below}
                </Box>,
            )}
        </Box>
    )
}

/**
 * An address (or anything with an `@` and dots) with a break opportunity before each `@` and `.`, so a narrow tile
 * wraps at a place a reader would. The text is the address, unchanged: `<wbr>` adds no character.
 */
function withBreakOpportunities(text: string): ReactNode[] {
    return text.split(/(?=[@.])/).flatMap((part, index) => (index === 0 ? [part] : [<wbr key={index} />, part]))
}

/** One cast member's tile: who they are in the world, and their part in this tour. */
export interface CastTile {
    person: string
    name: string
    /** Their address, only where the tour asks for it (`TourCastMember.showEmail`). */
    email?: string | undefined
    role: ReactNode
    /** The person whose world the app shows now (the Simulator's viewpoint). */
    current: boolean
}

/**
 * The cast switcher as the engine puts it on stage: the tiles, the pick, its heading (every string resolved: a scene's
 * own words or the kit's, which name the pick, or "Switching to …"), and, for a switch scene (`TourStep.switchTo`), the
 * tour's reason. `waiting` is a scene before the viewer's Next on the bar (its reason carries `data-waiting`), and no
 * cursor has moved yet. Once Next is pressed the scene stays up, its reason with it, while the cursor picks the tile.
 */
export interface CastStageView {
    tiles: CastTile[]
    target: string
    heading: ReactNode
    scene?: { reason: ReactNode; waiting: boolean } | undefined
}

/**
 * The width from which a cast's tiles are columns; under it they are rows, the avatar beside the name and the part
 * (safeinsights/sssb#679). Read by `useMediaMatch`, so the tour still ships no global CSS.
 */
const TILES_AS_COLUMNS = '(min-width: 600px)'

/**
 * One person's tile, in a switch scene or on the opening page: an avatar (initials and a colour from the name, drawn
 * here: no image, no network), the name, the address where the tour asks for it, and their part. A column on a wide
 * screen, a row under 600 px. `faded` is a person a scene does not pick: their avatar turns grey and their words take
 * `dialog-muted`, never an opacity, on the whole tile or the avatar, which would take the words or the initials under
 * contrast. `pick` is the one it does pick: a solid accent edge, of the same width as the others' edge, so nothing
 * moves.
 */
function PersonTile({
    testId,
    name,
    email,
    role,
    columns,
    avatar,
    pick = false,
    faded = false,
    current,
    extra,
}: {
    testId: string
    name: string
    email?: string | undefined
    role: ReactNode
    columns: boolean
    avatar: number
    pick?: boolean
    faded?: boolean
    /** The "Now" line, on a scene's tiles: shown on the person whose world the app shows now, kept as room elsewhere. */
    current?: { shown: boolean; testId: string; label: ReactNode } | undefined
    extra?: Record<string, string | undefined>
}) {
    const words = faded ? tourToken('dialog-muted') : tourToken('dialog-fg')
    const text = (
        <Stack gap={2} align={columns ? 'center' : 'flex-start'} style={{ minWidth: 0 }}>
            <Text fw={700} size="sm" data-part="name" style={{ color: words }}>
                {name}
            </Text>
            {email ? (
                // Breaks fall at the @ and the dots, a character at a time only when nothing else fits.
                <Text size="xs" style={{ color: tourToken('dialog-muted'), overflowWrap: 'anywhere' }}>
                    {withBreakOpportunities(email)}
                </Text>
            ) : null}
            <Text size="xs" data-part="role" style={{ color: words }}>
                {role}
            </Text>
            {current ? (
                <Text
                    size="xs"
                    fw={700}
                    data-testid={current.testId}
                    style={{ color: tourToken('accent'), visibility: current.shown ? 'visible' : 'hidden' }}
                >
                    {current.label}
                </Text>
            ) : null}
        </Stack>
    )
    const face = (
        // Faded by its colour, not its opacity: the initials are text, and an opacity would take them under contrast.
        // The name beside it says who it is, so a reader skips it.
        <Box aria-hidden data-part="avatar" style={{ filter: faded ? 'grayscale(1)' : undefined, flexShrink: 0 }}>
            <Avatar name={name} color="initials" size={avatar} radius="xl" />
        </Box>
    )
    return (
        <Box
            data-testid={testId}
            data-layout={columns ? 'column' : 'row'}
            data-faded={faded ? 'true' : undefined}
            {...extra}
            style={{
                display: 'flex',
                flexDirection: columns ? 'column' : 'row',
                alignItems: 'center',
                gap: columns ? 6 : 10,
                borderWidth: 1,
                borderStyle: 'solid',
                borderColor: pick ? tourToken('accent') : tourToken('dialog-border'),
                borderRadius: 12,
                padding: columns ? '14px 10px' : '6px 10px',
                background: tourToken('tile-bg'),
                textAlign: columns ? 'center' : 'left',
                cursor: 'default',
                // Every tile is as tall as the tallest, so a pick (which moves "Now" from one to another) moves nothing.
                height: '100%',
            }}
        >
            {face}
            {text}
        </Box>
    )
}

/**
 * The cast switcher (`switchTo`): one tile per cast member over the blurred app. The cursor picks the tile, and the
 * engine then makes the host's own switch, so the app's state matches what the viewer watched. The tiles are
 * presentational, never focusable or clickable: the tour drives them, and the guard's prompt is the viewer's way out
 * (Esc). The heading names the pick once (safeinsights/sssb#679): a scene's own words, or the kit's ("You start as
 * {name}" on the tour's first step, "Next, you are {name}" after), or "Switching to {name}" for a quick switch. The pick
 * is in full strength with a solid accent edge, the others faded, and "Now" stays on the person being left. A switch
 * scene adds the tour's reason; the bar's Next makes the pick (safeinsights/sssb#664).
 */
export function TourCastStage({ tiles, target, heading, scene, onEscape }: CastStageView & { onEscape: () => void }) {
    const t = useTranslations('simulator')
    const columns = useMediaMatch(TILES_AS_COLUMNS)
    return (
        <TourDialog
            testId="tour-stage-cast"
            heading={
                <span aria-live="polite" data-testid={scene ? 'tour-scene-next' : 'tour-cast-switching'}>
                    {heading}
                </span>
            }
            zIndex={STAGE_Z}
            onEscape={onEscape}
        >
            {scene ? (
                <Text
                    size="sm"
                    data-testid="tour-scene-reason"
                    data-waiting={scene.waiting ? 'true' : undefined}
                    style={{ color: tourToken('dialog-fg') }}
                >
                    {scene.reason}
                </Text>
            ) : null}
            <SimpleGrid cols={columns ? Math.min(Math.max(tiles.length, 1), 3) : 1} spacing={columns ? 'sm' : 'xs'}>
                {tiles.map((tile) => (
                    <PersonTile
                        key={tile.person}
                        testId={`tour-cast-${tile.person}`}
                        name={tile.name}
                        email={tile.email}
                        role={tile.role}
                        columns={columns}
                        avatar={columns ? 56 : 36}
                        pick={tile.person === target}
                        faded={tile.person !== target}
                        current={{
                            shown: tile.current,
                            testId: `tour-cast-now-${tile.person}`,
                            label: t('tourCastCurrent'),
                        }}
                        extra={{
                            'data-current': tile.current ? 'true' : undefined,
                            'data-next': scene && tile.person === target ? 'true' : undefined,
                        }}
                    />
                ))}
            </SimpleGrid>
        </TourDialog>
    )
}

/** A cast member as the intro card lists them: who they are in the world, and their part in this tour. */
export interface IntroCastMember {
    person: string
    name: string
    /** Their address, only where the tour asks for it (`TourCastMember.showEmail`). */
    email?: string | undefined
    role: ReactNode
}

/** A tour's opening page (`TourDefinition.intro`), every string already resolved by the engine. */
export interface TourIntroView {
    title: ReactNode
    summary: ReactNode
    /** The app's intro text. */
    text: ReactNode
    /** How many steps the tour has. */
    steps: number
    cast: IntroCastMember[]
}

/**
 * The opening page: the tour's title (the card's heading), its summary, its length, its cast (as a switch scene draws
 * it, with nobody picked), the app's text, and the kit's line on how a tour works. The bar's Next starts the tour,
 * labelled Start (safeinsights/sssb#664); Esc is the guard's prompt, as on every stage card.
 */
export function TourIntroCard({
    title,
    summary,
    text,
    steps,
    cast,
    onEscape,
}: TourIntroView & { onEscape: () => void }) {
    const t = useTranslations('simulator')
    const columns = useMediaMatch(TILES_AS_COLUMNS)
    return (
        <TourDialog testId="tour-intro" heading={title} zIndex={STAGE_Z} onEscape={onEscape}>
            <Text size="sm" style={{ color: tourToken('dialog-muted') }}>
                {summary}
            </Text>
            <Text size="xs" fw={700} data-testid="tour-intro-length" style={{ color: tourToken('dialog-muted') }}>
                {t('tourIntroLength', { count: steps })}
            </Text>
            <Text size="sm" data-testid="tour-intro-text" style={{ color: tourToken('dialog-fg') }}>
                {text}
            </Text>
            {cast.length > 0 ? (
                <SimpleGrid
                    cols={columns ? Math.min(cast.length, 3) : 1}
                    spacing={columns ? 'sm' : 'xs'}
                    data-testid="tour-intro-cast"
                >
                    {cast.map((member) => (
                        <PersonTile
                            key={member.person}
                            testId={`tour-intro-cast-${member.person}`}
                            name={member.name}
                            email={member.email}
                            role={member.role}
                            columns={columns}
                            avatar={columns ? 44 : 32}
                        />
                    ))}
                </SimpleGrid>
            ) : null}
            <Text size="xs" data-testid="tour-intro-how" style={{ color: tourToken('dialog-muted') }}>
                {t('tourIntroHow')}
            </Text>
        </TourDialog>
    )
}

/**
 * How a card that shows something outside the product is framed (`TourOutside`), every string resolved: the badge,
 * the place, and what plays it in the demo. Null on a card view: no frame (`outside: false`, or the job card).
 */
export interface OutsideView {
    badge: string
    place: string
    playedBy: string
}

/**
 * A card a show action put on stage (`showEmail`, `showJob`, `showActor`): what the world did, as the world has it, and
 * every string the card shows besides, resolved by the engine (the cards render; they translate nothing of the tour's).
 * - email: `to` and `from` as `Name <address>` (the name where the world knows it; `from` is the host's `mailFrom`, null
 *   when it has none), which of its extras `show`, and its outside frame.
 * - actor: its title, its log, its job, and its outside frame.
 */
export type StageCardView =
    | {
          variant: 'email'
          email: MailItem
          to: string
          from: string | null
          show: { sent: boolean; banner: boolean }
          outside: OutsideView | null
      }
    | { variant: 'job'; job: WorldJobLike }
    | {
          variant: 'actor'
          title: ReactNode
          entries: ActorLogEntry[]
          job: WorldJobLike | null
          outside: OutsideView | null
      }

/** One labelled line of a card: a field's name, and its value. */
export function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
    return (
        <Group gap={8} wrap="nowrap" align="baseline">
            <Text
                size="xs"
                fw={700}
                tt="uppercase"
                style={{ color: tourToken('dialog-muted'), flexShrink: 0, width: 72, letterSpacing: 0.4 }}
            >
                {label}
            </Text>
            <Text size="sm" style={{ color: tourToken('dialog-fg'), minWidth: 0, wordBreak: 'break-word' }}>
                {children}
            </Text>
        </Group>
    )
}

/** The Jobs tab's own labels for a job's status (`jobTimeline`, as the timeline below it says them). */
const JOB_STATUS_LABELS: Record<string, string> = {
    queued: 'statusQueued',
    running: 'statusRunning',
    completed: 'statusCompleted',
    failed: 'statusFailed',
}

/**
 * The timeline's box: its border and padding, then 56 px of room for a job's usual three lines, which measure about
 * 54. The 2 px of slack is deliberate, so a line height that rounds up never tips the box into a scrollbar.
 */
const TIMELINE_HEIGHT = 8 + 1 + 56

/** A job as the job card shows it, and the actor card under its log: its kind, team, status and timeline. */
export function StageJob({ job, labelledBy }: { job: WorldJobLike; labelledBy?: string | undefined }) {
    const t = useTranslations('simulator')
    const timelineRef = useRef<HTMLDivElement | null>(null)
    const lastStep = job.timeline.at(-1)
    useFollowEnd(timelineRef, `${job.timeline.length}|${lastStep?.status}|${lastStep?.at}`)
    const tStatus = useTranslations('jobTimeline')
    const statusKey = JOB_STATUS_LABELS[job.status]
    return (
        <Stack gap={6} data-testid="tour-stage-job" data-status={job.status}>
            <Field label={t('tourJobKind')}>{job.kind}</Field>
            <Field label={t('tourJobTeam')}>{job.orgSlug ?? job.tenantSlug}</Field>
            <Field label={t('tourJobStatus')}>{statusKey ? tStatus(statusKey) : job.status}</Field>
            <Box
                ref={timelineRef}
                role="region"
                // The card's own label names it where it has one (the actor card's "Job"); the job card's heading is that
                // card's, so the box says what it is itself.
                aria-labelledby={labelledBy}
                aria-label={labelledBy ? undefined : t('tourJobTitle')}
                tabIndex={0}
                data-testid="tour-stage-job-timeline"
                style={{
                    color: tourToken('dialog-fg'),
                    borderTop: `1px solid ${tourToken('dialog-border')}`,
                    paddingTop: 8,
                    // Room for the job's usual three transitions from the start: the card does not grow as they come
                    // (safeinsights/sssb#675). A longer timeline (a retry) scrolls.
                    height: TIMELINE_HEIGHT,
                    overflowY: 'auto',
                    // Rows do not wrap: a narrow card clips them rather than add a scrollbar that takes the box's height.
                    overflowX: 'hidden',
                    // The focus ring sits clear of the text, which has no padding of its own to keep it off the edge.
                    outlineOffset: 2,
                }}
            >
                <JobTimeline timeline={job.timeline} />
            </Box>
        </Stack>
    )
}

/** The job card (`showJob`), on the shield's layer like the cast switcher. The bar's Next moves on from it. */
export function TourJobCard({ job, onEscape }: { job: WorldJobLike; onEscape: () => void }) {
    const t = useTranslations('simulator')
    return (
        <TourDialog testId="tour-stage-job-card" heading={t('tourJobTitle')} zIndex={STAGE_Z} onEscape={onEscape}>
            <StageJob job={job} />
        </TourDialog>
    )
}
