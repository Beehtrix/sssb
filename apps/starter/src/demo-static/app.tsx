import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { defineAbilitiesFor } from '@sssb/kit/core/abilities'
import { isRestricted } from '@sssb/kit/core/roles'
import type { Locale } from '@sssb/kit/core/locale'
import { DemoShell } from '@sssb/kit/demo-static/shell'
import { useDemoWorld } from '@sssb/kit/demo-static/world'
import type { SeedPerson } from '@/seed'
import { staffOrgSlug } from '@/app-config/abilities'
import { AppFrame } from '@/components/app-frame'
import { AppNav } from '@/components/app-nav'
import { DashboardScreen } from '@/components/dashboard-screen'
import { ItemsCard, type Item } from '@/components/items-card'
import { WelcomeScreen } from '@/components/welcome-screen'

/**
 * The static demo's COMPOSITION ROOT — the `file://` twin of the server-side glue, and the same job:
 * take the framework's simulated world (@sssb/kit/demo-static/world), add THIS app's own rows, hand the
 * shell its screens, and get out of the way.
 *
 * This is what the twin costs an app that owns ONE table: a row type, a piece of state, an ability
 * check and a card. Everything else on screen — routing, sign-in, the people, mail, jobs, schedules,
 * webhooks, notifications, agreements, audit and the whole Simulator panel — is the package's.
 */

/** In-memory twin of an `items` row — tenant + org scoped, so the static dashboard shows only the
 *  active team's items and gates create by the same pure ability model the real server runs. */
interface DemoItem extends Item {
    tenantSlug: string
    orgSlug: string
}

export function StaticDemoApp({ locale, onLocaleChange }: { locale: Locale; onLocaleChange: (l: Locale) => void }) {
    const t = useTranslations('welcome')
    // No second factor is required here, as in `config/params.ts`'s default. `?second-factor=all` in the URL turns it
    // on, to show what a deployment that requires one is like.
    const secondFactor = new URLSearchParams(window.location.search).get('second-factor') === 'all' ? 'all' : 'off'
    const [items, setItems] = useState<DemoItem[]>([])
    const world = useDemoWorld({ onReset: () => setItems([]), secondFactor })

    function renderDashboard(person: SeedPerson) {
        const { tenant, activeOrgSlug } = world
        // Same pure ability the real server runs — a restricted person gets a read-only card here too.
        const ability = defineAbilitiesFor({
            // The static shell's signed-in person IS a session, and only a stated session wields manage-all.
            credential: { kind: 'session', id: null },
            userId: person.id,
            role: world.roleInOrg(person, activeOrgSlug),
            restricted: isRestricted(person.restricted, world.roleInOrg(person, activeOrgSlug)),
            activeOrgId: activeOrgSlug,
            // Acting AS the operator org activates manage-all, exactly like abilityActorFromUser does
            // server-side — genuine parity, no degrade.
            manageAll: activeOrgSlug === staffOrgSlug,
        })

        return (
            <DashboardScreen user={{ name: world.name, role: world.roleInOrg(person, activeOrgSlug) }}>
                <ItemsCard
                    items={items.filter((i) => i.tenantSlug === tenant.slug && i.orgSlug === activeOrgSlug)}
                    canCreate={ability.can('create', { type: 'Item', orgId: activeOrgSlug })}
                    onAdd={async (title) => {
                        const id = crypto.randomUUID()
                        setItems((prev) => [{ id, title, tenantSlug: tenant.slug, orgSlug: activeOrgSlug }, ...prev])
                        // The audit row the server's route writes, on the demo's activity page.
                        world.logAudit('item.created', 'Item', id)
                    }}
                />
            </DashboardScreen>
        )
    }

    return (
        <DemoShell
            world={world}
            locale={locale}
            onLocaleChange={onLocaleChange}
            appName={t('appName')}
            welcome={<WelcomeScreen dashboardHref="#/dashboard" />}
            frame={AppFrame}
            nav={<AppNav hrefFor={(target) => `#/${target}`} />}
            dashboard={renderDashboard}
            extraTabs={[]}
        />
    )
}
