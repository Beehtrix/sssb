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
    it("passes an app whose layout and static demo render SSSB's provider, and a test that renders Mantine's", () => {
        run(
            app({
                [LAYOUT]: `${KIT}export default ({ children, theme }) => <ThemeProvider theme={theme}>{children}</ThemeProvider>\n`,
                'demo-static/main.tsx': `${KIT}export const Root = () => <ThemeProvider>{null}</ThemeProvider>\n`,
                'components/x.test.tsx': `${MANTINE}export const T = () => <MantineProvider>{null}</MantineProvider>\n`,
                'components/x.stories.tsx': `${MANTINE}export const S = () => <MantineProvider />\n`,
            }),
        )
    })

    it("fails a module that renders Mantine's provider, naming it", () => {
        const appDir = app({
            [LAYOUT]: `${KIT}export default ({ children }) => <ThemeProvider>{children}</ThemeProvider>\n`,
            'demo-static/main.tsx': `${MANTINE}export const Root = () => <MantineProvider theme={{}}>{null}</MantineProvider>\n`,
        })
        expect(() => run(appDir)).toThrow(/demo-static\/main\.tsx/)
    })

    it("fails an app that renders SSSB's provider nowhere, and one with no src", () => {
        expect(() => run(app({ [LAYOUT]: 'export default ({ children }) => children\n' }))).toThrow(
            /renders ThemeProvider/,
        )
        expect(() => run(makeTestTmpDir('theme-provider-'))).toThrow(/renders ThemeProvider/)
    })

    it('reads only the opening tag, not a name that starts with it', () => {
        const appDir = app({
            [LAYOUT]: `${KIT}export default ({ children }) => <ThemeProvider>{children}</ThemeProvider>\n`,
            'components/other.tsx': 'export const X = () => <MantineProviderish />\n',
        })
        run(appDir)
    })
})
