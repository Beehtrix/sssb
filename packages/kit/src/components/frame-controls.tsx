'use client'

import { createContext, useContext, type ReactNode } from 'react'

/**
 * How large the page frame's controls are: `'default'` follows Mantine's sizes, `'touch'` gives each control (the
 * user menu's trigger and its rows, the notification bell's button) a hit area of at least `TOUCH_TARGET_PX`, the
 * size a finger needs on a phone (WCAG 2.5.5's 44 by 44 CSS pixels).
 */
export type ControlSize = 'default' | 'touch'

/** The least width and height of a control at the `'touch'` size, in CSS pixels. */
export const TOUCH_TARGET_PX = 44

/** What an app adds to SSSB's frame controls. */
export interface FrameControls {
    /**
     * The app's own entries in the user menu (`UserMenu`, `RealUserMenu`), shown after SSSB's Profile and Security and
     * before Sign out: Mantine `Menu.Item`s, so they take the menu's keyboard handling and its size. Build them in a
     * `'use client'` module of the app's: a click handler cannot cross from a server component.
     */
    userMenuItems?: ReactNode
    /** The frame controls' size (`ControlSize`); `'default'` when not set. */
    size?: ControlSize | undefined
}

const FrameControlsContext = createContext<FrameControls>({})

/**
 * Gives SSSB's frame controls the app's menu items and size, wherever they are rendered below it
 * (safeinsights/sssb#604). The user menu a server layout builds (`RealUserMenu`, from the frame glue's props) cannot take
 * a client node of the app's as a prop, but it renders inside the frame, so the app's client glue wraps the frame in
 * this provider and both hosts' menus read it: the Next app's frame glue around `AppFrame`, the static demo around
 * `DemoShell`. A component's own prop wins over the provider.
 */
export function FrameControlsProvider({ children, ...controls }: FrameControls & { children: ReactNode }) {
    return <FrameControlsContext.Provider value={controls}>{children}</FrameControlsContext.Provider>
}

/** The nearest `FrameControlsProvider`'s value, or nothing. */
export function useFrameControls(): FrameControls {
    return useContext(FrameControlsContext)
}

/** A control's least size at `size`: the touch target, or nothing at the default size. */
export function touchTarget(size: ControlSize | undefined): { minWidth?: number; minHeight?: number } {
    return size === 'touch' ? { minWidth: TOUCH_TARGET_PX, minHeight: TOUCH_TARGET_PX } : {}
}
