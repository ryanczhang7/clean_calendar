// Mutation testing, run on request only (`bash scripts/gates.sh --gate
// mutation`, via /audit-mutations). The command runner, not the vitest runner
// plugin: under Vitest 5 the plugin runs no tests and still reports a score
// (node-typescript profile, issue #104). TypeScript here is 5.9, so the
// tsconfig preprocessor works and tsconfigFile is left at its default.
// CAL-098 excludes the two suites that list the tree with `git ls-files`: a
// sandbox under the ignored .stryker-tmp/ lists nothing, they guard repository
// content, kill no mutant, and still run in the unit and coverage gates.
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: "command",
  commandRunner: {
    command:
      "pnpm exec vitest run --project unit --exclude src/geminiBoundary.test.ts --exclude src/deploy/noSecrets.test.ts",
  },
  coverageAnalysis: "off",
  timeoutMS: 60000,
  mutate: [
    "src/**/*.{ts,tsx}",
    "shared/**/*.ts",
    "!src/**/*.test.{ts,tsx}",
    "!shared/**/*.test.ts",
    "!src/test/**",
    "!src/__probe_*.ts",
    "!src/main.tsx",
  ],
  reporters: ["clear-text", "progress"],
  plugins: [],
};
