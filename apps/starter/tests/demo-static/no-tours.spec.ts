import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'

const indexFile = path.resolve(__dirname, '../../dist-demo/index.html')
const indexUrl = `file://${indexFile}`

/**
 * This app registers no tours, and vite.demo.config.ts builds its static demo with `tours: false`, so the tour engine
 * is left out of the file. When you write your first tour, remove that option and this spec with it: a tour registered
 * while the option is set fails the demo when it renders, and this spec says so first.
 */
test('the static demo leaves the tour engine out, and still runs', async ({ page }) => {
    // The attribute the engine marks its own controls with, which no other module writes: gone with the engine.
    expect(readFileSync(indexFile, 'utf8')).not.toContain('data-tour-control')

    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(indexUrl)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.getByTestId('simulator-pill').click()
    await expect(page.getByTestId('simulator-panel')).toBeVisible()
    await expect(page.getByTestId('simulator-tab-tours')).toHaveCount(0)
    // A tour registered with the option still set throws here, naming it.
    expect(errors).toEqual([])
})
