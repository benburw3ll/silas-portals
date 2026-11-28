// The sites a TEST build turns drawn reading and acting on for by itself (#1337): none, in every
// real build. Only `build.ts --test-grants` writes another list, into its own out folder
// (e2e/dist), for the real-Chromium spec (e2e/act.spec.ts) against a local fake store; that build
// also holds the store's host permission and `scripting` from its manifest, has no `key` (so its
// id is one no native host allows), never connects to a native host, and lets the spec drive an
// act through its worker. A unit test (test/build.test.ts) proves the real build holds none of it.

/** The sites switched on with no owner's press: empty, but in a test build. */
export const TEST_GRANTS: readonly string[] = []
