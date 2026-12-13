'use client'

import { Group, SegmentedControl, Stack, Switch, Text, UnstyledButton } from '@mantine/core'
import { useTranslations } from 'next-intl'
import type { TourSpeed } from '../../demo-static/tour/pace'

/** One registered tour, with its copy already resolved by the host (the seam carries keys, the host
 *  translates — the same contract every other app registration on this panel uses). */
export interface TourListing {
    id: string
    title: string
    summary: string
}

export interface ToursAppProps {
    tours: TourListing[]
    /** The tour currently running, if any — its row says so, and the others are unavailable. */
    activeId: string | null
    /** The viewer's speed (safeinsights/sssb#621): Slow, Normal, or Fast, where the ghost cursor stops pausing for a human
     *  to read. */
    speed: TourSpeed
    onSpeedChange: (speed: TourSpeed) => void
    /** Name a tour's problems (a target it did not find) in its bar and its report. Off by default: for the author,
     *  never the viewer. The CI walkthrough reads the bar's and the report's counts either way. */
    showProblems: boolean
    onShowProblemsChange: (show: boolean) => void
    onStart: (id: string) => void
}

/**
 * The speed control, on the Tours tab and on the tour bar: Slow, Normal and Fast. Each option carries a test id, Fast's
 * the one the old Fast switch had (`fastTestId`), so a spec that chose Fast still does.
 */
export function TourSpeedControl({
    value,
    onChange,
    testIdPrefix,
    fastTestId,
    label,
    colors,
}: {
    value: TourSpeed
    onChange: (speed: TourSpeed) => void
    /** The control's test id, and its Slow and Normal options' (`<prefix>-slow`, `<prefix>-normal`). */
    testIdPrefix: string
    fastTestId: string
    /** What names the control for a reader (the Tours tab shows a label; the bar has no room for one). */
    label: string
    /** Its colours on the dark surface it sits on: the root, the selected option's indicator, and the labels. */
    colors: { root: string; indicator: string; label: string }
}) {
    const t = useTranslations('simulator')
    const option = (speed: TourSpeed, testId: string, text: string) => ({
        value: speed,
        label: <span data-testid={testId}>{text}</span>,
    })
    return (
        <SegmentedControl
            size="xs"
            aria-label={label}
            data-testid={testIdPrefix}
            value={value}
            onChange={(next) => onChange(next as TourSpeed)}
            styles={{
                root: { background: colors.root },
                indicator: { background: colors.indicator },
                label: { color: colors.label },
            }}
            data={[
                option('slow', `${testIdPrefix}-slow`, t('tourSpeedSlow')),
                option('normal', `${testIdPrefix}-normal`, t('tourSpeedNormal')),
                option('fast', fastTestId, t('tourSpeedFast')),
            ]}
        />
    )
}

const tourActionStyle = {
    fontSize: 12,
    fontWeight: 600,
    color: '#f8f9fa',
    border: '1px solid #373a40',
    borderRadius: 6,
    padding: '4px 10px',
} as const

/**
 * Router-agnostic Tours tab: the world's SCRIPTED WALKTHROUGHS, beside Snapshots because they are the same
 * idea in two dimensions — a snapshot is world state, a tour is world narrative, and a tour starts by
 * restoring a snapshot.
 *
 * Why it exists: `dist-demo/index.html` is one file you can email to a stakeholder, and until now
 * seeing the product in it meant reading a runbook and clicking fifteen things in the right order.
 * Here they press Start and read.
 *
 * The tab renders only when the app registers at least one tour (@sssb/kit/demo-static/tour/use-tours), so
 * an adopter who registers none never sees it.
 */
export function ToursApp({
    tours,
    activeId,
    speed,
    onSpeedChange,
    showProblems,
    onShowProblemsChange,
    onStart,
}: ToursAppProps) {
    const t = useTranslations('simulator')

    return (
        <Stack gap="md" data-testid="simulator-tours">
            <Stack gap="xs">
                <Text size="sm" fw={700} c="gray.0">
                    {t('toursHeading')}
                </Text>
                <Text size="xs" c="gray.5">
                    {t('toursHint')}
                </Text>
                <Group gap="xs" wrap="nowrap">
                    <Text size="xs" c="gray.2">
                        {t('toursSpeedLabel')}
                    </Text>
                    <TourSpeedControl
                        value={speed}
                        onChange={onSpeedChange}
                        testIdPrefix="tour-speed"
                        fastTestId="tour-fast"
                        label={t('toursSpeedLabel')}
                        colors={{ root: 'rgba(255,255,255,0.06)', indicator: '#373a40', label: '#f8f9fa' }}
                    />
                </Group>
                <Switch
                    label={t('toursProblemsLabel')}
                    description={t('toursProblemsHint')}
                    checked={showProblems}
                    size="xs"
                    styles={{ label: { color: '#f8f9fa' }, description: { color: '#909296' } }}
                    data-testid="tour-problems"
                    onChange={(event) => onShowProblemsChange(event.currentTarget.checked)}
                />
            </Stack>

            <Stack gap="xs" data-testid="tours-list">
                {tours.map((tour) => {
                    const running = activeId === tour.id
                    return (
                        <Group
                            key={tour.id}
                            justify="space-between"
                            wrap="nowrap"
                            align="start"
                            data-testid={`tour-row-${tour.id}`}
                            style={{
                                borderRadius: 8,
                                padding: '6px 10px',
                                border: '1px solid rgba(255,255,255,0.15)',
                            }}
                        >
                            <Stack gap={0} style={{ minWidth: 0 }}>
                                <Text size="sm" fw={600} c="gray.0">
                                    {tour.title}
                                </Text>
                                <Text size="xs" c="gray.5">
                                    {tour.summary}
                                </Text>
                            </Stack>
                            <UnstyledButton
                                data-testid={`tour-start-${tour.id}`}
                                disabled={activeId !== null}
                                onClick={() => onStart(tour.id)}
                                style={{ ...tourActionStyle, flexShrink: 0, opacity: activeId !== null ? 0.6 : 1 }}
                            >
                                {running ? t('toursRunning') : t('toursStart')}
                            </UnstyledButton>
                        </Group>
                    )
                })}
            </Stack>
        </Stack>
    )
}
