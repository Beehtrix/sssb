/**
 * The frame controls' sizes, apart from `./frame-controls.tsx` because that module is `'use client'`: a server module
 * that imported a value from it would get a reference to the client's, not the value. Internal; an app names the size
 * as `'touch'` through `FrameControlsProvider`.
 */

/**
 * How large the page frame's controls are: `'default'` follows Mantine's sizes, `'touch'` gives each control (the
 * user menu's trigger and its rows, the notification bell's button) a hit area of at least `TOUCH_TARGET_PX`, the
 * size a finger needs on a phone (WCAG 2.5.5's 44 by 44 CSS pixels).
 */
export type ControlSize = 'default' | 'touch'

/** The least width and height of a control at the `'touch'` size, in CSS pixels. */
export const TOUCH_TARGET_PX = 44

/** A control's least size at `size`: the touch target, or nothing at the default size. */
export function touchTarget(size: ControlSize | undefined): { minWidth?: number; minHeight?: number } {
    return size === 'touch' ? { minWidth: TOUCH_TARGET_PX, minHeight: TOUCH_TARGET_PX } : {}
}
