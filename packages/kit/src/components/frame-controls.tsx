'use client'

import { createContext, useContext, type ReactNode } from 'react'
import type { ControlSize } from './control-size'

export type { ControlSize } from './control-size'

/** What an app adds to SSSB's frame controls. */
export interface FrameControls {
    /**
     * The app's own entries in the user menu (`UserMenu`, `RealUserMenu`), shown after SSSB's Profile and Security and
     * before Sign out: Mantine `Menu.Item`s, so they take the menu's keyboard handling and its size. Build them in a
     * `'use client'` module of the app's: a click handler cannot cross from a server component.
     */
    userMenuItems?: ReactNode
    /**
     * The frame controls' size: `'touch'` gives the user menu's trigger and rows and the notification bell's button a
     * hit area of at least 44 px (WCAG 2.5.5); `'default'`, the default, leaves Mantine's sizes.
     */
    size?: ControlSize | undefined
}

const FrameControlsContext = createContext<FrameControls>({})

/**
 * Gives SSSB's frame controls the app's menu items and size, wherever they are rendered below it
 * (safeinsights/sssb#604). The user menu a server layout builds (`RealUserMenu`, from the frame glue's props) is
 * handed its props on the server, where a function of the client's (an entry's click handler, a nav's `hrefFor`) cannot
 * be written, but it renders inside the frame: so the app's client glue wraps the frame in this provider, and both
 * hosts' menus read the same node, the Next app's frame glue around `AppFrame` and the static demo around `DemoShell`.
 * A component's own prop wins over the provider; `items={null}` gives a menu with none of the app's entries.
 */
export function FrameControlsProvider({ children, ...controls }: FrameControls & { children: ReactNode }) {
    return <FrameControlsContext.Provider value={controls}>{children}</FrameControlsContext.Provider>
}

/** The nearest `FrameControlsProvider`'s value, or nothing. */
export function useFrameControls(): FrameControls {
    return useContext(FrameControlsContext)
}
