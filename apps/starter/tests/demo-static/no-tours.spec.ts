import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'

const indexFile = path.resolve(__dirname, '../../dist-demo/index.html')
const indexUrl = `file://${indexFile}`

/**
 * This app registers no tours, and vite.demo.config.ts builds its static demo with `tours: false`, so the tour engine
 * is left out of the file. When you write your first tour, remove that option and this spec with it: a tour registered
 * while the option is set fails the demo when it renders, and this spec shows that error.
 */
test('the static demo leaves the tour engine out, and still runs', async ({ page }) => {
    // The attribute the engine marks its own controls with, which no other module writes: gone with the engine.
    const shipsEngine = readFileSync(indexFile, 'utf8').includes('data-tour-control')
    expect(shipsEngine, 'the demo ships the tour engine: is `tours: false` still in vite.demo.config.ts?').toBe(false)

    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(indexUrl)
    // A tour registered with the option still set throws as the shell first renders, naming the option, and leaves the
    // page empty: the failure then shows that message rather than only a missing heading.
    await expect(page.getByRole('heading', { level: 1 }))
        .toBeVisible()
        .catch((error: unknown) => {
            expect(errors).toEqual([])
            throw error
        })
    await page.getByTestId('simulator-pill').click()
    await expect(page.getByTestId('simulator-panel')).toBeVisible()
    await expect(page.getByTestId('simulator-tab-tours')).toHaveCount(0)
    expect(errors).toEqual([])
})
