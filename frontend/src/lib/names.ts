export const NAME_MAX = 128

/** Renaming to the same trimmed name changes nothing, so it must not send a PUT */
export const isUnchangedName = (name: string, current?: string) => current !== undefined && name.trim() === current.trim()
