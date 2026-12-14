/**
 * The CONTRACT an app's tours are written against (ADR-0012 seam, `@sssb/app-config/tours`).
 *
 * A **snapshot** snapshots world STATE; a **tour** is its temporal sibling — a scripted walkthrough that
 * drives the running app for a watcher, with narration. A tour declares the snapshot it starts from, the
 * framework restores it, and then the ghost cursor drives real controls: real clicks, real typing, real
 * navigation. Nothing here is app vocabulary: a tour is selectors, i18n keys and timing, so SSSB can
 * host tours for any app without learning what a ticket is.
 *
 * Kept as its own module for the same reason ../contracts.ts is: it is the surface a second app codes
 * against, and it should read end to end without scrolling through an implementation.
 */

/**
 * One action in a tour's script. A tuple rather than an object because a script is read as a
 * storyboard — twenty lines you can scan — and the driver (./driver.ts) is the only thing that
 * executes them.
 *
 * SELECTOR CONVENTION: any CSS selector resolves, but prefer a role-named hook that survives a
 * restyle. Existing `data-testid` attributes ARE such hooks and are reused rather than duplicated;
 * `data-tour="..."` is added only where a screen has no stable hook (see docs/recipes or /sssb:new-tour).
 */
export type TourAction =
    /** Glide the ghost cursor to an element (scrolls it into view first). */
    | ['move', string]
    /**
     * Move, ripple, then fire a REAL click — React handles it exactly like a user's. A click in a step's `script` lands
     * early, a beat after the ring starts, so the ring plays on over what the press did; a click in its `advance` lands
     * late, after the ring and a pause, so the viewer registers it before the page changes. The optional third item
     * (`{ lands: 'early' | 'late' }`) overrides that for this click.
     */
    | ['click', string, { lands?: 'early' | 'late' }?]
    /** Move, focus, hide the cursor, and type character by character (native setter + input event, so
     *  controlled components update). While a tour replays for Back, or the viewer presses Next mid-type, the whole value
     *  is set at once, with the one `input` event the last character would have sent. */
    | ['type', string, string]
    /** Set a NATIVE `<select>` and fire `change`. Mantine's combobox is not a native select — open and
     *  pick it with two `click`s instead, which is also the better thing to watch. */
    | ['select', string, string]
    /**
     * Drive the Simulator panel to a tab through its OWN controls: expand it if collapsed, then click
     * the tab. Idempotent, so a tour never has to know how the viewer left the panel. With no argument
     * it collapses the panel instead (ending on the product).
     */
    | ['panel', string?]
    /** Assert an element is on screen, waiting for it. A miss fails the tour (and CI). */
    | ['expect', string]
    /** Assert an element CONTAINS text, waiting for it. The needle is tour-local simulated content
     *  (a subject the tour itself typed), never UI copy — UI copy is translated, this is not. */
    | ['expectText', string, string]
    /** Smooth-scroll an element into view without touching it. */
    | ['scrollTo', string]
    /** Scroll the page back to the top. */
    | ['scrollTop']
    /** Wait, in milliseconds (scaled by the speed control). */
    | ['pause', number]
    /**
     * Become someone in the tour's `cast` (a seed person id), as a beat the viewer watches: the cast switcher shows a
     * tile for each cast member over the blurred app, the cursor picks this one, and the pick makes the real switch
     * through the Simulator's own path (the People tab's). `advance` only: the switch is a world change, and on a server
     * host it reloads the page. In a `script`, or for anyone not in the cast or not in the world, it is a miss and nothing
     * switches; in an `advance`, a switch that did not happen (that, or the host refusing it) also stops the rest of the
     * script and keeps the tour on the step, so Next tries again. A quick switch with no tiles stays a `click` on the
     * People tab's row.
     *
     * This is the QUICK switch, inside an `advance` beside other work. A switch the viewer should understand (who they
     * become, and why) is better told as a step of its own: `TourStep.switchTo`, the switch scene.
     */
    | ['switchTo', string]
    /**
     * Show an email the world sent as a card over the blurred app: who it went to, its subject and time, and its body.
     * In a step's `script`, only mail the Next that led to the step sent counts (by its place in the list, never its
     * time), so show it in the step right after the Next that sent it; in an `advance`, only mail that advance sends.
     * The action waits for it like `expect`; if none arrives, or the engine cannot tell which mail is the step's (its
     * baseline could not be read, or the list changed under it, as a reset does), it is a miss and no card shows. The
     * card stays up until the step ends (in an `advance`, until that script ends), and a step whose `script` shows a
     * card cannot also have a `spotlight` (that is a miss).
     */
    | ['showEmail', TourEmailMatch]
    /**
     * Show a background job of this KIND as a live card: its team, its status and its timeline, followed until the card
     * comes down, or until the world no longer has it. The job is the OLDEST of the kind among the ones the step's Next
     * started (as `showEmail` finds its email; a retry or a later run is newer), in the viewer's tenant and, if it
     * belongs to a team, one of the viewer's;
     * `['expect', '[data-testid="tour-stage-job"][data-status="completed"]']` then waits for it to finish.
     */
    | ['showJob', string]
    /**
     * Show one of the app's Simulator actors at work: one piece of its work, as its log tells it, and with `job`, the job
     * it is working (found and followed as `showJob` finds it; a job that never starts is a miss, a quiet actor is not).
     * From the moment the tour starts, an actor a `showActor` names is HELD (its autonomous ticks wait) until its card is
     * up, so the card sees the work from its start; no step before the card may therefore wait on that actor's work. With `job`, the card shows only the entries about that job (and any noted entry about no job in particular, such as
     * an error); without,
     * the work from the actor's first entry about a job until it next finds nothing to do (an actor whose entries carry no
     * `job` or `idle` tag shows its noted entries). The card carries `data-done="true"` once its job has ended, or once a
     * card with no job has seen the actor go idle after working:
     * `['expect', '[data-testid="tour-stage-actor"][data-done="true"]']` waits for it, on either host.
     */
    | ['showActor', TourActorCard]

/**
 * How a card that shows something OUTSIDE the product (an email in someone's mail client, an outside system at work) is
 * framed as outside it: a badge (the kit's "Outside the app", which an app may reword by overriding that key in its own
 * catalog), the place it happens, and one line on what plays that part in the demo. The email and actor cards are framed
 * by default; `false` on the action gives the card the tour's plain frame instead, and each key here replaces one default.
 */
export interface TourOutside {
    /** A fully-qualified key into the APP's catalog (see TourStep.textKey): where it happens, which heads the card's panel.
     *  The email card's default is the kit's "Email"; the actor card's is the card's own title, which a `placeKey` then
     *  replaces (the title is not shown). */
    placeKey?: string
    /** A fully-qualified key into the APP's catalog: what plays it in the demo. Default: the kit's generic line. */
    playedByKey?: string
}

/** Which email `showEmail` shows, and how its card shows it. */
export interface TourEmailMatch {
    /** Who it went to: a seed person id (resolved to their address through the world's people), or an address. */
    to: string
    /** A piece of its subject. Simulated content the tour's own world wrote (a ticket's reference), never UI copy. */
    subject?: string
    /**
     * Which of the card's extras show. `sent`, the time it was sent, and `banner`, the "simulated email" cue a viewer
     * reads as "this was not really sent"; both show unless set to `false`.
     */
    show?: { sent?: boolean; banner?: boolean }
    /** The outside-the-app frame (`TourOutside`): on unless `false`. */
    outside?: TourOutside | false
}

/** Which actor `showActor` shows. */
export interface TourActorCard {
    /** The actor's id in the app's actor registry (`@sssb/app-config/actors`). */
    actor: string
    /** A fully-qualified key into the APP's catalog (see TourStep.textKey): the card's title, which heads its panel unless
     *  `outside` has a `placeKey`, whose place heads it instead. */
    titleKey: string
    /** A job kind: the card also shows the job of the kind the step's Next started, found as `showJob` finds it, live. */
    job?: string
    /** The outside-the-app frame (`TourOutside`): on unless `false`. An actor that plays the app's own work may turn it off. */
    outside?: TourOutside | false
}

/**
 * A step that is a SWITCH SCENE: becoming someone, told as a beat of its own. On entry the cast switcher comes up with
 * `person` marked as next and the tour's reason under it, and waits; nothing moves until the viewer presses the bar's
 * Next (labelled by the step's `nextKey`, if it has one). Then the cursor picks the tile and the switch runs, exactly as
 * the `['switchTo', person]` action does, as the step's first `advance` action; the step's own `advance`, if it has one,
 * follows. The person must be in the tour's `cast`. A switch step has no `spotlight`, and its `script` shows no card: either is a miss.
 */
export interface TourSwitchScene {
    /** A seed person id in the tour's `cast`. */
    person: string
    /** A fully-qualified key into the APP's catalog (see TourStep.textKey): why the story becomes them now. */
    reasonKey: string
    /**
     * A fully-qualified key into the APP's catalog (see TourStep.textKey): the scene's heading, given `{name}`, the name on
     * the person's tile ("{name} opens the desk"). Omit it and the kit's words name them: "You start as {name}" on the
     * tour's first step, "Next, you are {name}" on any other (safeinsights/sssb#679).
     */
    titleKey?: string
}

/**
 * A tour's OPENING PAGE. After the tour's start world is built, a card shows the tour's title and summary, its cast with
 * their parts, its length, this text, and a line from the kit on how a tour works; it waits for the viewer's Start (the
 * bar's Next). Back from the first step comes back to it, and so does a reload or a remount while it is up. While it is
 * up the bar counts no step begun (0 / N).
 */
export interface TourIntro {
    /** A fully-qualified key into the APP's catalog (see TourStep.textKey): what the viewer is about to watch. `<b>` is
     *  supported, as in narration. */
    textKey: string
    /**
     * A fully-qualified key into the APP's catalog (see TourStep.textKey): the label of the tour bar's Next while the
     * opening page is up. Omit it and the kit's own wording (`simulator.tourIntroStart`) is used.
     */
    nextKey?: string
}

/** One beat of the story: what the viewer reads, and what the cursor does while they read it. */
export interface TourStep {
    /**
     * Fully-qualified key into the APP's catalog (`namespace.key`), resolved with the root translator —
     * the same shape an app-registered Simulator flag's `labelKey` uses, and for the same reason: a tour
     * is app vocabulary, so its narration ships in the app's messages, not SSSB's. `<b>` is supported
     * (next-intl rich text) for the one term that matters.
     */
    textKey: string
    /** Runs on ENTRY to the step, while the viewer reads the narration. */
    script?: TourAction[]
    /**
     * Runs when the viewer presses Next, BEFORE the story moves on. **Every submit belongs here** —
     * that is what keeps a tour watchable rather than a video: nothing mutates the world until the
     * person watching decides it is time.
     */
    advance?: TourAction[]
    /**
     * A selector to vignette: the page dims and the target haloes. One target per step, at most. It lights after the
     * step's `script`, which is usually what brings the target on screen; when the target is already there and every
     * element the script touches is inside it, it lights before the script instead, so the viewer watches the typing in
     * the light.
     */
    spotlight?: string
    /** Make this step a switch scene (`TourSwitchScene`): the viewer becomes `person` when they press Next. */
    switchTo?: TourSwitchScene
    /**
     * A fully-qualified key into the APP's catalog (see `textKey`): the label of the tour bar's Next on this step, for a
     * step whose Next does more than move on ("Send the invite", "Become the reviewer"). Omit it and the bar says Next,
     * or Finish on the last step.
     */
    nextKey?: string
}

/** One person a tour uses: the cast switcher's tile, and a row the People tab keeps while the tour runs. */
export interface TourCastMember {
    /** A seed person id (`person-admin`). An invited person cannot be cast: their Simulator key is an invite's id. */
    person: string
    /** A fully-qualified key into the APP's catalog (see TourStep.textKey): one line on their part in this tour. */
    roleKey: string
    /**
     * Show their email address on their tile, on the opening page and in a switch scene. Off unless set: on a phone an
     * address takes several lines of a tile, and a tour rarely needs it (safeinsights/sssb#679).
     */
    showEmail?: boolean
}

/** A registered tour — what the Simulator Tours tab lists, and what Start runs. */
export interface TourDefinition {
    /** Stable id: the tab's testids and the resume marker are built from it. */
    id: string
    /** Fully-qualified keys into the APP's catalog (see TourStep.textKey). */
    titleKey: string
    summaryKey: string
    /**
     * The world state this tour assumes, restored before step 1. `'reset'` (the seeded world) and the id
     * of any registered demo preset (`@sssb/app-config/presets`, @sssb/kit/core/presets.ts) work on
     * EVERY host; a saved snapshot name works only on a server host, and the `file://` walkthrough gate
     * records it as a miss. Omit for a tour that runs from wherever the viewer happens to be.
     */
    snapshot?: string
    /**
     * The people the tour uses, in the order the cast switcher shows them (`switchTo`). While the tour runs, the
     * Simulator's People tab shows only them. Omit it and every person shows, as before.
     */
    cast?: TourCastMember[]
    /**
     * The Simulator tabs the tour needs (`people`, `mail`, `jobs`, an app tab's id …). While it runs, the panel shows only
     * these and Tours; a `panel` action naming another one misses, so a list that drifted fails the walkthrough.
     */
    tabs?: string[]
    /** The background work the tour is about, by job KIND (never a row's id, which differs between hosts and runs). While
     *  it runs, the Jobs tab lists only jobs of these kinds. */
    focus?: { jobs?: string[] }
    /**
     * Hide the Simulator's pill while the tour runs: a tour told through its own overlays has no use for it. The tour
     * bar's Simulator button stays as the way in, and a `panel` action opens the panel through it.
     */
    hideSimulator?: boolean
    /** An opening page (`TourIntro`), shown before the first step. Omit it and the tour opens on its first step. */
    intro?: TourIntro
    /** This tour's own pace (`TourPaceOverrides`), over the kit's. The viewer's Slow / Normal / Fast still scales it. */
    pace?: TourPaceOverrides
    steps: TourStep[]
}

/**
 * A tour's own pace, in milliseconds at Normal speed, for a tour that should read slower or quicker than the kit's
 * defaults (the 700 ms pause before a late click is the same for every tour). Each one left out keeps the default.
 */
export interface TourPaceOverrides {
    /** The rest after each click, before the next action (default 1,100). */
    clickRestMs?: number
    /** Each typed character (default 40). */
    typeCharMs?: number
    /** How long a card, or the cast switcher's result, stays before the script goes on (default 900). */
    dwellMs?: number
}

/** Something a script asked for and did not get. Counted on the bar (`data-step-misses`) and in the end-of-run report
 *  (`data-misses`), named on screen only while "Show tour problems" is on, and asserted to be zero by the CI walkthrough —
 *  this is what stops tours rotting. */
export interface TourMiss {
    /** The action that missed, e.g. `click`. */
    action: string
    /** The selector (or, for `expectText`, `selector — needle`) that never resolved. */
    target: string
}
