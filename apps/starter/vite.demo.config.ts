import { staticDemoConfig } from '@sssb/tools/vite'

/**
 * Builds the hash-routed static demo shell (src/demo-static) that runs from file://, as one file. The preset
 * (@sssb/tools/vite) passes this app's own seam explicitly, which is what makes the framework bundle resolve against
 * this app's registrations rather than any other app's.
 *
 * `tours: false` leaves the tour engine out of the demo, because this app registers no tours (src/app-config/tours.ts).
 * Remove it with your first tour: a tour registered while it is set fails the demo when it renders.
 */
export default staticDemoConfig({ appDir: __dirname, tours: false })
