import { formatInstant } from '../../core/time-zone'
import { PERSONAL_DATA_NO_ACCOUNT_REASONS, PERSONAL_DATA_PAUSE_REASONS } from '../../core/personal-data-view'

/**
 * A date, without the time, for the personal-data screens, in the active locale: the display zone's day, with the
 * zone's short name, where one is set (`useDisplayTimeZone()`, `@sssb/kit/components/time-zone`); otherwise the UTC day
 * with no name, as before, which is the day the copy of a person's data (its README) and the notices name. An
 * unparseable value is shown as given.
 */
export function formatDay(value: string, locale: string, timeZone?: string): string {
    return formatInstant(value, { locale, style: 'day', timeZone, unsetTimeZone: 'UTC' })
}

/** The pause reasons as a Select takes them: the code, and its label from `personalDataRequests.pauseReasons`. */
export function pauseReasonOptions(t: (key: string) => string) {
    return PERSONAL_DATA_PAUSE_REASONS.map((reason) => ({ value: reason, label: t(`pauseReasons.${reason}`) }))
}

/** Why an erased person has no account, as a Select takes them: the code, and its label from `personalDataRequests.noAccountReasons`. */
export function noAccountReasonOptions(t: (key: string) => string) {
    return PERSONAL_DATA_NO_ACCOUNT_REASONS.map((reason) => ({ value: reason, label: t(`noAccountReasons.${reason}`) }))
}
