import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// CAL-030 AC-4, Contract Block 3 (headings pinned by RED, 2026-10-29). The
// deployment guide lists every one-time step, in order, as numbered `##`
// headings; each step's section carries the facts the owner needs from it.
// The VAPID keys and the reminder job's Vault entries appear in no numbered
// heading, only in the closing "Later" sections. "Later (CAL-028)" keeps the
// name of the story that built reminders; since CAL-179 it is the whole
// procedure that sets them up, and sends the reader to no story.
//
// Secret names are assembled from fragments so this file never spells an
// assignment of one (src/deploy/noSecrets.test.ts scans it) and does not join
// the CAL-018 Gemini-boundary guard's hit list.

const REPO = join(import.meta.dirname, "..", "..");
const GUIDE = "docs/wiki/deployment.md";
const n = (...parts: string[]) => parts.join("_");
const GEMINI = n("GEMINI", "API", "KEY");

/** Block 3, as amended at RED: the nine step headings, exactly, in order. */
const STEPS = [
  "1. Create the Supabase project and its database password",
  "2. Create the Cloudflare Pages project by direct upload",
  "3. Set up Google sign-in",
  `4. Set ${GEMINI} as a Supabase function secret`,
  "5. Create a scoped Supabase access token",
  "6. Create the Cloudflare API token and find the account ID",
  "7. Create the GitHub production environment",
  "8. After the first deploy: set app_config.owner_email",
  "9. Restore a paused free-tier project",
] as const;
const LATER = "Later (CAL-028)";

interface Section {
  heading: string;
  body: string;
}

function guide(): string {
  const abs = join(REPO, GUIDE);
  if (!existsSync(abs)) throw new Error(`${GUIDE} does not exist`);
  return readFileSync(abs, "utf8");
}

/** Every `## ` section, its heading text and the body up to the next one. */
function sections(text: string): Section[] {
  const out: Section[] = [];
  for (const line of text.split(/\r?\n/)) {
    const h = /^## (.*)$/.exec(line);
    if (h) {
      out.push({ heading: (h[1] ?? "").trim(), body: "" });
    } else if (out.length > 0) {
      const last = out[out.length - 1] as Section;
      last.body += `${line}\n`;
    }
  }
  return out;
}

function section(heading: string): string {
  const found = sections(guide()).filter((s) => s.heading === heading);
  if (found.length !== 1) {
    throw new Error(
      `${GUIDE}: expected one "## ${heading}", found ${found.length}`,
    );
  }
  return (found[0] as Section).body;
}

/** The step whose number is `k` (1-based). */
const step = (k: number) => section(STEPS[k - 1] as string);

/** Lines of `body` mentioning `scope`, case-insensitively. */
function linesWith(body: string, scope: string): string[] {
  return body
    .split("\n")
    .filter((l) => l.toLowerCase().includes(scope.toLowerCase()));
}

/**
 * CAL-104 Contract Block 3: every run of whitespace becomes one space,
 * trimmed. The guide is hard-wrapped, so a reflow must not break a needle.
 */
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

/** CAL-104 Contract Block 3: `body` split on blank lines, each `flat`. */
function paragraphs(body: string): string[] {
  return body
    .split(/\n[ \t]*\n/)
    .map(flat)
    .filter((p) => p.length > 0);
}

/** Group 1 of every match of `re` (which must carry the `g` flag) in `s`. */
const captures = (s: string, re: RegExp) =>
  [...s.matchAll(re)].map((m) => m[1] ?? "");

/** Every backticked span in `s`, in order. */
const spans = (s: string) => captures(s, /`([^`]*)`/g);

/**
 * CAL-104 R-1: `flat(s)` cut at every `. `, so a second value added to the
 * same sentence is read with the first.
 */
const sentences = (s: string) => flat(s).split(". ");

/**
 * CAL-104 R-1: the list item each line containing `scope` (case-insensitive)
 * opens - that line plus every following line up to the next list item
 * (`- `, `* `, `+ ` or `1. `), a blank line, or the end of `body` - `flat`.
 * A hard-wrapped continuation of the entry is read with it.
 */
function listItems(body: string, scope: string): string[] {
  const lines = body.split("\n");
  const out: string[] = [];
  lines.forEach((line, i) => {
    if (!line.toLowerCase().includes(scope.toLowerCase())) return;
    const item = [line];
    for (const next of lines.slice(i + 1)) {
      if (next.trim() === "" || /^\s*(?:[-*+]|\d+\.)\s/.test(next)) break;
      item.push(next);
    }
    out.push(flat(item.join("\n")));
  });
  return out;
}

/** How many times `needle` occurs in `s`. */
const mentions = (s: string, needle: string) => s.split(needle).length - 1;

interface Fence {
  /** The word after the opening fence: `sql`, `sh`, or "" for none. */
  tag: string;
  code: string;
  /** Everything in the text before this block's opening fence. */
  before: string;
}

/** Every fenced code block in `text`, at any indentation, in order. */
function fences(text: string): Fence[] {
  const out: Fence[] = [];
  const lines = text.split("\n");
  let open: { tag: string; at: number } | null = null;
  lines.forEach((line, i) => {
    const mark = /^\s*```\s*(\S*)\s*$/.exec(line);
    if (mark === null) return;
    if (open === null) {
      open = { tag: mark[1] ?? "", at: i };
      return;
    }
    out.push({
      tag: open.tag,
      code: lines.slice(open.at + 1, i).join("\n"),
      before: lines.slice(0, open.at).join("\n"),
    });
    open = null;
  });
  return out;
}

/** CAL-179: the content of every `sql` block - "a statement" in the criteria. */
const sqlBlocks = (text: string) =>
  fences(text)
    .filter((f) => f.tag === "sql")
    .map((f) => f.code);

/** `text` with each fenced block replaced by a blank line, bold marks off. */
const proseOf = (text: string) =>
  text.replace(/^\s*```[\s\S]*?^\s*```\s*$/gm, "\n\n").replaceAll("**", "");

/**
 * CAL-179: the top-level numbered items of a section, in order, without their
 * markers. An item runs from a line matching `^\d+\. ` up to the next such
 * line or the first non-blank line that is not indented. No indentation width
 * is assumed: the continuation of `10.` is one column wider than that of `1.`.
 */
function numberedItems(body: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of body.split("\n")) {
    if (/^\d+\. /.test(line)) {
      out.push(`${line.replace(/^\d+\. /, "")}\n`);
      inside = true;
    } else if (/^\S/.test(line)) {
      inside = false;
    } else if (inside) {
      out[out.length - 1] += `${line}\n`;
    }
  }
  return out;
}

/** The bold text an item opens with, or "" when it opens with none. */
const titleOf = (item: string) => /^\*\*(.+?)\*\*/.exec(flat(item))?.[1] ?? "";

/** An item's prose as one line, its bold title and its code blocks left out. */
const stepProse = (item: string) =>
  flat(proseOf(item.replace(/^\*\*[\s\S]+?\*\*/, "")));

describe("the section reader (instrument control)", () => {
  test("splits on `## ` headings only, not on `###` or prose", () => {
    const s = sections("intro\n## A\none\n### sub\ntwo\n## B\nthree\n");
    expect(s.map((x) => x.heading)).toEqual(["A", "B"]);
    expect(s[0]?.body).toContain("### sub");
  });
});

describe("docs/wiki/deployment.md: the one-time steps, in order (AC-4)", () => {
  test("the numbered `##` headings are exactly the nine steps, in Block 3's order", () => {
    const numbered = sections(guide())
      .map((s) => s.heading)
      .filter((h) => /^\d+\. /.test(h));
    expect(numbered).toEqual([...STEPS]);
  });

  test("a closing `## Later (CAL-028)` section follows step 9", () => {
    const headings = sections(guide()).map((s) => s.heading);
    expect(headings).toContain(LATER);
    expect(headings.indexOf(LATER)).toBeGreaterThan(headings.indexOf(STEPS[8]));
  });

  test("step 1 says where the database password is set and reset", () => {
    expect(step(1)).toMatch(/database password/i);
    expect(step(1)).toMatch(/reset/i);
  });

  test("step 2 creates the Pages project by uploading assets, not by connecting Git", () => {
    expect(step(2)).toMatch(/upload assets/i);
  });

  test("step 3 gives the JavaScript origin, the Supabase callback as redirect URI, the Google provider, Site URL and Redirect URLs", () => {
    const s = step(3);
    expect(s).toMatch(/javascript origin/i);
    expect(s).toContain("https://<project-ref>.supabase.co/auth/v1/callback");
    expect(s).toMatch(/google provider/i);
    expect(s).toMatch(/site url/i);
    expect(s).toMatch(/redirect urls/i);
  });

  test("step 3's Redirect URLs entry is exactly `https://<pages-origin>/**` and nothing else (CAL-104 AC-2)", () => {
    const items = listItems(step(3), "**Redirect URLs**");
    expect(
      items.length,
      "step 3 has not exactly one **Redirect URLs** entry",
    ).toBe(1);
    expect(spans(items[0] as string)).toEqual(["https://<pages-origin>/**"]);
  });

  test("step 4 sets the Gemini key as a function secret", () => {
    expect(step(4)).toContain(GEMINI);
  });

  // Block 3, amended 2026-10-30 (Return 1): with `supabase link` gone the
  // token serves `functions deploy` only, so Edge Functions read-write is the
  // one permission pinned. Migrations, Connection Pooling and Project Settings
  // were pinned for `link`/`db push --linked` and are no longer asserted
  // either way: the full measured list is the first green deploy's to give.
  test("step 5 grants the scoped token Edge Functions: read-write", () => {
    const lines = linesWith(step(5), "Edge Functions");
    expect(lines.length, "no line names Edge Functions").toBeGreaterThan(0);
    expect(lines.some((l) => /read[- ]write/i.test(l))).toBe(true);
  });

  test("no numbered step tells the owner the deploy runs `supabase link` (Return 1)", () => {
    const offenders = STEPS.filter((h) => /supabase link/i.test(section(h)));
    expect(offenders).toEqual([]);
  });

  test("step 5 scopes the token to one project and grants nothing else", () => {
    expect(step(5)).toMatch(/one project|single project/i);
    expect(step(5)).toMatch(/\bnone\b/i);
  });

  test("step 6 creates the API token with Cloudflare Pages: Edit and finds the account ID", () => {
    const s = step(6);
    expect(
      linesWith(s, "Cloudflare Pages").some((l) => /\bEdit\b/.test(l)),
    ).toBe(true);
    expect(s).toMatch(/account id/i);
  });

  test("step 7 gives the `production` environment (its pinned heading) a `main` branch rule, the four secrets and the six variables", () => {
    const s = step(7);
    expect(s).toMatch(/\bbranch/i);
    expect(s).toMatch(/\bmain\b/);
    for (const name of [
      n("CLOUDFLARE", "API", "TOKEN"),
      n("CLOUDFLARE", "ACCOUNT", "ID"),
      n("SUPABASE", "ACCESS", "TOKEN"),
      n("SUPABASE", "DB", "PASSWORD"),
      "SUPABASE_PROJECT_REF",
      "SUPABASE_POOLER_HOST",
      "CLOUDFLARE_PAGES_PROJECT",
      "VITE_SUPABASE_URL",
      "VITE_SUPABASE_ANON_KEY",
      "VITE_OWNER_EMAIL",
    ]) {
      expect(s, `step 7 does not name ${name}`).toContain(name);
    }
  });

  test('step 7\'s branch rule is `main` itself: every "branch rule" the step states is `main` (CAL-104 AC-1)', () => {
    const stated = sentences(step(7))
      .filter((sentence) => /\bbranch rule\b/i.test(sentence))
      .flatMap((sentence) => spans(sentence));
    expect(stated).toEqual(["main"]);
  });

  test("step 7 says never to use the `service_role` key, in the paragraph about the anon key (CAL-104 AC-3)", () => {
    const hits = paragraphs(step(7)).filter((p) => p.includes("service_role"));
    expect(
      hits.length,
      "step 7 has not exactly one paragraph naming service_role",
    ).toBe(1);
    const p = hits[0] as string;
    expect(p).toContain("**Never use the `service_role` key here**");
    expect(p).toMatch(/\banon\b[^.]*\bkey\b/i);
    const named = mentions(p, "service_role");
    expect(named, "that paragraph names service_role more than once").toBe(1);
  });

  test("step 7 says the pooler host comes from the dashboard's Session pooler, on the line that names SUPABASE_POOLER_HOST", () => {
    const lines = linesWith(step(7), "SUPABASE_POOLER_HOST");
    expect(lines.length, "no line names SUPABASE_POOLER_HOST").toBeGreaterThan(
      0,
    );
    expect(lines.some((l) => /session pooler/i.test(l))).toBe(true);
  });

  test("step 8 sets app_config.owner_email with SQL in the SQL editor, the email as a placeholder", () => {
    const s = step(8);
    expect(s).toContain("app_config");
    expect(s).toContain("owner_email");
    expect(s).toMatch(/sql editor/i);
    expect(s).toMatch(/<[^<>\s]+>/);
  });

  test("step 9 says how to restore a paused free-tier project", () => {
    expect(step(9)).toMatch(/paused/i);
    expect(step(9)).toMatch(/restore/i);
  });
});

describe("docs/wiki/deployment.md: VAPID and Vault are CAL-028's (AC-4)", () => {
  test("the Later (CAL-028) section names the three VAPID secrets and Vault", () => {
    const s = section(LATER);
    for (const name of [
      "VAPID_PUBLIC_KEY",
      n("VAPID", "PRIVATE", "KEY"),
      "VAPID_SUBJECT",
    ]) {
      expect(s, `Later does not name ${name}`).toContain(name);
    }
    expect(s).toMatch(/vault/i);
  });

  test("no numbered step mentions VAPID or Vault", () => {
    const offenders = STEPS.filter((h) => /vapid|vault/i.test(section(h)));
    expect(offenders).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// CAL-179: the reminders section as a procedure, and the purge section's use
// of the same key. Statements, titles and names are compared exactly. What the
// guide SAYS is oracle-free: each matcher below looks for the names and the
// relation that must share a sentence, never for the wording, and has a
// control sentence that says the opposite or omits a name.
// ---------------------------------------------------------------------------

const PURGE = "Later (CAL-178): the screenshot purge";
const PUBLIC = "VAPID_PUBLIC_KEY";
const VITE_PUBLIC = "VITE_VAPID_PUBLIC_KEY";

/** Block 2: the bold titles of the ten steps, exactly, in order. */
const REMINDER_STEPS = [
  "See what is already there.",
  "Make one VAPID key pair.",
  "Set the three function secrets.",
  "Set the public key as a GitHub environment variable.",
  "Deploy again.",
  "Add the Vault entry `send_reminders_key`.",
  "Subscribe a device.",
  "Last: add the Vault entry `send_reminders_url`.",
  "Read the function's answer.",
  "Make a real reminder arrive.",
];

/** Step `k` (1-based) of a section, or "" when the section has no such step. */
const itemOf = (heading: string, k: number) =>
  numberedItems(section(heading))[k - 1] ?? "";

/** Blocks 2 and 3: the statement that saves a function's URL in Vault. */
const createUrl = (fn: string, entry: string) =>
  flat(`
    with typed(url) as (
      values ('https://<project-ref>.supabase.co/functions/v1/${fn}')
    )
    select vault.create_secret(url, '${entry}') is not null as created
    from typed
    where url ~ '^https://[a-z0-9]+\\.supabase\\.co/functions/v1/${fn}$'
      and not exists (
        select 1 from vault.secrets where name = '${entry}'
      );`);

const DELETE_URL =
  "delete from vault.secrets where name = 'send_reminders_url';";

/** Whether a statement writes a Vault entry, whichever one. */
const writesVault = (sql: string) =>
  /\b(?:create_secret|update_secret)\b|\binsert\s+into\s+vault\b/i.test(sql);

const createsReminderUrl = (sql: string) =>
  writesVault(sql) && sql.includes("send_reminders_url");

/** Block 2, step 2: the key command. Two spaces after `public`: never `flat` it. */
const KEY_COMMAND = `node -e "const c=require('node:crypto');const k=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'jwk'});const b=(s)=>Buffer.from(s,'base64url');console.log('public  '+Buffer.concat([Buffer.from([4]),b(k.x),b(k.y)]).toString('base64url'));console.log('private '+k.d)"`;

/** R-1: a statement names the view that holds secrets in the clear, or its column. */
const readsSecret = (sql: string) => /\bdecrypted_secrets?\b/i.test(sql);

/**
 * R-1: a statement may read a decrypted secret only to answer whether it
 * matches a pattern. The whole statement is compared, string literals blanked,
 * so `*`, a second column and a table alias are refused too.
 */
const onlyMatchesSecret = (sql: string) =>
  flat(sql.replace(/'[^']*'/g, "''")) ===
  "select decrypted_secret ~ '' as ok from vault.decrypted_secrets where name = '';";

/** A sentence says the secret VAPID_PUBLIC_KEY holds the same key. */
const saysSameKey = (prose: string) =>
  sentences(prose).some(
    (s) =>
      spans(s).includes(PUBLIC) &&
      /\b(?:same|identical|equal)\b/i.test(s) &&
      !/\b(?:not|never)\s+(?:\w+\s+)?(?:same|identical|equal)\b/i.test(s),
  );

/** A sentence names the environment `production`. */
const saysProduction = (prose: string) =>
  sentences(prose).some(
    (s) => /\benvironments?\b/i.test(s) && /\bproduction\b/.test(s),
  );

/** A sentence says the value has an effect only from the next deploy or build. */
const saysOnlyAfterDeploy = (prose: string) =>
  sentences(prose).some(
    (s) =>
      /\b(?:nothing|effect|changes?|compiled|baked|read|sees?|reach(?:es)?|picks?)\b/i.test(
        s,
      ) &&
      /\b(?:until|next|not before|only (?:when|after|once|at|with|by))\b/i.test(
        s,
      ) &&
      /\b(?:re)?(?:deploy(?:s|ed|ment)?|builds?|built)\b/i.test(s),
  );

/** A paragraph is about an answer that is NOT 200. */
const saysNot200 = (paragraph: string) =>
  /\b(?:but|not|than|except|unless|isn't|from)\b[^.,;:]{0,25}\b200\b/i.test(
    paragraph,
  ) ||
  (/\b200\b/.test(paragraph) &&
    /\b(?:any other|anything else|otherwise)\b/i.test(paragraph));

/** A sentence says `send_reminders_url` is not needed, read or used. */
const saysUrlNotNeeded = (prose: string) =>
  sentences(prose).some(
    (s) =>
      spans(s).includes("send_reminders_url") &&
      /\b(?:not|never|doesn't|isn't)\s+(?:\w+\s+)?(?:need|use|read|require|depend)(?:s|d|ed)?\b|\bwithout\b|\bno need\b/i.test(
        s,
      ),
  );

/** Every step number `s` refers to: "step 6", "steps 2 and 6", "steps 2-6". */
const stepNumbers = (s: string) =>
  captures(
    s,
    /\bsteps?\s+(\d+(?:\s*(?:,|and|or|to|through|-|–)\s*(?:and\s+|or\s+)?\d+)*)/gi,
  ).flatMap((list) => list.match(/\d+/g) ?? []);

/** Block 5: whatever in `body` sends the reader to a story file. */
const storyPointers = (body: string) =>
  flat(body)
    .replaceAll("Later (CAL-178)", "")
    .match(/\bstor(?:y|ies)\b|docs\/backlog|\bCAL-\d+/gi) ?? [];

/** A sentence says reminders add a seventh variable, and where. */
const saysSeventhVariable = (prose: string) =>
  sentences(prose).some(
    (s) =>
      s.includes(LATER) &&
      /\bremind/i.test(s) &&
      /\b(?:seventh|7th)\b/i.test(s) &&
      /\bvariable\b/i.test(s),
  );

describe("the item and statement readers (instrument controls, CAL-179)", () => {
  const body = [
    "intro",
    "",
    "1. **One.** text",
    "   continued",
    "",
    "   ```sql",
    "   select 1;",
    "   ```",
    "",
    "   - a nested bullet",
    "     1. a nested number",
    "",
    "2. **Two",
    "   words.** then",
    "",
    "   ```sh",
    "   echo select 2;",
    "   ```",
    "10. **Ten.** last",
    "",
    "    ```sql",
    "    select 10;",
    "    ```",
    "",
    "    its own end",
    "",
    "A paragraph after the list.",
    "",
    "    indented, after the list",
    "",
    "```sql",
    "select 99;",
    "```",
    "",
  ].join("\n");

  test("the item reader keeps nested lists, blank lines and item 10's wider indent, and stops at the paragraph after the list", () => {
    const items = numberedItems(body);
    expect(items.map(titleOf)).toEqual(["One.", "Two words.", "Ten."]);
    expect(items[0]).toContain("a nested bullet");
    expect(items[0]).toContain("1. a nested number");
    expect(items[2]).toContain("select 10;");
    expect(items[2]).toContain("its own end");
    expect(items[2]).not.toContain("after the list");
    expect(items[2]).not.toContain("select 99;");
  });

  test("the statement reader returns `sql` blocks at any indent, and never a block with another tag", () => {
    expect(sqlBlocks(body).map(flat)).toEqual([
      "select 1;",
      "select 10;",
      "select 99;",
    ]);
  });

  test("a step's prose leaves out its title and every code block", () => {
    expect(numberedItems(body).map(stepProse)).toEqual([
      "text continued - a nested bullet 1. a nested number",
      "then",
      "last its own end",
    ]);
  });

  test("only a statement that writes the entry counts as creating `send_reminders_url`", () => {
    expect(
      createsReminderUrl(createUrl("send-reminders", "send_reminders_url")),
    ).toBe(true);
    expect(createsReminderUrl(DELETE_URL)).toBe(false);
    expect(
      createsReminderUrl(
        createUrl("purge-screenshots", "purge_screenshots_url"),
      ),
    ).toBe(false);
  });
});

describe("docs/wiki/deployment.md: no secret on screen, and the key command as pinned (CAL-179 R-1)", () => {
  const FROM = "from vault.decrypted_secrets";
  const WHERE = "where name = 'k';";

  test("every statement that reads a decrypted secret only matches it against a pattern, in both sections", () => {
    const shape = `select decrypted_secret ~ '^a+$' as ok\n${FROM}\n${WHERE}`;
    expect(onlyMatchesSecret(shape)).toBe(true);
    for (const shows of [
      `select decrypted_secret ${FROM} ${WHERE}`,
      `select decrypted_secret as ok ${FROM} ${WHERE}`,
      `select * ${FROM} ${WHERE}`,
      `select s ${FROM} s ${WHERE}`,
      `select decrypted_secret ~ '^a+$' as ok, decrypted_secret ${FROM} ${WHERE}`,
    ]) {
      expect(readsSecret(shows), shows).toBe(true);
      expect(onlyMatchesSecret(shows), shows).toBe(false);
    }

    for (const heading of [LATER, PURGE]) {
      const reading = sqlBlocks(section(heading)).filter(readsSecret);
      expect(
        reading.length,
        `"${heading}" has no such statement`,
      ).toBeGreaterThan(0);
      expect(
        reading.filter((s) => !onlyMatchesSecret(s)).map(flat),
        `"${heading}" has a statement that can show a secret`,
      ).toEqual([]);
    }
  });

  test("step 2's one command is the contract's key command, character for character", () => {
    const commands = fences(itemOf(LATER, 2)).filter((f) => f.tag !== "sql");
    expect(commands.map((f) => f.code.trim())).toEqual([KEY_COMMAND]);
  });
});

describe("what the prose matchers accept and refuse (control sentences, CAL-179)", () => {
  const cases: [string, (s: string) => unknown, string, string[]][] = [
    [
      "the same public key",
      saysSameKey,
      `Use the same public key as the secret \`${PUBLIC}\`.`,
      [
        `Use the same public key as \`${VITE_PUBLIC}\`.`,
        `It is not the same key as the secret \`${PUBLIC}\`.`,
        `Set the secret \`${PUBLIC}\` too.`,
      ],
    ],
    [
      "the environment production",
      saysProduction,
      "Settings → Environments → production → Environment variables.",
      [
        "Set it as a variable at repository level.",
        "Add it to the environment `preview`.",
      ],
    ],
    [
      "no effect before a deploy",
      saysOnlyAfterDeploy,
      "Nothing changes until the site is built again.",
      [
        "It takes effect at once, without a deploy.",
        "Run the workflow and wait until the deploy is green.",
        "The value is compiled into the build.",
      ],
    ],
    [
      "an answer that is not 200",
      saysNot200,
      "On anything but 200, stop the job first, then look:",
      [
        "When the answer is 200, run this:",
        "Expected: a row less than two minutes old with `status_code = 200`.",
        "On any failure, run this:",
      ],
    ],
    [
      "the purge does not need the reminder URL",
      saysUrlNotNeeded,
      "It does not need `send_reminders_url`.",
      [
        "It needs `send_reminders_url` first.",
        "It does not need `purge_screenshots_url`.",
      ],
    ],
    [
      "a seventh variable, and where",
      saysSeventhVariable,
      `Reminders add a seventh variable: see "${LATER}" below.`,
      [
        `Reminders are set up in "${LATER}" below.`,
        "Reminders add a seventh variable, described below.",
        `Reminders add no variable: see "${LATER}".`,
      ],
    ],
  ];

  test.each(cases)("%s", (_fact, says, accepted, refused) => {
    expect(says(accepted), accepted).toBe(true);
    for (const s of refused) expect(says(s), s).toBe(false);
  });

  test("step numbers are read from a single reference, a list and a range", () => {
    expect(stepNumbers(`do step 6 of "${LATER}"`)).toEqual(["6"]);
    expect(stepNumbers("do steps 2, 3 and 6")).toEqual(["2", "3", "6"]);
    expect(stepNumbers("do steps 2 to 6")).toEqual(["2", "6"]);
  });

  test("a pointer to a story is found; the purge heading and the word history are not one", () => {
    expect(storyPointers("see CAL-028's story")).toEqual(["CAL-028", "story"]);
    expect(storyPointers("in docs/backlog")).toEqual(["docs/backlog"]);
    expect(storyPointers("see Later\n(CAL-178)")).toEqual([]);
    expect(storyPointers("the shell's history")).toEqual([]);
  });
});

describe("docs/wiki/deployment.md: the reminders section is a procedure (CAL-179 AC-3, AC-4, AC-5, AC-7)", () => {
  test("its numbered steps are exactly the ten, in the order that leaves `send_reminders_url` until a device is subscribed (AC-3)", () => {
    expect(numberedItems(section(LATER)).map(titleOf)).toEqual(REMINDER_STEPS);
  });

  test("only step 8 holds a statement that creates `send_reminders_url` (AC-3)", () => {
    const creating = numberedItems(section(LATER)).flatMap((item, i) =>
      sqlBlocks(item)
        .filter(createsReminderUrl)
        .map(() => i + 1),
    );
    expect(creating).toEqual([8]);
    // Nor does a block outside the steps, before or after the list.
    expect(sqlBlocks(section(LATER)).filter(createsReminderUrl)).toHaveLength(
      1,
    );
  });

  test("step 3 names the three function secrets (AC-4)", () => {
    // Whole backticked names: VITE_VAPID_PUBLIC_KEY contains VAPID_PUBLIC_KEY.
    expect(spans(stepProse(itemOf(LATER, 3)))).toEqual(
      expect.arrayContaining([
        PUBLIC,
        n("VAPID", "PRIVATE", "KEY"),
        "VAPID_SUBJECT",
      ]),
    );
  });

  test("step 4 names VITE_VAPID_PUBLIC_KEY and says it holds the same key as the secret VAPID_PUBLIC_KEY, from one pair (AC-4)", () => {
    const prose = stepProse(itemOf(LATER, 4));
    expect(spans(prose)).toContain(VITE_PUBLIC);
    expect(saysSameKey(prose), `step 4 says: ${prose}`).toBe(true);
    expect(prose).toMatch(/\bpair\b|\bstep 2\b/i);
  });

  test("step 4 puts the variable in the environment `production` (AC-4)", () => {
    const prose = stepProse(itemOf(LATER, 4));
    expect(saysProduction(prose), `step 4 says: ${prose}`).toBe(true);
  });

  test("step 4 or 5 says the variable has no effect until the site is deployed again (AC-4)", () => {
    const prose = [4, 5].map((k) => stepProse(itemOf(LATER, k)));
    expect(
      prose.some(saysOnlyAfterDeploy),
      `steps 4 and 5 say: ${prose.join(" | ")}`,
    ).toBe(true);
  });

  test("step 8's statement saves the URL only in its exact shape and only when no such entry exists (AC-5)", () => {
    expect(sqlBlocks(itemOf(LATER, 8)).filter(writesVault).map(flat)).toEqual([
      createUrl("send-reminders", "send_reminders_url"),
    ]);
  });

  test("step 9 gives the statement that deletes `send_reminders_url`, for an answer that is not 200 (AC-5)", () => {
    const deleting = fences(itemOf(LATER, 9)).filter(
      (f) => f.tag === "sql" && /\bdelete\b/i.test(f.code),
    );
    expect(deleting.map((f) => flat(f.code))).toEqual([DELETE_URL]);
    // The paragraph that leads into the statement says when to run it.
    const lead = paragraphs(proseOf(deleting[0]?.before ?? "")).at(-1) ?? "";
    expect(saysNot200(lead), `it is introduced by: ${lead}`).toBe(true);
  });

  test("it does not send the reader to a story file (AC-7)", () => {
    expect(storyPointers(section(LATER))).toEqual([]);
  });

  test('step 7 of the guide says reminders add a seventh variable and names "Later (CAL-028)" (AC-7)', () => {
    // That it does so without "VAPID" or "Vault" is the last case of this file's
    // CAL-030 block, "no numbered step mentions VAPID or Vault".
    expect(
      saysSeventhVariable(proseOf(step(7))),
      "no sentence of step 7 says so",
    ).toBe(true);
  });
});

describe("docs/wiki/deployment.md: the purge section does not need `send_reminders_url` (CAL-179 AC-6)", () => {
  test("no statement in it names `send_reminders_url`", () => {
    const statements = sqlBlocks(section(PURGE)).map(flat);
    expect(statements.length, "no statement was read").toBeGreaterThan(0);
    expect(statements.filter((s) => s.includes("send_reminders_url"))).toEqual(
      [],
    );
  });

  test("it says the purge does not need `send_reminders_url`", () => {
    expect(
      saysUrlNotNeeded(proseOf(section(PURGE))),
      "no sentence says so",
    ).toBe(true);
  });

  test("step 3 looks for the key and the purge URL, and expects `send_reminders_key` alone", () => {
    const item = itemOf(PURGE, 3);
    expect(
      sqlBlocks(item)
        .flatMap((s) => captures(s, /'([^']*)'/g))
        .sort(),
    ).toEqual(["purge_screenshots_url", "send_reminders_key"]);
    const expected = sentences(proseOf(item)).filter((s) =>
      /\bexpected\b/i.test(s),
    );
    expect(expected.flatMap(spans)).toEqual(["send_reminders_key"]);
  });

  test("step 3 sends a reader without the key to step 6 of the reminders section and to no other step", () => {
    const all = sentences(proseOf(itemOf(PURGE, 3)));
    const pointing = all.filter((s) => s.includes(LATER));
    expect(pointing.flatMap(stepNumbers)).toEqual(["6"]);
    expect(pointing.join(" ")).toMatch(
      /\b(?:missing|absent|not (?:there|listed|shown)|isn't (?:there|listed|shown)|no rows?)\b/i,
    );
  });

  test("step 4 creates `purge_screenshots_url` from a typed project ref, under the same two conditions", () => {
    expect(sqlBlocks(itemOf(PURGE, 4)).filter(writesVault).map(flat)).toEqual([
      createUrl("purge-screenshots", "purge_screenshots_url"),
    ]);
  });
});
