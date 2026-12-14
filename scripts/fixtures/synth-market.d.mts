// The types of the generator next to this file. It is a plain ESM script outside the TypeScript project, so the public
// test that imports it (test/scripts/synth-market.test.ts) needs this declaration to typecheck.
export function buildMarketFixtures(): Record<string, unknown>;
export function writeMarketFixtures(root?: string): string[];
