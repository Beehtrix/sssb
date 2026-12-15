import { describe, expect, it } from 'vitest'
import {
    formatInboundRecipient,
    isSenderAuthenticated,
    normalizeEmailAddress,
    normalizeInboundBody,
    parseInboundRecipient,
    simulatedSenderVerdict,
} from './inbound-email'

describe('normalizeEmailAddress', () => {
    it('extracts the addr-spec from a decorated address and lowercases it', () => {
        expect(normalizeEmailAddress('"Ada Keeper" <Ada.Keeper@Example.Test>')).toBe('ada.keeper@example.test')
        expect(normalizeEmailAddress('Sam <sam@x.test>')).toBe('sam@x.test')
    })

    it('ignores a quoted display name, so it cannot supply the address', () => {
        expect(normalizeEmailAddress('"<victim@org.test>" <attacker@evil.test>')).toBe('attacker@evil.test')
        expect(normalizeEmailAddress('"Ada \\"<victim@org.test>\\"" <ada@x.test>')).toBe('ada@x.test')
    })

    it('fails closed on an address it cannot read one way only', () => {
        // A comment after the address, two addresses, and text after the brackets: each names a second address.
        expect(normalizeEmailAddress('Mallory <attacker@evil.test> (<victim@org.test>)')).toBe('')
        expect(normalizeEmailAddress('<attacker@evil.test>, <victim@org.test>')).toBe('')
        expect(normalizeEmailAddress('<victim@org.test> <attacker@evil.test>')).toBe('')
        expect(normalizeEmailAddress('x<victim@org.test>y@evil.test')).toBe('')
        expect(normalizeEmailAddress('Ada <ada@x.test')).toBe('')
        expect(normalizeEmailAddress('ada@x.test>')).toBe('')
    })

    it('passes a bare address through, trimmed and lowercased', () => {
        expect(normalizeEmailAddress('  Foo@Bar.TEST ')).toBe('foo@bar.test')
    })

    it('returns empty for anything without a single usable addr-spec', () => {
        expect(normalizeEmailAddress('not an email')).toBe('')
        expect(normalizeEmailAddress('a@b@c')).toBe('')
        expect(normalizeEmailAddress('@nope')).toBe('')
        expect(normalizeEmailAddress('nope@')).toBe('')
    })
})

describe('parseInboundRecipient', () => {
    it('parses <tenant-slug>.<org-slug>+<handler>@domain', () => {
        expect(parseInboundRecipient('harbor.depot+support@mg.example.com')).toEqual({
            tenantSlug: 'harbor',
            orgSlug: 'depot',
            handler: 'support',
        })
    })

    it('parses the single-tenant shape <org-slug>+<handler>@domain with no tenant', () => {
        expect(parseInboundRecipient('depot+support@mg.example.com')).toEqual({
            tenantSlug: null,
            orgSlug: 'depot',
            handler: 'support',
        })
    })

    it('is case-insensitive and strips a display name', () => {
        expect(parseInboundRecipient('"Team" <Harbor.Depot+Support@MG.Example.COM>')).toEqual({
            tenantSlug: 'harbor',
            orgSlug: 'depot',
            handler: 'support',
        })
    })

    it('accepts hyphenated slugs in every part', () => {
        expect(parseInboundRecipient('lake-side.wharf-two+email-to-ticket@x.test')).toEqual({
            tenantSlug: 'lake-side',
            orgSlug: 'wharf-two',
            handler: 'email-to-ticket',
        })
    })

    it('returns null without a plus tag', () => {
        expect(parseInboundRecipient('depot@mg.example.com')).toBeNull()
        expect(parseInboundRecipient('harbor.depot@mg.example.com')).toBeNull()
    })

    it('returns null for an empty part', () => {
        expect(parseInboundRecipient('+support@x.test')).toBeNull()
        expect(parseInboundRecipient('depot+@x.test')).toBeNull()
        expect(parseInboundRecipient('.depot+support@x.test')).toBeNull()
        expect(parseInboundRecipient('harbor.+support@x.test')).toBeNull()
    })

    it('returns null for a non-slug part', () => {
        expect(parseInboundRecipient('depot+sup_port@x.test')).toBeNull()
        expect(parseInboundRecipient('-depot+support@x.test')).toBeNull()
        expect(parseInboundRecipient('har_bor.depot+support@x.test')).toBeNull()
    })

    it('returns null for more than one dot before the plus, rather than guessing which is the tenant', () => {
        expect(parseInboundRecipient('a.harbor.depot+support@x.test')).toBeNull()
        expect(parseInboundRecipient('harbor..depot+support@x.test')).toBeNull()
    })

    it('returns null for a dot in the handler', () => {
        expect(parseInboundRecipient('harbor.depot+sup.port@x.test')).toBeNull()
    })

    it('returns null for a non-address', () => {
        expect(parseInboundRecipient('garbage')).toBeNull()
    })

    it('round-trips with formatInboundRecipient, the tenant-qualified shape and the single-tenant one', () => {
        const address = formatInboundRecipient({
            tenantSlug: 'harbor',
            orgSlug: 'depot',
            handler: 'support',
            domain: 'mg.example.com',
        })
        expect(address).toBe('harbor.depot+support@mg.example.com')
        expect(parseInboundRecipient(address)).toEqual({ tenantSlug: 'harbor', orgSlug: 'depot', handler: 'support' })
        const single = formatInboundRecipient({
            tenantSlug: null,
            orgSlug: 'depot',
            handler: 'support',
            domain: 'mg.example.com',
        })
        expect(single).toBe('depot+support@mg.example.com')
        expect(parseInboundRecipient(single)).toEqual({ tenantSlug: null, orgSlug: 'depot', handler: 'support' })
    })
})

describe('normalizeInboundBody', () => {
    it('keeps a body with no reply chain, trimmed', () => {
        expect(normalizeInboundBody('  Buy milk.\n')).toBe('Buy milk.')
    })

    it('strips a Gmail/Apple-style quoted reply', () => {
        const body = [
            'Please add this to the ticket.',
            '',
            'On Tue, Jul 22, 2026 at 3:04 PM Ada Keeper <ada@x.test> wrote:',
            '> the previous message',
            '> more quoted text',
        ].join('\n')
        expect(normalizeInboundBody(body)).toBe('Please add this to the ticket.')
    })

    it('strips an Outlook "Original Message" separator', () => {
        const body = ['New thought.', '', '-----Original Message-----', 'From: someone', 'old stuff'].join('\n')
        expect(normalizeInboundBody(body)).toBe('New thought.')
    })

    it('normalizes CRLF before stripping', () => {
        const body = 'Top reply.\r\n\r\nOn Mon wrote:\r\n> quoted'
        expect(normalizeInboundBody(body)).toBe('Top reply.')
    })

    it('keeps the original when stripping would leave nothing', () => {
        // Body that is entirely a quote below an immediate marker — do not lose everything.
        const body = 'On Mon, someone wrote:\n> only quoted content'
        expect(normalizeInboundBody(body)).toBe(body.trim())
    })
})

it('a long run of escaped quotes that never closes is read in linear time', () => {
    const hostile = `"${'\\"'.repeat(200_000)}`
    const started = performance.now()
    expect(normalizeEmailAddress(hostile)).toBe('')
    expect(normalizeEmailAddress(`${'"'.repeat(200_001)} <ada@x.test>`)).toBe('ada@x.test')
    expect(performance.now() - started).toBeLessThan(1000)
})

describe('isSenderAuthenticated: a passing DKIM signature by the From domain itself', () => {
    it.each([
        ['the From domain itself', 'ada@example.test', ['example.test'], true],
        ['a quoted display name', '"Keeper, Ada" <Ada@Example.Test>', ['example.test'], true],
        ['a parent of the From domain', 'ada@mail.example.test', ['example.test'], false],
        ['any one of several passing signatures', 'ada@example.test', ['esp.test', 'example.test'], true],
        ['case and a trailing dot', 'ada@example.test', ['Example.Test.'], true],
        ['no verdict', 'ada@example.test', null, false],
        ['no passing signature', 'ada@example.test', [], false],
        ['another domain', 'ada@example.test', ['forger.test'], false],
        ['a look-alike suffix', 'ada@example.test', ['ample.test'], false],
        ['a subdomain of the From domain', 'ada@example.test', ['mail.example.test'], false],
        ['a bare top-level domain, even as the From domain', 'ada@test', ['test'], false],
        ['an empty label, even in the From domain', 'ada@.test', ['.test'], false],
        ['no From address', '', ['example.test'], false],
        [
            'a decoy address in a quoted phrase after the real one',
            '<Kate@example.test> "<kate@example.test>"',
            ['example.test'],
            false,
        ],
        ['a decoy with no closing bracket', 'Kate <Kate@example.test> "<kate@example.test"', ['example.test'], false],
        [
            'a quoted decoy after a quoted local part',
            '<vic"x"tim@example.test> "<victim@example.test>"',
            ['example.test'],
            false,
        ],
        ['a decoy inside the brackets', '<"<victim@example.test>"victim@example.test>', ['example.test'], false],
        ['a decoy inside a quoted local part', '<vic"<victim@example.test>"tim@example.test>', ['example.test'], false],
        ['a no-break space inside the brackets', '< victim@example.test>', ['example.test'], false],
        ['a byte-order mark before a bare address', '﻿victim@example.test', ['example.test'], false],
        ['a comment after the address', 'victim@example.test (Victim)', ['example.test'], false],
        ['a second mailbox before the bracketed one', 'eve@example.test, <ada@example.test>', ['example.test'], false],
        ['a bare mailbox as the display name', 'eve@example.test <ada@example.test>', ['example.test'], false],
        ['a group before the bracketed one', 'g: eve@example.test;, <ada@example.test>', ['example.test'], false],
        ['a comment hiding a quoted decoy', '(") <eve@example.test> (") <ada@example.test>', ['example.test'], false],
        ['an unclosed quote in the display name', 'eve@example.test "<ada@example.test>', ['example.test'], false],
        ['an encoded-word display name', '=?utf-8?q?Ada_K?= <ada@example.test>', ['example.test'], true],
        [
            'a display name with an apostrophe and initials',
            "Ada Q. O'Keeper <ada@example.test>",
            ['example.test'],
            true,
        ],
        ['a quoted display name holding a bracket', '"a<" <ada@example.test>', ['example.test'], true],
        ['two addresses, the signed domain second', 'eve@forger.test, ada@example.test', ['example.test'], false],
        ['a quoted local part that unquotes to another address', '<vic"x"tim@example.test>', ['example.test'], false],
        ['a Unicode letter that folds to ASCII', '\u212Aen@example.test', ['example.test'], false],
        [
            'the folded address written in the display name',
            '"victim@example.test" <vic"x"tim@example.test>',
            ['example.test'],
            false,
        ],
        [
            'the Kelvin sign behind a display name naming the ASCII address',
            '"ken@example.test" <\u212Aen@example.test>',
            ['example.test'],
            false,
        ],
    ])('%s', (_, from, dkimPass, expected) => {
        expect(isSenderAuthenticated(from, dkimPass === null ? null : { dkimPass })).toBe(expected)
    })

    it('reads a long run of tabs and spaces in linear time', () => {
        const started = performance.now()
        expect(isSenderAuthenticated(`${'\t'.repeat(100_000)}x ada@example.test`, { dkimPass: ['example.test'] })).toBe(
            false,
        )
        expect(isSenderAuthenticated(`  ada@example.test${' \t'.repeat(50_000)}`, { dkimPass: ['example.test'] })).toBe(
            true,
        )
        expect(performance.now() - started).toBeLessThan(1000)
    })

    it("the simulated world's verdict is signed by the From domain, and by nothing for a malformed From", () => {
        expect(simulatedSenderVerdict('"Ada" <Ada@Example.Test>')).toEqual({ dkimPass: ['example.test'] })
        expect(simulatedSenderVerdict('not an address')).toEqual({ dkimPass: [] })
    })
})
