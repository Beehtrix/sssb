'use client'

import { Box, Group, Stack, Text, UnstyledButton } from '@mantine/core'
import type { ReactNode } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { useState } from 'react'
import type { LlmUnavailableReason } from '../../ports/errors'
import type { LlmTurn } from '../../ports/llm'
import { chipStyle } from './people-app'
import { formatWhen } from './format-when'
import { useDisplayTimeZone } from '../time-zone'

/**
 * What answered one call, as the tab shows it (local shape, decoupled from the fake adapter's `LlmAnswer`, the
 * hooks-app precedent): a fixture entry, or the error that none did.
 */
export type LlmAnswerRow =
    | {
          file: string
          entry: string
          match: 'request' | 'default'
          failure: LlmUnavailableReason | null
          turns: LlmTurn[]
      }
    | { file: string | null; error: string }

/** One call the fake adapter caught, newest first. `answer` is null while its lookup runs (or for an older catch). */
export interface LlmCallRow {
    id: string
    at: string
    purpose: string
    call: 'complete' | 'stream' | 'tool-loop' | null
    /** The request's last user message. */
    question: string | null
    answer: LlmAnswerRow | null
    /**
     * No answer yet, and one may still come: the call was caught moments ago. False for a catch that will never be
     * answered (one from before answers were recorded, one a snapshot took between the two writes, one whose second
     * write failed), which the tab says rather than "looking up" for ever.
     */
    pending: boolean
}

/** One entry of a fixture file. */
export interface LlmFixtureEntryRow {
    name: string
    note: string | null
    match: 'request' | 'default'
    question: string | null
    turns: LlmTurn[]
    failure: LlmUnavailableReason | null
}

/** One fixture file (`fixtures/llm/<purpose>.json`), or the reason it cannot be replayed from. */
export interface LlmFixtureRow {
    purpose: string
    file: string
    entries: LlmFixtureEntryRow[]
    error: string | null
}

export interface LlmAppProps {
    calls: LlmCallRow[]
    fixtures: LlmFixtureRow[]
    /** The app's re-record command (`pnpm llm:record`), or null where the app has no `llm:record` script. */
    recordCommand: string | null
}

const sectionStyle = {
    border: '1px solid rgba(255,255,255,0.18)',
    borderRadius: 8,
    padding: 10,
} as const

const rowStyle = { border: '1px solid rgba(255,255,255,0.12)', borderRadius: 6 } as const

/** A name, path or command inside a sentence, legible on the panel's dark ground (Mantine's `Code` is light). */
const codeStyle = {
    fontFamily: 'monospace',
    color: '#f8f9fa',
    background: 'rgba(255,255,255,0.1)',
    borderRadius: 4,
    padding: '0 3px',
    wordBreak: 'break-all',
} as const
const code = (chunks: ReactNode) => <span style={codeStyle}>{chunks}</span>

const monoStyle = { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'monospace', margin: 0 } as const

/** A tab's testid segment: the name as written, with anything but letters, digits, `-` and `_` made a `-`. */
const testIdPart = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, '-')

/** The recorded turns, one block at a time: a text block's words, a `tool_use`'s tool and the input it sends. */
function Turns({ turns, testId }: { turns: LlmTurn[]; testId: string }) {
    const t = useTranslations('simulator')
    const callsTools = turns.some((turn) => turn.content.some((block) => block.type === 'tool_use'))
    if (turns.length === 0) {
        return (
            <Text size="xs" c="gray.5" data-testid={`${testId}-no-turns`}>
                {t('llmNoTurns')}
            </Text>
        )
    }
    return (
        <Stack gap={4} data-testid={testId}>
            {turns.map((turn, index) => (
                <Box key={index} data-testid={`${testId}-turn`}>
                    <Text size="xs" fw={700} c="gray.3">
                        {t('llmTurn', { n: index + 1, role: turn.role })}
                    </Text>
                    {turn.content.map((block, blockIndex) => {
                        if (block.type === 'text') {
                            return (
                                <Text key={blockIndex} size="xs" c="gray.4" component="pre" style={monoStyle}>
                                    {block.text}
                                </Text>
                            )
                        }
                        if (block.type === 'tool_use') {
                            return (
                                <Box key={blockIndex} data-testid={`${testId}-tool-use`}>
                                    <Text size="xs" c="grape.3">
                                        {t('llmToolUse', { name: block.name })}
                                    </Text>
                                    <Text size="xs" c="gray.4" component="pre" style={monoStyle}>
                                        {JSON.stringify(block.input ?? {}, null, 2)}
                                    </Text>
                                </Box>
                            )
                        }
                        return (
                            <Text key={blockIndex} size="xs" c="gray.4" component="pre" style={monoStyle}>
                                {block.content}
                            </Text>
                        )
                    })}
                </Box>
            ))}
            {callsTools ? (
                <Text size="xs" c="gray.5" fs="italic">
                    {t('llmToolResultsLive')}
                </Text>
            ) : null}
        </Stack>
    )
}

function Answer({ call, testId }: { call: LlmCallRow; testId: string }) {
    const t = useTranslations('simulator')
    const answer = call.answer
    if (!answer) {
        const pending = call.pending
        return (
            <Text size="xs" c="gray.5" data-testid={`${testId}-${pending ? 'pending' : 'unknown'}`}>
                {t(pending ? 'llmAnswerPending' : 'llmAnswerUnknown')}
            </Text>
        )
    }
    if ('error' in answer) {
        return (
            <Stack gap={2} data-testid={`${testId}-error`}>
                <Text size="xs" fw={700} c="red.4">
                    {t('llmNoAnswer')}
                </Text>
                <Text size="xs" c="red.3" component="pre" style={monoStyle}>
                    {answer.error}
                </Text>
            </Stack>
        )
    }
    return (
        <Stack gap={4} data-testid={testId}>
            <Text size="xs" c="gray.3" data-testid={`${testId}-entry`}>
                {t.rich(answer.match === 'default' ? 'llmAnsweredByDefault' : 'llmAnsweredByRequest', {
                    entry: answer.entry || t('llmUnnamedAnswer'),
                    file: answer.file,
                    code,
                })}
            </Text>
            {answer.failure ? (
                <Text size="xs" c="yellow.4" data-testid={`${testId}-failure`}>
                    {t('llmFailure', { reason: answer.failure })}
                </Text>
            ) : null}
            <Turns turns={answer.turns} testId={`${testId}-turns`} />
        </Stack>
    )
}

function Calls({ calls }: { calls: LlmCallRow[] }) {
    const t = useTranslations('simulator')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    // Undefined until the person opens or closes one: until then the newest call is open, so the tab answers "which
    // fixture answered that?" without a click.
    const [openId, setOpenId] = useState<string | null | undefined>(undefined)
    const shownOpen = openId === undefined ? (calls[0]?.id ?? null) : openId

    return (
        <Box style={sectionStyle} data-testid="simulator-llm-calls">
            <Text size="xs" fw={700} c="gray.0" mb={6}>
                {t('llmCallsTitle')}
            </Text>
            {calls.length === 0 ? (
                <Text size="xs" c="gray.5" data-testid="simulator-llm-calls-empty">
                    {t('llmCallsEmpty')}
                </Text>
            ) : (
                <Stack gap={6}>
                    {calls.map((call) => {
                        const open = call.id === shownOpen
                        const testId = `simulator-llm-call-${testIdPart(call.id)}`
                        return (
                            <Box key={call.id} data-testid={testId} style={rowStyle}>
                                <UnstyledButton
                                    data-testid={`${testId}-toggle`}
                                    aria-expanded={open}
                                    onClick={() => setOpenId(open ? null : call.id)}
                                    style={{ display: 'block', width: '100%', padding: '6px 8px' }}
                                >
                                    <Group justify="space-between" wrap="nowrap" gap="xs" align="start">
                                        <Stack gap={2} style={{ minWidth: 0 }}>
                                            <Text size="sm" fw={600} c="gray.0" truncate>
                                                {call.purpose}
                                            </Text>
                                            {call.question ? (
                                                <Text size="xs" c="gray.4" truncate>
                                                    {call.question}
                                                </Text>
                                            ) : null}
                                        </Stack>
                                        <Stack gap={2} align="end" style={{ flexShrink: 0 }}>
                                            {call.call ? (
                                                <Text size="xs" fw={700} c="grape.3" style={chipStyle}>
                                                    {t('llmCallKind', { kind: call.call })}
                                                </Text>
                                            ) : null}
                                            <Text size="xs" c="gray.5" style={{ whiteSpace: 'nowrap' }}>
                                                {formatWhen(call.at, locale, timeZone)}
                                            </Text>
                                        </Stack>
                                    </Group>
                                </UnstyledButton>
                                {open ? (
                                    <Box px={8} pb="xs">
                                        <Answer call={call} testId={`${testId}-answer`} />
                                    </Box>
                                ) : null}
                            </Box>
                        )
                    })}
                </Stack>
            )}
        </Box>
    )
}

function Fixtures({ fixtures, lastAnswer }: { fixtures: LlmFixtureRow[]; lastAnswer: LlmAnswerRow | null }) {
    const t = useTranslations('simulator')
    const [openKey, setOpenKey] = useState<string | null>(null)
    // The entry that answered the newest call, marked where it is listed.
    const answered = lastAnswer && !('error' in lastAnswer) ? lastAnswer : null

    return (
        <Box style={sectionStyle} data-testid="simulator-llm-fixtures">
            <Text size="xs" fw={700} c="gray.0" mb={6}>
                {t('llmFixturesTitle')}
            </Text>
            {fixtures.length === 0 ? (
                <Text size="xs" c="gray.5" data-testid="simulator-llm-fixtures-empty">
                    {t('llmFixturesEmpty')}
                </Text>
            ) : (
                <Stack gap={6}>
                    {fixtures.map((fixture) => (
                        <Box
                            key={fixture.purpose}
                            data-testid={`simulator-llm-fixture-${fixture.purpose}`}
                            style={{ ...rowStyle, padding: '6px 8px' }}
                        >
                            <Text size="sm" fw={600} c="gray.0">
                                {fixture.purpose}
                            </Text>
                            <Text size="xs" c="gray.5" style={{ wordBreak: 'break-all' }}>
                                {fixture.file}
                            </Text>
                            {fixture.error ? (
                                <Text
                                    size="xs"
                                    c="red.4"
                                    data-testid={`simulator-llm-fixture-${fixture.purpose}-error`}
                                >
                                    {t('llmFixtureError', { error: fixture.error })}
                                </Text>
                            ) : null}
                            <Stack gap={4} mt={4}>
                                {fixture.entries.map((entry, index) => {
                                    const key = `${fixture.purpose}/${index}`
                                    const open = key === openKey
                                    const testId = `simulator-llm-entry-${fixture.purpose}-${index}`
                                    const answeredLast =
                                        answered !== null &&
                                        answered.file === fixture.file &&
                                        answered.entry === entry.name &&
                                        answered.match === entry.match
                                    return (
                                        <Box key={key} data-testid={testId} style={rowStyle}>
                                            <UnstyledButton
                                                data-testid={`${testId}-toggle`}
                                                aria-expanded={open}
                                                onClick={() => setOpenKey(open ? null : key)}
                                                style={{ display: 'block', width: '100%', padding: '4px 8px' }}
                                            >
                                                <Group justify="space-between" wrap="nowrap" gap="xs" align="start">
                                                    <Stack gap={2} style={{ minWidth: 0 }}>
                                                        <Text size="xs" fw={600} c="gray.0" truncate>
                                                            {entry.name || t('llmUnnamedEntry', { n: index + 1 })}
                                                        </Text>
                                                        <Text size="xs" c="gray.4" truncate>
                                                            {entry.question
                                                                ? t('llmEntryQuestion', { question: entry.question })
                                                                : t('llmEntryDefault')}
                                                        </Text>
                                                    </Stack>
                                                    <Stack gap={2} align="end" style={{ flexShrink: 0 }}>
                                                        {answeredLast ? (
                                                            <Text
                                                                size="xs"
                                                                fw={700}
                                                                c="teal.4"
                                                                style={chipStyle}
                                                                data-testid={`${testId}-answered-last`}
                                                            >
                                                                {t('llmAnsweredLast')}
                                                            </Text>
                                                        ) : null}
                                                        <Text size="xs" c="gray.5" style={{ whiteSpace: 'nowrap' }}>
                                                            {t('llmTurnCount', { count: entry.turns.length })}
                                                        </Text>
                                                    </Stack>
                                                </Group>
                                            </UnstyledButton>
                                            {open ? (
                                                <Box px={8} pb="xs">
                                                    {entry.failure ? (
                                                        <Text size="xs" c="yellow.4">
                                                            {t('llmFailure', { reason: entry.failure })}
                                                        </Text>
                                                    ) : null}
                                                    {entry.note ? (
                                                        <Text size="xs" c="gray.5" fs="italic">
                                                            {entry.note}
                                                        </Text>
                                                    ) : null}
                                                    <Turns turns={entry.turns} testId={`${testId}-turns`} />
                                                </Box>
                                            ) : null}
                                        </Box>
                                    )
                                })}
                            </Stack>
                        </Box>
                    ))}
                </Stack>
            )}
        </Box>
    )
}

/**
 * Router-agnostic Simulator LLM tab (safeinsights/sssb#116): which recorded fixture answered each of the assistant's
 * recent calls (the file, the entry, matched by its request or the purpose's default, and the turns it replayed, a
 * `tool_use` with the tool it asks for), every fixture the app replays from, and the command that re-records them. Fed
 * by the fake llm adapter's catch store and fixture directory, through the kit's server host; display only. The static
 * demo has no twin: its assistant replays fixtures the app imports into its own bundle, with no catch store and no
 * fixture directory to read, and no command to run from a browser.
 */
export function LlmApp({ calls, fixtures, recordCommand }: LlmAppProps) {
    const t = useTranslations('simulator')

    return (
        <Stack gap="sm" data-testid="simulator-llm">
            <Box style={sectionStyle} data-testid="simulator-llm-record">
                <Text size="xs" fw={700} c="gray.0" mb={6}>
                    {t('llmRecordTitle')}
                </Text>
                <Text size="xs" c="gray.4" data-testid="simulator-llm-record-command">
                    {recordCommand
                        ? t.rich('llmRecordCommand', {
                              command: recordCommand,
                              code,
                          })
                        : t.rich('llmRecordNone', { code })}
                </Text>
            </Box>
            <Calls calls={calls} />
            <Fixtures fixtures={fixtures} lastAnswer={calls[0]?.answer ?? null} />
        </Stack>
    )
}
