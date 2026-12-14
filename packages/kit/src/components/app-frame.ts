import type { ReactNode } from 'react'

/**
 * The parts of an app's signed-in page frame, handed over the same way by both hosts. On the server, the protected
 * layout's client glue builds them and renders the app's own frame component around the page; in the static demo,
 * `DemoShell` builds them from the simulated world and renders the same component, its `frame`. The frame lays the
 * parts out (a header, a sidebar, whatever the app wants), so the layout is written once for both hosts; each host
 * wires the parts themselves (what the bell polls, where the user menu signs out).
 *
 * A frame that does not render `AppHeader` shows the tenant's name itself; keep `data-testid="active-tenant"` on it,
 * which the generated app's e2e specs read.
 */
export interface AppFrameProps {
    /** The product's display name, from the app's own catalog (see `AppHeader`'s `appName`). */
    appName: ReactNode
    /**
     * Where the product's name leads, the address of home on this host: the server's glue passes the dashboard, and
     * `DemoShell` the welcome route (its `homeHref`). Pass it on to `AppHeader`'s `homeHref`, or link the name with it
     * in a header of your own. Left out, the name is not a link.
     */
    homeHref?: string
    /**
     * Takes the name to home through the host's router, handed `homeHref` (see `AppHeader`'s `onHome`). The server's
     * glue passes its router's push; `DemoShell` passes none, since the demo's address is a hash. Pass it on to
     * `AppHeader`'s `onHome`. Meaningful only with `homeHref`.
     */
    onHome?: (href: string) => void
    /** The signed-in person's tenant, by name. */
    tenantName: string
    /** The app's primary nav, as each host wires it. */
    nav?: ReactNode
    /** The notification bell, where the app shows one. */
    bell?: ReactNode
    /** The switcher between the person's teams. */
    orgSwitcher: ReactNode
    /** The signed-in person's menu (profile, security, sign out). */
    userMenu: ReactNode
    /** The page, with any banners above it. */
    children: ReactNode
}
