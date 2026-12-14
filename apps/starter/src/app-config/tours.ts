import type { TourDefinition } from '@sssb/kit/demo-static/tour/contracts'

/**
 * The APP's registered TOURS — scripted walkthroughs the Simulator Tours tab lists and runs
 * (@sssb/kit/demo-static/tour/contracts, ADR-0012).
 *
 * EMPTY REGISTRATION, and it is a real off-switch rather than an empty list: with no tours registered
 * the panel does not render the Tours tab at all and the engine never mounts a ghost cursor. The static
 * demo leaves the engine out too, because vite.demo.config.ts sets `tours: false`. An adopter who wants
 * a walkthrough writes one here (`/sssb:new-tour`) and removes that option in the same change: a tour
 * registered while it is set fails the static demo as it renders, naming it. SSSB's reference app's is the worked example.
 */
export const tours: TourDefinition[] = []
