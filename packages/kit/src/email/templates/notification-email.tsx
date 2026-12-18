import { Body, Button, Container, Head, Heading, Html, Preview, Section, Text } from '@react-email/components'
import { emailBrand } from '../brand'

interface NotificationEmailLabels {
    preview: string
    heading: string
    body: string
    footer: string
}

export interface NotificationEmailProps {
    /** All copy arrives pre-localized from the caller's next-intl lookup (`notifications` namespace) —
     *  templates render outside a request context, so they never call next-intl themselves. ONE generic
     *  template serves every NotificationKind; the kind decides only which labels the caller passes. */
    labels: NotificationEmailLabels
    /**
     * The email's one link, for a kind whose copy has one (a copy of a person's data is ready: the page they download it
     * from, never the copy itself). `href` is absolute; `label` is localized like the rest.
     */
    action?: { href: string; label: string }
}

/**
 * The generic notification email — the `email` fan-out channel. Deliberately ONE template
 * with kind-based copy rather than a template per kind: the channel is the reusable thing, and a new
 * NotificationKind ships copy in the i18n `notifications` namespace, not a new react-email file.
 * Previewed in Ladle, rendered by packages/kit/src/email/send.ts, caught by the Simulator Mail tab. An app that registers
 * `notificationEmailHtml` (the notifications seam, safeinsights/sssb#623) replaces its HTML part; this template still
 * renders the plain-text part.
 */
export function NotificationEmail({ labels, action }: NotificationEmailProps) {
    // The button takes the deployment's theme (safeinsights/sssb#119), as the static demo's twin does.
    const brand = emailBrand()
    return (
        <Html lang="en">
            <Head />
            <Preview>{labels.preview}</Preview>
            <Body style={{ backgroundColor: '#f4f4f5', fontFamily: 'sans-serif' }}>
                <Container style={{ backgroundColor: '#ffffff', borderRadius: 8, margin: '40px auto', padding: 24 }}>
                    <Heading as="h2">{labels.heading}</Heading>
                    <Section>
                        <Text>{labels.body}</Text>
                        {action ? (
                            <Section style={{ textAlign: 'center', margin: '24px 0' }}>
                                <Button
                                    href={action.href}
                                    style={{
                                        backgroundColor: brand.fill,
                                        color: brand.text,
                                        borderRadius: brand.radius,
                                        padding: '12px 24px',
                                    }}
                                >
                                    {action.label}
                                </Button>
                            </Section>
                        ) : null}
                        <Text style={{ fontSize: 12, color: '#666666' }}>{labels.footer}</Text>
                    </Section>
                </Container>
            </Body>
        </Html>
    )
}
