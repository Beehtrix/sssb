'use client'

import { useTranslations } from 'next-intl'

/** The address the demo's email comes from: simulated, like every address in the seed corpus. */
const MAIL_FROM_ADDRESS = 'support@northwind.example.test'

/**
 * Who this app's email comes from, as `Name <address>`: the product's name from the catalog, and the demo's address.
 * Both hosts hand it to SSSB's Simulator (`DemoShell`'s and `SimulatorHost`'s `mailFrom`), and the email card a tour
 * shows prints it as the From line.
 */
export function useMailFrom(): string {
    const t = useTranslations('welcome')
    return `${t('appName')} <${MAIL_FROM_ADDRESS}>`
}
