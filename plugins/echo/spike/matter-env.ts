// Spike for #492 (kept branch, never merged). matter.js's Node platform reads core's argv, every
// MATTER_* variable and %APPDATA%\matter\config.json, traps SIGINT/SIGTERM, sets
// process.exitCode, and keeps state as plain files under %APPDATA%\matter. Inside core none of
// that is acceptable, so this module switches all of it off. It must be imported before
// anything imports "@matter/main" (the platform initializes on that import).
import { config } from '@matter/nodejs/config'

config.loadProcessArgv = false
config.loadProcessEnv = false
config.loadConfigFile = false
config.trapProcessSignals = false
config.trapUnhandledErrors = false
config.setProcessExitCodeOnError = false
// No file drivers and no filesystem: the only storage is the one this portal registers.
config.initializeStorage = false
config.installFilesystem = false
