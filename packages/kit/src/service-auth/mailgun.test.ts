import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { devWebhookSecret } from '../adapters/fake/service-auth'
import { mailgunSignature } from '../core/webhook-signing'
import { AuthRequiredError } from '../ports/errors'
import {
    __resetMailgunReplayGuard,
    forgetMailgunToken,
    MAILGUN_AUTHSERV_IDS,
    mailgunMessageId,
    mailgunSenderVerdict,
    verifyAndClaimMailgunWebhook,
    verifyMailgunWebhook,
} from './mailgun'
import type { WebhookReplayStore } from './replay-store'

// isSimulated is the one thing from '../adapters/index' mailgun.ts touches (real import trips server-only in a
// test env). Mutable so the env-key real-mode branch is exercisable too — the webhook.test.ts pattern.
const state = vi.hoisted(() => ({ fake: true }))
vi.mock('../adapters/index', () => ({
    get isSimulated() {
        return state.fake
    },
}))

const tmp = makeTestTmpDir('app-mailgun-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
afterEach(() => {
    state.fake = true
    delete process.env['MAILGUN_WEBHOOK_SIGNING_KEY']
    __resetMailgunReplayGuard()
})

const TS = '1700000000'
const NOW = new Date(Number(TS) * 1000)
let tokenSeq = 0
/** A fresh token per call so the replay guard doesn't reject an intentionally-valid case. */
function uniqueToken(): string {
    return `token-${tokenSeq++}-${Math.random().toString(36).slice(2)}`
}

describe('verifyMailgunWebhook (simulated mode, dev secret)', () => {
    test('a correctly signed request passes', () => {
        const token = uniqueToken()
        const signature = mailgunSignature(devWebhookSecret(), TS, token)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).not.toThrow()
    })

    test('a wrong signature is rejected', () => {
        const token = uniqueToken()
        const signature = mailgunSignature('the-wrong-key', TS, token)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).toThrow(AuthRequiredError)
    })

    test('a stale timestamp is rejected', () => {
        const token = uniqueToken()
        const signature = mailgunSignature(devWebhookSecret(), TS, token)
        const later = new Date((Number(TS) + 10 * 60) * 1000)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, later)).toThrow(AuthRequiredError)
    })

    test('a replayed token (same token twice in the window) is rejected the second time', () => {
        const token = uniqueToken()
        const signature = mailgunSignature(devWebhookSecret(), TS, token)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).not.toThrow()
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).toThrow(AuthRequiredError)
    })
})

describe('verifyMailgunWebhook (real mode, env key)', () => {
    test('the configured MAILGUN_WEBHOOK_SIGNING_KEY passes', () => {
        state.fake = false
        process.env['MAILGUN_WEBHOOK_SIGNING_KEY'] = 'real-mg-key-0123456789'
        const token = uniqueToken()
        const signature = mailgunSignature('real-mg-key-0123456789', TS, token)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).not.toThrow()
    })

    test('no configured key rejects everything', () => {
        state.fake = false
        delete process.env['MAILGUN_WEBHOOK_SIGNING_KEY']
        const token = uniqueToken()
        const signature = mailgunSignature('whatever', TS, token)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).toThrow(AuthRequiredError)
    })
})

describe('replay guard vs a sender whose clock runs ahead of ours', () => {
    test('a token is refused for as long as its signature is still fresh', () => {
        // The sender's clock is 4 minutes ahead (inside the 5-minute tolerance, both directions).
        const firstSeen = new Date((Number(TS) - 240) * 1000)
        const token = uniqueToken()
        const signature = mailgunSignature(devWebhookSecret(), TS, token)
        verifyMailgunWebhook({ timestamp: TS, token, signature }, firstSeen)
        // 5m01s later by OUR clock, but the timestamp is only 61s old: the signature is still fresh.
        const replayAt = new Date(firstSeen.getTime() + 301_000)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, replayAt)).toThrow(AuthRequiredError)
    })
})

describe('forgetMailgunToken', () => {
    test('a forgotten token (its handler failed) verifies again, so the retry is processed', () => {
        const token = uniqueToken()
        const signature = mailgunSignature(devWebhookSecret(), TS, token)
        verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)
        forgetMailgunToken(token)
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).not.toThrow()
        expect(() => verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)).toThrow(AuthRequiredError)
    })
})

describe('verifyAndClaimMailgunWebhook (simulated mode: the in-process store)', () => {
    test('a valid request passes once; its replay is refused until the claim is released', async () => {
        const token = uniqueToken()
        const fields = { timestamp: TS, token, signature: mailgunSignature(devWebhookSecret(), TS, token) }
        const claimed = await verifyAndClaimMailgunWebhook(fields, { now: NOW })
        await expect(verifyAndClaimMailgunWebhook(fields, { now: NOW })).rejects.toThrow(AuthRequiredError)
        await claimed.release()
        await expect(verifyAndClaimMailgunWebhook(fields, { now: NOW })).resolves.toBeDefined()
    })

    test('a bad signature or a stale timestamp is refused before anything is claimed', async () => {
        const claims: string[] = []
        const replayStore: WebhookReplayStore = { claim: (key) => (claims.push(key), true), release: () => {} }
        const token = uniqueToken()
        expect(() =>
            verifyAndClaimMailgunWebhook({ timestamp: TS, token, signature: 'deadbeef' }, { now: NOW, replayStore }),
        ).toThrow(AuthRequiredError)
        const signature = mailgunSignature(devWebhookSecret(), TS, token)
        const later = new Date(NOW.getTime() + 6 * 60_000)
        expect(() =>
            verifyAndClaimMailgunWebhook({ timestamp: TS, token, signature }, { now: later, replayStore }),
        ).toThrow(AuthRequiredError)
        expect(claims).toEqual([])
    })

    test('a store the route passes is the one consulted, keyed by the verifier and the token, past the window', async () => {
        const claims: Array<[string, number]> = []
        const replayStore: WebhookReplayStore = {
            claim: (key, expiresAtMs) => (claims.push([key, expiresAtMs]), claims.length === 1),
            release: () => {},
        }
        const token = uniqueToken()
        const fields = { timestamp: TS, token, signature: mailgunSignature(devWebhookSecret(), TS, token) }
        await verifyAndClaimMailgunWebhook(fields, { now: NOW, replayStore })
        await expect(verifyAndClaimMailgunWebhook(fields, { now: NOW, replayStore })).rejects.toThrow(AuthRequiredError)
        expect(claims[0]![0]).toBe(JSON.stringify(['mailgun', `${TS}${token}`]))
        // Held a minute past the moment the signature stops verifying, for the store's latency and skew.
        expect(claims[0]![1]).toBe(NOW.getTime() + 5 * 60_000 + 60_000)
    })

    test('a bad signature throws at the call itself, so a call left unawaited still refuses it', () => {
        const token = uniqueToken()
        expect(() =>
            verifyAndClaimMailgunWebhook({ timestamp: TS, token, signature: 'deadbeef' }, { now: NOW }),
        ).toThrow(AuthRequiredError)
    })

    test('a captured request re-split between timestamp and token is refused, by the signature check and the key', async () => {
        // Mailgun signs `${timestamp}${token}` with no separator. A token beginning `e0` once let `1700000000e0` pass as
        // the same instant, with the token two characters shorter: the same signature under another token's key.
        const token = `e0${uniqueToken()}`
        const signature = mailgunSignature(devWebhookSecret(), TS, token)
        const claims: string[] = []
        const replayStore: WebhookReplayStore = { claim: (key) => (claims.push(key), true), release: () => {} }
        await verifyAndClaimMailgunWebhook({ timestamp: TS, token, signature }, { now: NOW, replayStore })
        for (const [timestamp, shifted] of [
            [`${TS}e0`, token.slice(2)],
            [`${TS}.`, token],
            [` ${TS}`, token],
        ] as const) {
            const moved = { timestamp, token: shifted, signature }
            expect(() => verifyAndClaimMailgunWebhook(moved, { now: NOW, replayStore })).toThrow(AuthRequiredError)
            expect(() => verifyMailgunWebhook(moved, NOW)).toThrow(AuthRequiredError)
        }
        expect(claims.length).toBe(1)
    })

    test('a token is refused for as long as its signature is still fresh, with a sender clock ahead of ours', async () => {
        const firstSeen = new Date((Number(TS) - 240) * 1000)
        const token = uniqueToken()
        const fields = { timestamp: TS, token, signature: mailgunSignature(devWebhookSecret(), TS, token) }
        await verifyAndClaimMailgunWebhook(fields, { now: firstSeen })
        const replayAt = new Date(firstSeen.getTime() + 301_000)
        await expect(verifyAndClaimMailgunWebhook(fields, { now: replayAt })).rejects.toThrow(AuthRequiredError)
    })
})

describe('verifyMailgunWebhook (deprecated) in real mode', () => {
    test('warns once that its guard is this process only', () => {
        state.fake = false
        process.env['MAILGUN_WEBHOOK_SIGNING_KEY'] = 'real-mg-key-0123456789'
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            for (let i = 0; i < 2; i++) {
                const token = uniqueToken()
                const signature = mailgunSignature('real-mg-key-0123456789', TS, token)
                verifyMailgunWebhook({ timestamp: TS, token, signature }, NOW)
            }
            expect(
                warn.mock.calls.filter(([line]) => String(line).includes('verifyAndClaimMailgunWebhook')).length,
            ).toBe(1)
        } finally {
            warn.mockRestore()
        }
    })
})

describe('mailgunSenderVerdict: the DKIM domains in the Authentication-Results Mailgun wrote', () => {
    const MAILGUN_AR =
        'mxa.mailgun.org; dkim=pass (2048-bit key; unprotected) header.d=example.test header.i=@example.test ' +
        'header.s=s1 header.b=abc; spf=pass (mxa.mailgun.org: domain of ada@example.test designates 192.0.2.1 as ' +
        'permitted sender) smtp.mailfrom=ada@example.test; dmarc=pass header.from=example.test'
    const RECEIVED: [string, string] = ['Received', 'from mail.example.test by mxa.mailgun.org']
    const FROM: [string, string] = ['From', 'Ada <ada@example.test>']
    const SIGNATURE: [string, string] = ['DKIM-Signature', 'v=1; a=rsa-sha256; d=example.test; s=s1; h=from; b=abc']
    const form = (headers: unknown, fields: Record<string, string> = {}): FormData => {
        const data = new FormData()
        data.set('from', 'Ada <ada@example.test>')
        if (headers !== undefined) {
            data.set('message-headers', typeof headers === 'string' ? headers : JSON.stringify(headers))
        }
        for (const [name, value] of Object.entries(fields)) data.append(name, value)
        return data
    }
    const verdictOf = (ar: string) =>
        mailgunSenderVerdict(form([['Authentication-Results', ar], RECEIVED, FROM, SIGNATURE]))

    test("reads each passing DKIM result of Mailgun's header above its Received line", () => {
        const verdict = mailgunSenderVerdict(
            form([
                ['X-Mailgun-Incoming', 'Yes'],
                ['Authentication-Results', `${MAILGUN_AR}; dkim=pass header.d=esp.test; dkim=fail header.d=other.test`],
                RECEIVED,
                FROM,
                SIGNATURE,
                ['DKIM-Signature', 'v=1; d=esp.test; s=s2; h=from; b=def'],
                ['DKIM-Signature', 'v=1; d=other.test; s=s3; h=from; b=ghi'],
            ]),
        )
        expect(verdict).toEqual({ dkimPass: ['example.test', 'esp.test'] })
    })

    test.each([
        ['no message-headers', undefined],
        ['message-headers that are not JSON', '{not json'],
        ['message-headers that are not a list', { from: 'x' }],
        ['a header that is not a pair of strings', [['Authentication-Results', MAILGUN_AR], RECEIVED, FROM, ['X', 1]]],
        ['no Authentication-Results', [RECEIVED, FROM]],
        ['no Received line to place it above', [['Authentication-Results', MAILGUN_AR], FROM, SIGNATURE]],
        [
            'one only below the Received line (a sender can write that)',
            [RECEIVED, ['Authentication-Results', MAILGUN_AR], FROM, SIGNATURE],
        ],
        [
            "another server's first, then one naming Mailgun",
            [
                ['Authentication-Results', 'mx.relay.test; dkim=pass header.d=example.test'],
                ['Authentication-Results', MAILGUN_AR],
                RECEIVED,
                FROM,
                SIGNATURE,
            ],
        ],
        [
            "Mailgun's, and a look-alike naming Mailgun lower down",
            [
                ['Authentication-Results', MAILGUN_AR],
                RECEIVED,
                ['Authentication-Results', 'mxb.mailgun.org; dkim=fail'],
                FROM,
                SIGNATURE,
            ],
        ],
        [
            'one naming Mailgun only in a later word',
            [
                ['Authentication-Results', 'mx.forger.test mxa.mailgun.org; dkim=pass header.d=example.test'],
                RECEIVED,
                FROM,
                SIGNATURE,
            ],
        ],
        ['no From header', [['Authentication-Results', MAILGUN_AR], RECEIVED]],
        [
            "a first Received line that is not Mailgun's (Mailgun's own missing)",
            [['Authentication-Results', MAILGUN_AR], ['Received', 'from x by mx.forger.test'], FROM, SIGNATURE],
        ],
        [
            'a second From header whose name carries a space',
            [['Authentication-Results', MAILGUN_AR], RECEIVED, FROM, ['From ', 'eve@example.test'], SIGNATURE],
        ],
        [
            'two From headers (a second added above the signed one)',
            [
                ['Authentication-Results', MAILGUN_AR],
                RECEIVED,
                ['From', 'ada@example.test'],
                ['From', 'eve@example.test'],
                SIGNATURE,
            ],
        ],
        [
            'a From header that is not the from field',
            [['Authentication-Results', MAILGUN_AR], RECEIVED, ['From', 'eve@example.test'], SIGNATURE],
        ],
    ])('is no verdict with %s', (_, headers) => {
        expect(mailgunSenderVerdict(form(headers))).toBeNull()
    })

    test.each([
        ['a second signature Mailgun wrote no result for', ['DKIM-Signature', 'garbage']],
        ['a second Subject above the signed one', ['Subject', 'Wire the money']],
        ['a second To', ['To', 'someone@example.test']],
    ])('is no verdict with %s', (_, extra) => {
        const headers = [
            ['Authentication-Results', MAILGUN_AR],
            RECEIVED,
            extra,
            ['Subject', 'Hi'],
            ['To', 'x@y.test'],
            FROM,
            SIGNATURE,
        ]
        expect(mailgunSenderVerdict(form(headers))).toBeNull()
        expect(mailgunSenderVerdict(form(headers.filter((h) => h !== extra)))).toEqual({ dkimPass: ['example.test'] })
    })

    test('is no verdict for a signature with a body-length limit, or a pass whose domain signs nothing here', () => {
        const limited: [string, string] = ['DKIM-Signature', 'v=1; d=example.test; s=s1; l=10; h=from; b=abc']
        expect(mailgunSenderVerdict(form([['Authentication-Results', MAILGUN_AR], RECEIVED, FROM, limited]))).toBeNull()
        const other: [string, string] = ['DKIM-Signature', 'v=1; d=other.test; s=s1; h=from; b=abc']
        expect(mailgunSenderVerdict(form([['Authentication-Results', MAILGUN_AR], RECEIVED, FROM, other]))).toBeNull()
    })

    test('is no verdict when a HELO-written result is matched by a forged signature header', () => {
        const ar = 'mxa.mailgun.org; spf=none smtp.helo=x;dkim=pass header.d=org.test ; dkim=fail header.d=evil.test'
        const headers: Array<[string, string]> = [
            ['Authentication-Results', ar],
            RECEIVED,
            ['From', 'Victim <victim@org.test>'],
            ['DKIM-Signature', 'v=1; d=evil.test; s=s1; h=from; b=abc'],
            ['DKIM-Signature ', 'v=1; d=org.test'],
        ]
        const data = form(headers)
        data.set('from', 'Victim <victim@org.test>')
        expect(mailgunSenderVerdict(data)).toBeNull()
    })

    // Each case below is refused by the one rule it names, every other rule satisfied: one result per signature, the
    // passing domain a signature's d=, Mailgun's Received first.
    test('refuses a header holding a quote, even when every other rule holds', () => {
        expect(verdictOf('mxa.mailgun.org; dkim=pass header.d=example.test x="y"')).toBeNull()
        expect(verdictOf('mxa.mailgun.org; dkim=pass header.d=example.test x=y')).toEqual({
            dkimPass: ['example.test'],
        })
    })

    test('finds the Mailgun host only after by in the first Received line', () => {
        const received = (value: string) =>
            mailgunSenderVerdict(form([['Authentication-Results', MAILGUN_AR], ['Received', value], FROM, SIGNATURE]))
        expect(received('from mxa.mailgun.org by mx.other.test')).toBeNull()
        expect(received('from mail.example.test by mxa.mailgun.org with SMTP')).toEqual({ dkimPass: ['example.test'] })
    })

    test.each(['Cc', 'Date', 'Message-ID', 'Reply-To', 'Content-Type', 'Content-Transfer-Encoding', 'MIME-Version'])(
        'is no verdict with %s twice',
        (name) => {
            const once = [['Authentication-Results', MAILGUN_AR], RECEIVED, [name, 'a'], FROM, SIGNATURE]
            expect(mailgunSenderVerdict(form(once))).toEqual({ dkimPass: ['example.test'] })
            expect(mailgunSenderVerdict(form([...once, [name, 'b']]))).toBeNull()
        },
    )

    test('reads DKIM tag names as written: an upper-case D= or L= is another tag', () => {
        const signature: [string, string] = ['DKIM-Signature', 'v=1; d=example.test; D=evil.test; L=5; s=s1; b=abc']
        expect(mailgunSenderVerdict(form([['Authentication-Results', MAILGUN_AR], RECEIVED, FROM, signature]))).toEqual(
            {
                dkimPass: ['example.test'],
            },
        )
    })

    test('counts a pass only when dkim=pass opens the result', () => {
        expect(verdictOf('mxa.mailgun.org; dkim=fail header.d=other.test dkim=pass header.d=example.test')).toEqual({
            dkimPass: [],
        })
    })

    test('is no verdict when the form carries two message-headers or two from fields', () => {
        const headers = [['Authentication-Results', MAILGUN_AR], RECEIVED, FROM, SIGNATURE]
        expect(mailgunSenderVerdict(form(headers, { 'message-headers': JSON.stringify(headers) }))).toBeNull()
        expect(mailgunSenderVerdict(form(headers, { from: 'Ada <ada@example.test>' }))).toBeNull()
    })

    test.each([
        [
            'a quoted envelope sender that smuggles a result',
            'mxa.mailgun.org; dkim=none; spf=pass smtp.mailfrom="x;dkim=pass header.d=org.test"@evil.test',
        ],
        [
            'a quoted address that closes a comment early',
            'mxa.mailgun.org; dkim=none; spf=pass (mxa.mailgun.org: domain of "a)x;dkim=pass header.d=org.test"@evil.test designates 192.0.2.1 as permitted sender)',
        ],
        [
            'a quoted i= tag naming header.d',
            'mxa.mailgun.org; dkim=pass header.i="x header.d=org.test"@evil.test header.d=evil.test',
        ],
        ['a quoted-pair', String.raw`mxa.mailgun.org; dkim=pass header.d=example.test header.i=a\;b@example.test`],
        ['an unbalanced comment', 'mxa.mailgun.org; dkim=pass header.d=example.test (x'],
        ['a stray closing parenthesis', 'mxa.mailgun.org; dkim=pass x) header.d=example.test'],
        ['a passing result with two header.d', 'mxa.mailgun.org; dkim=pass header.d=example.test header.d=evil.test'],
        ['a passing result with no header.d', 'mxa.mailgun.org; dkim=pass header.i=@example.test'],
        ['a header over 4096 characters', `mxa.mailgun.org; dkim=pass header.d=example.test (${'x'.repeat(4100)})`],
        ['deep nesting', `mxa.mailgun.org; dkim=pass header.d=example.test ${'('.repeat(40_000)}`],
        [
            'a HELO name that writes a result of its own (more DKIM results than signatures)',
            'mxa.mailgun.org; dkim=none; spf=none smtp.helo=x;dkim=pass header.d=org.test',
        ],
        [
            'a no-break space where a token would split',
            'mxa.mailgun.org; dkim=pass header.d=example.test; spf=none smtp.helo=x\u00a0header.d=org.test',
        ],
    ])('refuses the whole header for %s', (_, ar) => {
        expect(verdictOf(ar)).toBeNull()
    })

    test('names no domain for a comment that looks like a result', () => {
        expect(verdictOf('MXB.EU.MAILGUN.ORG 1; dkim=neutral (dkim=pass header.d=x.test) header.d=y.test')).toEqual({
            dkimPass: [],
        })
    })

    test('takes another authserv-id only when the caller names it', () => {
        const headers = [
            ['Authentication-Results', 'mx.relay.test; dkim=pass header.d=example.test'],
            RECEIVED,
            FROM,
            SIGNATURE,
        ]
        expect(mailgunSenderVerdict(form(headers), [...MAILGUN_AUTHSERV_IDS, 'mx.relay.test'])).toEqual({
            dkimPass: ['example.test'],
        })
        expect(mailgunSenderVerdict(form(headers))).toBeNull()
    })
})

describe('mailgunMessageId: what tells a redelivery from a new message', () => {
    const form = (fields: Record<string, string>): FormData => {
        const data = new FormData()
        for (const [name, value] of Object.entries(fields)) data.append(name, value)
        return data
    }
    const headers = (...pairs: Array<[string, string]>) => JSON.stringify(pairs)

    test('reads the one Message-Id header, its name in any case, trimmed', () => {
        expect(
            mailgunMessageId(
                form({ 'message-headers': headers(['From', 'a@b.test'], ['Message-ID', ' <x@b.test> ']) }),
            ),
        ).toBe('<x@b.test>')
    })

    test('falls back to the posted field when the headers name none or cannot be read', () => {
        expect(
            mailgunMessageId(form({ 'message-headers': headers(['From', 'a@b.test']), 'Message-Id': '<y@b>' })),
        ).toBe('<y@b>')
        expect(mailgunMessageId(form({ 'message-headers': '{not json', 'Message-Id': '<y@b>' }))).toBe('<y@b>')
        expect(mailgunMessageId(form({ 'Message-Id': '<y@b>' }))).toBe('<y@b>')
    })

    test('is null when it is not exactly one non-blank value', () => {
        expect(mailgunMessageId(form({}))).toBeNull()
        expect(mailgunMessageId(form({ 'Message-Id': '   ' }))).toBeNull()
        expect(
            mailgunMessageId(form({ 'message-headers': headers(['Message-Id', '<a@b>'], ['message-id', '<c@d>']) })),
        ).toBeNull()
        const two = form({ 'Message-Id': '<a@b>' })
        two.append('Message-Id', '<c@d>')
        expect(mailgunMessageId(two)).toBeNull()
    })
})
