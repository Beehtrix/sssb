import { MantineProvider } from '@mantine/core'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AgreementBody } from './agreement-body'

/**
 * An agreement's body is "rendered simply": blocks split on blank lines, a block that is one `#` line a bold heading,
 * anything else a paragraph. The heading's pattern reads a block in time linear in its length, however much white
 * space follows the `#` (CodeQL's polynomial-regex alert on int-p2-backlog's main PR).
 */
function render(bodyMd: string): HTMLElement {
    const host = document.createElement('div')
    host.innerHTML = renderToString(
        <MantineProvider>
            <AgreementBody bodyMd={bodyMd} />
        </MantineProvider>,
    )
    return host.querySelector('[data-testid="agreement-body"]') as HTMLElement
}

/** Each block's text, and whether it rendered as a heading (bold). */
function blocks(root: HTMLElement): { text: string; heading: boolean }[] {
    return [...root.querySelectorAll('p')].map((p) => ({
        text: p.textContent ?? '',
        heading: p.getAttribute('style')?.includes('font-weight:700') ?? false,
    }))
}

describe('AgreementBody', () => {
    it('renders a `#` line as a heading and the rest as paragraphs', () => {
        expect(blocks(render('# Terms\n\nFirst paragraph.\n\n###\tSection two\n\nLine one\nline two'))).toEqual([
            { text: 'Terms', heading: true },
            { text: 'First paragraph.', heading: false },
            { text: 'Section two', heading: true },
            { text: 'Line one\nline two', heading: false },
        ])
    })

    it('keeps a `#` block that runs onto a second line, seven `#`s and a bare `#` as paragraphs', () => {
        expect(blocks(render('# Title\nmore\n\n####### seven\n\n#'))).toEqual([
            { text: '# Title\nmore', heading: false },
            { text: '####### seven', heading: false },
            { text: '#', heading: false },
        ])
    })

    it('reads a long run of white space after the `#` in linear time', () => {
        const body = `#${'\t'.repeat(100_000)}\nx\ny`
        const started = performance.now()
        const root = render(body)
        expect(performance.now() - started).toBeLessThan(1_000)
        expect(blocks(root)).toEqual([{ text: body, heading: false }])
    })
})
