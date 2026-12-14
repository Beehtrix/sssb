'use client'

import { useContext, type ReactNode } from 'react'
import { mergeLayout, ScreenLayoutContext, type ScreenLayoutOptions } from './parts'

export type { ScreenLayoutOptions, ScreenPart } from './parts'

/**
 * How SSSB's page screens sit in an app's frame, set once: render it in the frame, around the page. It reaches every
 * page screen inside (`SecurityScreen`, `ProfileScreen`, `OrgScreen`, `AuditListScreen`, `PersonalDataRequestsScreen`
 * and `PersonalDataHeldNoticeScreen`), the static demo's own pages too wherever its shell renders them in the app's
 * `frame`.
 *
 * - `embedded`: the screens render no `main`, no width and no vertical padding, for a frame that brings its own `main`.
 *   They keep their `h1`; a screen that the app heads itself takes `headingId` instead, as a prop.
 * - `classNames` and `styles`: a class and inline styles for each part (`ScreenPart`). Every part carries `data-part`;
 *   a button's names its weight too (`data-part="button primaryButton"`), selected with `[data-part~="…"]`.
 * - `bare`: cards carry no border, padding or radius of the screen's setting, only the defaults of Mantine's Card
 *   stylesheet, which a `card` class loaded after Mantine's styles replaces (none of it is inline).
 *
 * Parts are the six screens' own cards and buttons: the sections they hold from elsewhere (the profile's notification,
 * agreement and personal-data sections, the team screen's webhook endpoints card, the security screen's set-up,
 * confirm-identity and backup-code steps) are not parts yet, and keep Mantine's look (safeinsights/sssb#695).
 *
 * A screen's own props win, key by key; for `classNames` and `styles`, part by part. A `ScreenLayout` inside another
 * wins over it the same way, so a page can add to its frame's. Every value is plain data, so a server component's frame
 * can pass them.
 */
export function ScreenLayout({ children, ...options }: ScreenLayoutOptions & { children?: ReactNode }) {
    const outer = useContext(ScreenLayoutContext)
    return <ScreenLayoutContext.Provider value={mergeLayout(outer, options)}>{children}</ScreenLayoutContext.Provider>
}
