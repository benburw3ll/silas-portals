import pkg from '../package.json' with { type: 'json' }

/** The core's own version (package.json). */
export const APP_VERSION: string = pkg.version

/**
 * The version of the HTTP API and plugin contract. The shell and plugins check it at startup;
 * bump it on any breaking change to /v1 or the plugin SDK.
 */
export const API_VERSION = 1
