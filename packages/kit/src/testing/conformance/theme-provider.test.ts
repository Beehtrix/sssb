import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../tmp-dir'
import { themeProvider } from './theme-provider'

/** The `theme-provider` check on scratch apps: each case writes a small `src` tree. */

function app(files: Record<string, string>): string {
    const appDir = makeTestTmpDir('theme-provider-')
    for (const [rel, body] of Object.entries(files)) {
        const file = path.join(appDir, 'src', rel)
        mkdirSync(path.dirname(file), { recursive: true })
        writeFileSync(file, body)
    }
    return appDir
}

const run = (appDir: string) => {
    for (const test of Object.values(themeProvider.tests)) test({ appDir })
}

const KIT = "import { ThemeProvider } from '@sssb/kit/components/theme-provider'\n"
const MANTINE = "import { MantineProvider } from '@mantine/core'\n"
const LAYOUT = 'app/[locale]/layout.tsx'

describe('the theme-provider check', () => {
    it("passes an app that renders SSSB's provider, with Mantine's only in tests, stories and comments", () => {
        run(
            app({
                [LAYOUT]: `${KIT}export default ({ children, theme }) => <ThemeProvider theme={theme}>{children}</ThemeProvider>\n`,
                'demo-static/main.tsx': `${KIT}// was <MantineProvider> before SSSB's\nexport const Root = () => <ThemeProvider>{null}</ThemeProvider>\n`,
                'components/notes.ts':
                    '/* MantineProvider is not rendered here */\nexport const url = "https://x.test//y"\n',
                'components/x.test.tsx': `${MANTINE}export const T = () => <MantineProvider>{null}</MantineProvider>\n`,
                'components/x.stories.tsx': `${MANTINE}export const S = () => <MantineProvider />\n`,
            }),
        )
    })

    it("fails a module that names Mantine's provider in any form, naming it", () => {
        const cases: Record<string, string> = {
            'demo-static/main.tsx': `${MANTINE}export const Root = () => <MantineProvider theme={{}}>{null}</MantineProvider>\n`,
            'components/alias.tsx':
                "import { MantineProvider as MP } from '@mantine/core'\nexport const A = () => <MP />\n",
            'components/plain.ts':
                "import { createElement } from 'react'\nimport * as M from '@mantine/core'\nexport const B = () => createElement(M.MantineProvider)\n",
        }
        for (const [rel, body] of Object.entries(cases)) {
            const appDir = app({
                [LAYOUT]: `${KIT}export default ({ children }) => <ThemeProvider>{children}</ThemeProvider>\n`,
                [rel]: body,
            })
            expect(() => run(appDir), rel).toThrow(new RegExp(rel.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')))
        }
    })

    it("fails an app that imports SSSB's provider nowhere, one that names it only in a comment, and one with no src", () => {
        expect(() => run(app({ [LAYOUT]: 'export default ({ children }) => children\n' }))).toThrow(
            /imports '@sssb\/kit\/components\/theme-provider'/,
        )
        expect(() => run(app({ [LAYOUT]: `// ${KIT}export default ({ children }) => children\n` }))).toThrow(
            /imports '@sssb\/kit\/components\/theme-provider'/,
        )
        expect(() => run(makeTestTmpDir('theme-provider-'))).toThrow(/imports '@sssb\/kit\/components\/theme-provider'/)
    })

    it('reads only the name, not a longer one that starts with it', () => {
        run(
            app({
                [LAYOUT]: `${KIT}export default ({ children }) => <ThemeProvider>{children}</ThemeProvider>\n`,
                'components/other.tsx': 'export const X = () => <MantineProviderish />\n',
            }),
        )
    })

    it('reads strings and comments as what they are: a /* in a line comment, a // in a string', () => {
        // The generated layout's shape: a line comment naming a glob, then code, then a JSX comment.
        const layout =
            `${KIT}import * as M from '@mantine/core'\n// SSSB's real forms (\`@sssb/kit/adapters/real/*\`) need it\n` +
            'export const P = M.MantineProvider\nexport default () => <ThemeProvider>{/* the provider */}</ThemeProvider>\n'
        expect(() => run(app({ [LAYOUT]: layout }))).toThrow(/layout\.tsx/)
        const oneLine = `${KIT}const u = "//cdn"; export const X = () => <MantineProvider />\n`
        expect(() => run(app({ [LAYOUT]: oneLine }))).toThrow(/layout\.tsx/)
        const template =
            "const t = `${'h'}//host`; import { ThemeProvider } from '@sssb/kit/components/theme-provider'\n"
        run(app({ [LAYOUT]: template }))
    })
})
