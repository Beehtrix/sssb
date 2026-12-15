import { beforeEach, describe, expect, test, vi } from 'vitest'
import { bareHostname, isPublicAddress, resolveWebhookTarget } from './webhook-target'

const dns = vi.hoisted(() => ({ lookup: vi.fn() }))
vi.mock('node:dns/promises', () => ({ lookup: dns.lookup, default: { lookup: dns.lookup } }))

beforeEach(() => {
    dns.lookup.mockReset()
})

describe('isPublicAddress (safeinsights/sssb#330)', () => {
    test.each([
        ['0.0.0.0', 'unspecified'],
        ['0.1.2.3', '"this network"'],
        ['127.0.0.1', 'loopback'],
        ['127.255.255.254', 'loopback, end of the block'],
        ['10.0.0.1', 'private, 10/8'],
        ['10.255.255.255', 'private, 10/8, last'],
        ['172.16.0.1', 'private, 172.16/12'],
        ['172.31.255.255', 'private, 172.16/12, last'],
        ['192.168.1.1', 'private, 192.168/16'],
        ['169.254.169.254', 'link-local: the cloud metadata service'],
        ['169.254.0.1', 'link-local'],
        ['100.64.0.1', 'carrier-grade NAT, 100.64/10'],
        ['100.127.255.255', 'carrier-grade NAT, last'],
        ['192.0.0.170', 'IETF protocol assignments'],
        ['192.0.2.1', 'documentation'],
        ['198.51.100.7', 'documentation'],
        ['203.0.113.9', 'documentation'],
        ['198.18.0.1', 'benchmarking'],
        ['192.88.99.1', '6to4 relay anycast'],
        ['224.0.0.1', 'multicast'],
        ['239.255.255.250', 'multicast'],
        ['240.0.0.1', 'reserved'],
        ['255.255.255.255', 'broadcast'],
        ['::', 'IPv6 unspecified'],
        ['::1', 'IPv6 loopback'],
        ['0:0:0:0:0:0:0:1', 'IPv6 loopback, written out'],
        ['::ffff:127.0.0.1', 'IPv4-mapped loopback'],
        ['::ffff:10.0.0.1', 'IPv4-mapped private'],
        ['::ffff:169.254.169.254', 'IPv4-mapped metadata service'],
        ['::ffff:a9fe:a9fe', 'IPv4-mapped metadata service, in hex'],
        ['0:0:0:0:0:ffff:7f00:1', 'IPv4-mapped loopback, written out in hex'],
        ['::127.0.0.1', 'IPv4-compatible (deprecated)'],
        ['64:ff9b::10.0.0.1', 'NAT64 to a private address'],
        ['64:ff9b::a9fe:a9fe', 'NAT64 to the metadata service'],
        ['64:ff9b:1::1', 'NAT64 local-use'],
        ['2002:0a00:0001::1', '6to4 of a private address'],
        ['2002:7f00:1::', '6to4 of loopback'],
        ['fc00::1', 'unique local'],
        ['fd00:ec2::254', 'unique local: the cloud metadata service over IPv6'],
        ['fdff:ffff::1', 'unique local, end of fc00::/7'],
        ['fe80::1', 'link-local'],
        ['fe80::1%eth0', 'link-local with a zone'],
        ['febf::1', 'link-local, end of fe80::/10'],
        ['fec0::1', 'site-local (deprecated)'],
        ['ff02::1', 'multicast'],
        ['ff05::1:3', 'multicast'],
        ['100::1', 'discard-only'],
        ['2001:db8::1', 'documentation'],
        ['3fff::1', 'documentation (3fff::/20)'],
        ['2001:0::1', 'Teredo'],
        ['2001:2::1', 'benchmarking'],
        ['not-an-address', 'not an IP address'],
        ['', 'empty'],
        ['hooks.example.com', 'a name, which is resolved before it is judged'],
    ])('refuses %s (%s)', (address) => {
        expect(isPublicAddress(address)).toBe(false)
    })

    test.each([
        ['93.184.216.34', 'public IPv4'],
        ['8.8.8.8', 'public IPv4'],
        ['1.1.1.1', 'public IPv4'],
        ['9.255.255.255', 'just below 10/8'],
        ['11.0.0.0', 'just above 10/8'],
        ['100.63.255.255', 'just below 100.64/10'],
        ['100.128.0.0', 'just above 100.64/10'],
        ['172.15.255.255', 'just below 172.16/12'],
        ['172.32.0.0', 'just above 172.16/12'],
        ['169.253.255.255', 'just below link-local'],
        ['192.167.255.255', 'just below 192.168/16'],
        ['223.255.255.255', 'just below multicast'],
        ['2606:4700:4700::1111', 'public IPv6'],
        ['2a00:1450:4001:80b::200e', 'public IPv6'],
        ['2001:4860:4860::8888', 'public IPv6 above 2001::/23'],
        ['::ffff:93.184.216.34', 'IPv4-mapped public'],
        ['64:ff9b::808:808', 'NAT64 to a public address'],
        ['2002:5db8:d822::1', '6to4 of a public address'],
    ])('admits %s (%s)', (address) => {
        expect(isPublicAddress(address)).toBe(true)
    })
})

describe('bareHostname', () => {
    test('drops an IPv6 literal brackets and keeps a name as it is', () => {
        expect(bareHostname(new URL('http://[::1]:8080/x'))).toBe('::1')
        expect(bareHostname(new URL('https://hooks.example.com/x'))).toBe('hooks.example.com')
        // WHATWG URL normalizes the IPv4 shorthands a filter on the text would miss.
        expect(bareHostname(new URL('http://2130706433/'))).toBe('127.0.0.1')
        expect(bareHostname(new URL('http://0x7f.1/'))).toBe('127.0.0.1')
        expect(bareHostname(new URL('http://[::ffff:127.0.0.1]/'))).toBe('::ffff:7f00:1')
    })
})

describe('resolveWebhookTarget', () => {
    test('resolves once, and keeps every public answer, in order, to connect to', async () => {
        dns.lookup.mockResolvedValue([
            { address: '2606:4700:4700::1111', family: 6 },
            { address: '93.184.216.34', family: 4 },
        ])
        expect(await resolveWebhookTarget('hooks.example.com')).toEqual({
            ok: true,
            addresses: [
                { address: '2606:4700:4700::1111', family: 6 },
                { address: '93.184.216.34', family: 4 },
            ],
        })
        expect(dns.lookup).toHaveBeenCalledTimes(1)
        expect(dns.lookup).toHaveBeenCalledWith('hooks.example.com', { all: true, verbatim: true })
    })

    test('one private answer among public ones refuses the host', async () => {
        dns.lookup.mockResolvedValue([
            { address: '93.184.216.34', family: 4 },
            { address: '10.0.0.5', family: 4 },
        ])
        expect(await resolveWebhookTarget('mixed.example.com')).toEqual({ ok: false, reason: 'private-address' })
    })

    test('a name that resolves to the metadata service is refused', async () => {
        dns.lookup.mockResolvedValue([{ address: '169.254.169.254', family: 4 }])
        expect(await resolveWebhookTarget('metadata.example.com')).toEqual({ ok: false, reason: 'private-address' })
    })

    test('a lookup that fails, or answers nothing, is unresolvable', async () => {
        dns.lookup.mockRejectedValueOnce(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }))
        expect(await resolveWebhookTarget('nowhere.example.com')).toEqual({ ok: false, reason: 'unresolvable' })
        dns.lookup.mockResolvedValueOnce([])
        expect(await resolveWebhookTarget('empty.example.com')).toEqual({ ok: false, reason: 'unresolvable' })
    })
})
