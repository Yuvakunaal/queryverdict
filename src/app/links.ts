// External links the user can follow (M13). Each opens only when the user activates it, in a new
// tab, so the session in this tab is kept. The page itself never requests these URLs; the
// artifact check allows exactly these strings in the shipped JavaScript (scripts/check-artifact.mjs).
/** The project's public source repository (MIT licence, P-133). */
export const SOURCE_URL = 'https://github.com/Yuvakunaal/queryverdict';

/** The released version shown in the landing footer; a unit test keeps it equal to package.json. */
export const APP_VERSION = '1.0.0';
