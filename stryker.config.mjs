// Mutation testing, run on request only (`bash scripts/gates.sh --gate
// mutation`, via /audit-mutations). The command runner, not the vitest runner
// plugin: under Vitest 5 the plugin runs no tests and still reports a score
// (node-typescript profile, issue #104). TypeScript here is 5.9, so the
// tsconfig preprocessor works and tsconfigFile is left at its default.
// Three suites are left out because each lists the tree through git: a sandbox
// under the ignored .stryker-tmp/ lists nothing, so they fail there. They guard
// repository content, kill no mutant, and still run in the unit and coverage
// gates. CAL-098 left out src/geminiBoundary.test.ts and
// src/deploy/noSecrets.test.ts; CAL-157 adds src/deploy/e2eImports.test.ts,
// which lists the tree through classify.sh, which asks git.
// CAL-157 caps the load. `concurrency` is how many copies of the command
// Stryker runs at once, and `--maxWorkers` how many Vitest workers each copy
// starts. The two multiply: at most 2 x 2 = 4 Vitest worker processes are
// alive at once. With neither set, Stryker took 11 runners and each Vitest 11
// workers, and mutants timed out under that load (EPIC-03 audit, 2026-11-29).
// The numbers were chosen on a Windows 11 machine with a Ryzen 5 7600X
// (6 cores, 12 logical CPUs) and 31 GB of RAM, where the unit suite takes
// about three minutes at two workers. Revisit them on another machine.
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: "command",
  commandRunner: {
    command:
      "pnpm exec vitest run --project unit --maxWorkers=2 --exclude src/geminiBoundary.test.ts --exclude src/deploy/noSecrets.test.ts --exclude src/deploy/e2eImports.test.ts",
  },
  coverageAnalysis: "off",
  timeoutMS: 60000,
  concurrency: 2,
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
