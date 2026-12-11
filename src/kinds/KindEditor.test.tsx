import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from "vitest";
import type { Result } from "../data/result";
import type { Kind } from "../data/rows";
import type { CalendarDb } from "../sync/db";
import type { Drain } from "../sync/drain";
import { createOutboxKindActions, type KindActions } from "../sync/kindActions";
import { at, kind as cachedKind, ev, freshDb } from "../test/cache-fixtures";
import { NOW, NOW_TS, opsWithoutSeq } from "../test/outbox-fixtures";
import { ToastHost, ToastProvider } from "../ui/Toast";
import { KindEditor } from "./KindEditor";

vi.mock(
  "../lib/supabase",
  async () => (await import("../test/supabase-mock")).supabaseModule,
);

// CAL-007 AC-2..AC-6, Contract Block 5. KindEditor is rendered directly with
// a hand-written KindActions fake (Block 8); the repository behind the real
// actions is kindActions.test.ts's business.
//
// Oracles. Copy is quoted from the Contract (voice.md). Every contrast number
// is READ OUT: the chip-text ratios of palette colours from CAL-006's table
// (colour.test.ts, PALETTE and CONTROLS); the against-background ratios, the
// custom-colour ratios and the Block 1 hexes (#858585, #757575, #7EB4F1)
// from RED's standalone re-derivation, recorded in the story's handoff. None
// is computed here from src/domain/colour.

const STAMP = "2026-10-16T08:00:00.000001+00:00";

function kind(
  n: number,
  name: string,
  colorLight: string,
  colorDark: string,
  extra: Partial<Kind> = {},
): Kind {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    name,
    colorLight,
    colorDark,
    sortOrder: n,
    isDefault: true,
    deletedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  };
}

const MOVIES = kind(1, "Movies", "#7E3FB8", "#CFA8F0");
const ENTERTAINMENT = kind(2, "Entertainment", "#BD8200", "#F5CC6A");
const GYM = kind(8, "Gym", "#2E7D32", "#9BD69B");
// Custom on both sides, so both hex inputs are showing when it opens.
const CLIMBING = kind(12, "Climbing", "#1565C0", "#7EB4F1", {
  isDefault: false,
});
const KINDS = [MOVIES, GYM, CLIMBING];

const PALETTE_NAMES = [
  "Movies",
  "Entertainment",
  "Flights",
  "Hotel stays",
  "Other travel",
  "Restaurant reservations",
  "Birthdays",
  "Gym",
  "Work / meetings",
  "Appointments",
  "Social / personal",
  "Custom…",
];

const PALETTE_LIGHTS = [
  "#7E3FB8",
  "#BD8200",
  "#0B6E80",
  "#5147C9",
  "#0D7265",
  "#BF4A17",
  "#C2185B",
  "#2E7D32",
  "#2A5BD7",
  "#7D5234",
  "#5E7114",
];

type FakeActions = {
  addKind: Mock<KindActions["addKind"]>;
  updateKind: Mock<KindActions["updateKind"]>;
  deleteKind: Mock<KindActions["deleteKind"]>;
};

function fakeActions(): FakeActions {
  return {
    addKind: vi.fn<KindActions["addKind"]>(async (input) => ({
      status: "ok",
      row: {
        ...kind(99, input.name, input.colorLight, input.colorDark),
        ...input,
      },
    })),
    updateKind: vi.fn<KindActions["updateKind"]>(async (k, patch) => ({
      status: "ok",
      row: { ...k, ...patch },
    })),
    deleteKind: vi.fn<KindActions["deleteKind"]>(async (k) => ({
      status: "ok",
      row: { ...k, deletedAt: STAMP },
    })),
  };
}

function renderEditor(
  props: { kind: Kind | null; kinds?: Kind[]; actions?: FakeActions } = {
    kind: GYM,
  },
) {
  const user = userEvent.setup();
  const actions = props.actions ?? fakeActions();
  const onClose = vi.fn<() => void>();
  render(
    <MemoryRouter>
      <ToastProvider>
        <KindEditor
          open
          kind={props.kind}
          kinds={props.kinds ?? KINDS}
          onClose={onClose}
          actions={actions}
        />
        <ToastHost />
      </ToastProvider>
    </MemoryRouter>,
  );
  const title = props.kind === null ? "Add kind" : `Edit ${props.kind.name}`;
  const dialog = screen.getByRole("dialog", { name: title });
  return { user, actions, onClose, dialog };
}

const group = (theme: "Light" | "Dark") =>
  screen.getByRole("radiogroup", { name: `${theme} theme colour` });
const radio = (theme: "Light" | "Dark", name: string) =>
  within(group(theme)).getByRole("radio", { name });
const hexInput = (theme: "Light" | "Dark") =>
  within(group(theme)).getByRole("textbox", { name: "Hex" });
const nameInput = () => screen.getByRole("textbox", { name: "Name" });
const saveButton = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Save" });

function preview(theme: "light" | "dark"): string {
  const p = document.querySelector(`p[data-preview="${theme}"]`);
  if (p === null) throw new Error(`no <p data-preview="${theme}">`);
  return p.textContent ?? "";
}

/** The radios of one group whose aria-checked is "true", by name. */
function checked(theme: "Light" | "Dark"): string[] {
  return within(group(theme))
    .getAllByRole("radio")
    .filter((r) => r.getAttribute("aria-checked") === "true")
    .map((r) => r.getAttribute("aria-label") ?? r.textContent ?? "");
}

async function replaceText(
  user: ReturnType<typeof userEvent.setup>,
  input: HTMLElement,
  text: string,
) {
  await user.clear(input);
  await user.type(input, text);
}

// --- the form ---------------------------------------------------------------

describe("the editor's fields (Block 5)", () => {
  it('is a dialog titled "Edit {name}" with the name field holding the kind\'s name, at most 32 characters', () => {
    renderEditor({ kind: GYM });
    expect(nameInput()).toHaveValue("Gym");
    expect(nameInput()).toHaveAttribute("maxlength", "32");
  });

  it('is titled "Add kind" with an empty name for a new kind', () => {
    renderEditor({ kind: null });
    expect(nameInput()).toHaveValue("");
  });

  it("offers the eleven palette colours and Custom… as radios in each theme's group, in palette order", () => {
    renderEditor({ kind: GYM });
    for (const theme of ["Light", "Dark"] as const) {
      const radios = within(group(theme)).getAllByRole("radio");
      expect(
        radios.map((r) => r.getAttribute("aria-label") ?? r.textContent),
      ).toStrictEqual(PALETTE_NAMES);
    }
  });

  it("checks the palette radio matching the kind's colour in each theme, and only that one", () => {
    renderEditor({ kind: GYM });
    expect(checked("Light")).toStrictEqual(["Gym"]);
    expect(checked("Dark")).toStrictEqual(["Gym"]);
  });

  it("matches a palette colour stored in lower case", () => {
    renderEditor({
      kind: kind(5, "Shows", "#bd8200", "#f5cc6a"),
      kinds: [kind(5, "Shows", "#bd8200", "#f5cc6a")],
    });
    expect(checked("Light")).toStrictEqual(["Entertainment"]);
    expect(checked("Dark")).toStrictEqual(["Entertainment"]);
  });

  it("checks Custom… and shows the hex and a colour picker when the colour is not a palette one", () => {
    renderEditor({ kind: CLIMBING });
    expect(checked("Light")).toStrictEqual(["Custom…"]);
    expect(checked("Dark")).toStrictEqual(["Custom…"]);
    expect(hexInput("Light")).toHaveValue("#1565C0");
    expect(hexInput("Dark")).toHaveValue("#7EB4F1");
    const picker = within(group("Light")).getByLabelText("Pick a colour");
    expect(picker).toHaveAttribute("type", "color");
  });

  it("shows no hex input while a palette colour is checked", () => {
    renderEditor({ kind: GYM });
    expect(
      within(group("Light")).queryByRole("textbox", { name: "Hex" }),
    ).toBeNull();
  });

  it("pressing Custom… checks it and reveals the hex input holding the current colour", async () => {
    const { user } = renderEditor({ kind: GYM });
    await user.click(radio("Light", "Custom…"));
    expect(checked("Light")).toStrictEqual(["Custom…"]);
    expect(hexInput("Light")).toHaveValue("#2E7D32");
  });

  it("disables Save while the trimmed name is empty", async () => {
    const { user, dialog } = renderEditor({ kind: GYM });
    expect(saveButton(dialog)).toBeEnabled();
    await replaceText(user, nameInput(), "   ");
    expect(saveButton(dialog)).toBeDisabled();
  });

  it("Save is a submit button and Cancel closes without saving", async () => {
    const { user, dialog, actions, onClose } = renderEditor({ kind: GYM });
    expect(saveButton(dialog)).toHaveAttribute("type", "submit");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(actions.updateKind).not.toHaveBeenCalled();
  });
});

// --- AC-2 -------------------------------------------------------------------

describe("renaming a kind (AC-2, Block 5)", () => {
  it("saves only the changed name through updateKind, once, then closes", async () => {
    const { user, dialog, actions, onClose } = renderEditor({ kind: GYM });
    await replaceText(user, nameInput(), "Workouts");
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledTimes(1);
    expect(actions.updateKind).toHaveBeenCalledWith(GYM, { name: "Workouts" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("trims the name it saves", async () => {
    const { user, dialog, actions } = renderEditor({ kind: GYM });
    await replaceText(user, nameInput(), "  Workouts ");
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledWith(GYM, { name: "Workouts" });
  });

  it("an unchanged kind saves an empty patch, and still calls updateKind", async () => {
    const { user, dialog, actions, onClose } = renderEditor({ kind: GYM });
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledTimes(1);
    expect(actions.updateKind).toHaveBeenCalledWith(GYM, {});
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("refuses a name that matches another live kind ignoring case (gym beside Gym) and saves nothing", async () => {
    const { user, dialog, actions, onClose } = renderEditor({ kind: MOVIES });
    await replaceText(user, nameInput(), "gym");
    expect(saveButton(dialog)).toBeEnabled();
    await user.click(saveButton(dialog));
    expect(nameInput()).toHaveAttribute("aria-invalid", "true");
    expect(nameInput()).toHaveAccessibleDescription(
      "You already have a kind called Gym.",
    );
    expect(nameInput()).toHaveFocus();
    expect(actions.updateKind).not.toHaveBeenCalled();
    expect(actions.addKind).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("refuses a name that exactly matches another live kind (Gym beside Gym) and saves nothing", async () => {
    const { user, dialog, actions, onClose } = renderEditor({ kind: MOVIES });
    await replaceText(user, nameInput(), "Gym");
    await user.click(saveButton(dialog));
    expect(nameInput()).toHaveAttribute("aria-invalid", "true");
    expect(nameInput()).toHaveAccessibleDescription(
      "You already have a kind called Gym.",
    );
    expect(nameInput()).toHaveFocus();
    expect(actions.updateKind).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("compares trimmed names: ' Gym ' beside Gym is refused", async () => {
    const { user, dialog, actions } = renderEditor({ kind: MOVIES });
    await replaceText(user, nameInput(), " Gym ");
    await user.click(saveButton(dialog));
    expect(nameInput()).toHaveAccessibleDescription(
      "You already have a kind called Gym.",
    );
    expect(actions.updateKind).not.toHaveBeenCalled();
  });

  it("names the other kind as it is stored, whatever case was typed", async () => {
    const { user, dialog } = renderEditor({ kind: GYM });
    await replaceText(user, nameInput(), "CLIMBING");
    await user.click(saveButton(dialog));
    expect(nameInput()).toHaveAccessibleDescription(
      "You already have a kind called Climbing.",
    );
  });

  it("is not a duplicate of itself: renaming Gym to GYM saves", async () => {
    const { user, dialog, actions, onClose } = renderEditor({ kind: GYM });
    await replaceText(user, nameInput(), "GYM");
    await user.click(saveButton(dialog));
    expect(nameInput()).not.toHaveAttribute("aria-invalid", "true");
    expect(actions.updateKind).toHaveBeenCalledWith(GYM, { name: "GYM" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("marks Save busy while the save is pending", async () => {
    const actions = fakeActions();
    let finish: (r: Result<Kind>) => void = () => {};
    actions.updateKind.mockImplementation(
      () =>
        new Promise<Result<Kind>>((done) => {
          finish = done;
        }),
    );
    const { user, dialog } = renderEditor({ kind: GYM, actions });
    await replaceText(user, nameInput(), "Workouts");
    await user.click(saveButton(dialog));
    expect(saveButton(dialog)).toHaveAttribute("aria-busy", "true");
    finish({ status: "ok", row: { ...GYM, name: "Workouts" } });
  });

  it.each<[string, Result<Kind>]>([
    ["offline", { status: "offline" }],
    ["conflict", { status: "conflict" }],
    ["error", { status: "error", code: "23505", message: "duplicate key" }],
  ])(
    "a save that comes back %s shows the alert strip and keeps the editor open",
    async (_label, result) => {
      const actions = fakeActions();
      actions.updateKind.mockResolvedValue(result);
      const { user, dialog, onClose } = renderEditor({ kind: GYM, actions });
      expect(within(dialog).queryByRole("alert")).toBeNull();
      await replaceText(user, nameInput(), "Workouts");
      await user.click(saveButton(dialog));
      const alert = await within(dialog).findByRole("alert");
      expect(alert).toHaveTextContent(/^Couldn't save\. Try again\.$/);
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog", { name: "Edit Gym" })).toBe(dialog);
    },
  );
});

// --- CAL-092: the submit path -----------------------------------------------
// Earned by the mutants in CAL-092's ## Deferred verifications (DV-1..DV-5);
// every test here passes on arrival against the shipped editor.

describe("the submit path (CAL-092)", () => {
  it("pressing Save prevents the form's own submission (CAL-092 AC-1)", async () => {
    const { user, dialog, actions } = renderEditor({ kind: GYM });
    await replaceText(user, nameInput(), "Workouts");
    const prevented: boolean[] = [];
    const listener = (event: Event) => {
      prevented.push(event.defaultPrevented);
    };
    document.addEventListener("submit", listener);
    try {
      await user.click(saveButton(dialog));
      expect(prevented).toStrictEqual([true]);
      expect(actions.updateKind).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener("submit", listener);
    }
  });

  it("a second press while the add is pending sends nothing more (CAL-092 AC-2)", async () => {
    const actions = fakeActions();
    let finish: (r: Result<Kind>) => void = () => {};
    actions.addKind.mockImplementation(
      () =>
        new Promise<Result<Kind>>((done) => {
          finish = done;
        }),
    );
    const { user, dialog, onClose } = renderEditor({ kind: null, actions });
    await user.type(nameInput(), "Reading");
    await user.click(saveButton(dialog));
    await user.click(saveButton(dialog));
    expect(actions.addKind).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    finish({ status: "ok", row: kind(99, "Reading", "#7E3FB8", "#CFA8F0") });
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(actions.addKind).toHaveBeenCalledTimes(1);
  });

  it("after a refused save, pressing Save again sends it again and closes (CAL-092 AC-3)", async () => {
    const actions = fakeActions();
    actions.updateKind.mockResolvedValueOnce({ status: "offline" });
    const { user, dialog, onClose } = renderEditor({ kind: GYM, actions });
    await replaceText(user, nameInput(), "Workouts");
    await user.click(saveButton(dialog));
    await within(dialog).findByRole("alert");
    expect(onClose).not.toHaveBeenCalled();
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledTimes(2);
    expect(actions.updateKind).toHaveBeenNthCalledWith(1, GYM, {
      name: "Workouts",
    });
    expect(actions.updateKind).toHaveBeenNthCalledWith(2, GYM, {
      name: "Workouts",
    });
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("shows no alert while a save is pending (CAL-092 AC-4)", async () => {
    const actions = fakeActions();
    let finish: (r: Result<Kind>) => void = () => {};
    actions.updateKind.mockImplementation(
      () =>
        new Promise<Result<Kind>>((done) => {
          finish = done;
        }),
    );
    const { user, dialog, onClose } = renderEditor({ kind: GYM, actions });
    await replaceText(user, nameInput(), "Workouts");
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledTimes(1);
    expect(saveButton(dialog)).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    finish({ status: "ok", row: { ...GYM, name: "Workouts" } });
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("shows no alert while the retry of a refused save is pending (CAL-092 AC-4)", async () => {
    const actions = fakeActions();
    let finish: (r: Result<Kind>) => void = () => {};
    actions.updateKind.mockImplementation(
      () =>
        new Promise<Result<Kind>>((done) => {
          finish = done;
        }),
    );
    actions.updateKind.mockResolvedValueOnce({ status: "offline" });
    const { user, dialog, onClose } = renderEditor({ kind: GYM, actions });
    await replaceText(user, nameInput(), "Workouts");
    await user.click(saveButton(dialog));
    await within(dialog).findByRole("alert");
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledTimes(2);
    expect(saveButton(dialog)).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    finish({ status: "ok", row: { ...GYM, name: "Workouts" } });
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});

describe("the opening state and the dark group's Custom… (CAL-093)", () => {
  it("opens with the editor as the only dialog, before Delete is pressed (CAL-093 AC-1)", () => {
    const { dialog, actions } = renderEditor({ kind: GYM });
    expect(screen.getAllByRole("dialog")).toStrictEqual([dialog]);
    expect(
      screen.queryByRole("dialog", { name: "Delete the kind Gym?" }),
    ).toBeNull();
    expect(actions.deleteKind).not.toHaveBeenCalled();
  });

  it("pressing Custom… in the Dark group checks it there and shows the dark hex, leaving the Light group alone (CAL-093 AC-2)", async () => {
    const { user } = renderEditor({ kind: GYM });
    await user.click(radio("Dark", "Custom…"));
    expect(checked("Dark")).toStrictEqual(["Custom…"]);
    expect(hexInput("Dark")).toHaveValue("#9BD69B");
    expect(checked("Light")).toStrictEqual(["Gym"]);
    expect(
      within(group("Light")).queryByRole("textbox", { name: "Hex" }),
    ).toBeNull();
  });

  it("a dark side put into Custom… keeps its hex when a light colour is picked afterwards (CAL-093 AC-3)", async () => {
    const { user } = renderEditor({ kind: GYM });
    await user.click(radio("Dark", "Custom…"));
    expect(hexInput("Dark")).toHaveValue("#9BD69B");
    await user.click(radio("Light", "Entertainment"));
    expect(checked("Light")).toStrictEqual(["Entertainment"]);
    expect(checked("Dark")).toStrictEqual(["Custom…"]);
    expect(hexInput("Dark")).toHaveValue("#9BD69B");
  });
});

// --- AC-3 -------------------------------------------------------------------

const ENTERTAINMENT_LIGHT_PREVIEW =
  "Text contrast 5.20:1 · Against background 3.30:1";
const ENTERTAINMENT_DARK_PREVIEW =
  "Text contrast 11.22:1 · Against background 12.06:1";

describe("choosing colours (AC-3, Block 5)", () => {
  it("picking Entertainment for the light theme moves the dark theme to Entertainment's dark colour", async () => {
    const { user, dialog, actions } = renderEditor({ kind: GYM });
    await user.click(radio("Light", "Entertainment"));
    expect(checked("Light")).toStrictEqual(["Entertainment"]);
    expect(checked("Dark")).toStrictEqual(["Entertainment"]);
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledWith(GYM, {
      colorLight: "#BD8200",
      colorDark: "#F5CC6A",
    });
  });

  it("the preview reads each theme's text contrast and contrast against its own surface", async () => {
    const { user } = renderEditor({ kind: GYM });
    await user.click(radio("Light", "Entertainment"));
    expect(preview("light")).toBe(ENTERTAINMENT_LIGHT_PREVIEW);
    expect(preview("dark")).toBe(ENTERTAINMENT_DARK_PREVIEW);
  });

  it("the preview for the kind as opened reads Gym's numbers", () => {
    renderEditor({ kind: GYM });
    expect(preview("light")).toBe(
      "Text contrast 5.13:1 · Against background 5.13:1",
    );
    expect(preview("dark")).toBe(
      "Text contrast 10.21:1 · Against background 10.97:1",
    );
  });

  it("a dark colour picked by hand is kept when a light colour is picked afterwards", async () => {
    const { user, dialog, actions } = renderEditor({ kind: GYM });
    await user.click(radio("Dark", "Movies"));
    await user.click(radio("Light", "Entertainment"));
    expect(checked("Light")).toStrictEqual(["Entertainment"]);
    expect(checked("Dark")).toStrictEqual(["Movies"]);
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledWith(GYM, {
      colorLight: "#BD8200",
      colorDark: "#CFA8F0",
    });
  });

  it("a dark hex typed by hand is kept when a light colour is picked afterwards, and saved upper-case", async () => {
    const { user, dialog, actions } = renderEditor({ kind: CLIMBING });
    await replaceText(user, hexInput("Dark"), "#abcdef");
    await user.click(radio("Light", "Entertainment"));
    expect(hexInput("Dark")).toHaveValue("#abcdef");
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledWith(CLIMBING, {
      colorLight: "#BD8200",
      colorDark: "#ABCDEF",
    });
  });

  it("picking a dark colour never changes the light one", async () => {
    const { user, dialog, actions } = renderEditor({ kind: GYM });
    await user.click(radio("Dark", "Flights"));
    expect(checked("Light")).toStrictEqual(["Gym"]);
    expect(checked("Dark")).toStrictEqual(["Flights"]);
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledWith(GYM, {
      colorDark: "#7AD4E4",
    });
  });

  it("a custom light hex proposes darkCounterpart for the dark theme: #1565C0 -> #7EB4F1", async () => {
    const { user, dialog, actions } = renderEditor({ kind: GYM });
    await user.click(radio("Light", "Custom…"));
    await replaceText(user, hexInput("Light"), "#1565C0");
    expect(checked("Dark")).toStrictEqual(["Custom…"]);
    expect(hexInput("Dark")).toHaveValue("#7EB4F1");
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledWith(GYM, {
      colorLight: "#1565C0",
      colorDark: "#7EB4F1",
    });
  });

  it("a custom light hex leaves a hand-picked dark colour alone", async () => {
    const { user, dialog, actions } = renderEditor({ kind: GYM });
    await user.click(radio("Dark", "Movies"));
    await user.click(radio("Light", "Custom…"));
    await replaceText(user, hexInput("Light"), "#1565C0");
    expect(checked("Dark")).toStrictEqual(["Movies"]);
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledWith(GYM, {
      colorLight: "#1565C0",
      colorDark: "#CFA8F0",
    });
  });
});

// --- AC-4 -------------------------------------------------------------------

describe("refusing a colour whose text would be hard to read (AC-4, Block 5)", () => {
  it("Save disabled and the message shown for #808080 (best 4.35:1), the AC-4 control", async () => {
    const { user, dialog } = renderEditor({ kind: CLIMBING });
    expect(saveButton(dialog)).toBeEnabled();
    await replaceText(user, hexInput("Light"), "#808080");
    expect(saveButton(dialog)).toBeDisabled();
    expect(
      within(dialog).getByText(
        "Text would be hard to read. Try a lighter shade.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Fix the light colour" }),
    ).toHaveTextContent(/^Fix it$/);
    expect(preview("light")).toBe(
      "Text contrast 4.35:1 · Against background 3.95:1",
    );
  });

  it("Fix it moves #808080 to #858585, clears the message and re-enables Save", async () => {
    const { user, dialog, actions } = renderEditor({ kind: CLIMBING });
    await replaceText(user, hexInput("Light"), "#808080");
    await user.click(
      within(dialog).getByRole("button", { name: "Fix the light colour" }),
    );
    expect(hexInput("Light")).toHaveValue("#858585");
    expect(within(dialog).queryByText(/Text would be hard to read/)).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Fix the light colour" }),
    ).toBeNull();
    expect(preview("light")).toBe(
      "Text contrast 4.65:1 · Against background 3.69:1",
    );
    expect(saveButton(dialog)).toBeEnabled();
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledTimes(1);
    expect(actions.updateKind.mock.calls[0]?.[1].colorLight).toBe("#858585");
  });

  it("asks for a darker shade when darker is nearer: #777777 -> Fix it -> #757575", async () => {
    const { user, dialog } = renderEditor({ kind: CLIMBING });
    await replaceText(user, hexInput("Light"), "#777777");
    expect(
      within(dialog).getByText(
        "Text would be hard to read. Try a darker shade.",
      ),
    ).toBeInTheDocument();
    expect(saveButton(dialog)).toBeDisabled();
    await user.click(
      within(dialog).getByRole("button", { name: "Fix the light colour" }),
    );
    expect(hexInput("Light")).toHaveValue("#757575");
    expect(saveButton(dialog)).toBeEnabled();
  });

  it("refuses the dark theme's colour the same way, with its own Fix it", async () => {
    const { user, dialog } = renderEditor({ kind: CLIMBING });
    await replaceText(user, hexInput("Dark"), "#808080");
    expect(saveButton(dialog)).toBeDisabled();
    expect(
      within(dialog).queryByRole("button", { name: "Fix the light colour" }),
    ).toBeNull();
    expect(preview("dark")).toBe(
      "Text contrast 4.35:1 · Against background 4.67:1",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Fix the dark colour" }),
    );
    expect(hexInput("Dark")).toHaveValue("#858585");
    expect(saveButton(dialog)).toBeEnabled();
  });

  it("only warns, and keeps Save enabled, for a light colour that passes for text but sits below 3:1 against the surface (#AAAAAA)", async () => {
    const { user, dialog } = renderEditor({ kind: CLIMBING });
    expect(
      within(dialog).queryByText("Low contrast against the background."),
    ).toBeNull();
    await replaceText(user, hexInput("Light"), "#AAAAAA");
    expect(preview("light")).toBe(
      "Text contrast 7.39:1 · Against background 2.32:1",
    );
    expect(
      within(dialog).getByText("Low contrast against the background."),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(/Text would be hard to read/)).toBeNull();
    expect(saveButton(dialog)).toBeEnabled();
  });

  it("only warns for a dark colour below 3:1 against the dark surface (#5147C9)", async () => {
    const { user, dialog } = renderEditor({ kind: CLIMBING });
    await replaceText(user, hexInput("Dark"), "#5147C9");
    expect(preview("dark")).toBe(
      "Text contrast 6.79:1 · Against background 2.72:1",
    );
    expect(
      within(dialog).getByText("Low contrast against the background."),
    ).toBeInTheDocument();
    expect(saveButton(dialog)).toBeEnabled();
  });

  it("marks an invalid hex (#BD82) invalid, says what a colour looks like, and disables Save", async () => {
    const { user, dialog } = renderEditor({ kind: CLIMBING });
    await replaceText(user, hexInput("Light"), "#BD82");
    expect(hexInput("Light")).toHaveAttribute("aria-invalid", "true");
    expect(hexInput("Light")).toHaveAccessibleDescription(
      "Enter a colour like #BD8200.",
    );
    expect(saveButton(dialog)).toBeDisabled();
  });

  it("a valid hex is not marked invalid", () => {
    renderEditor({ kind: CLIMBING });
    expect(hexInput("Light")).not.toHaveAttribute("aria-invalid", "true");
  });
});

describe("a colour at exactly 4.50:1 (CAL-094)", () => {
  it("a custom light colour at exactly 4.50:1 (#10893E) shows no hard-to-read message and leaves Save enabled (CAL-094 AC-4)", async () => {
    const { user, dialog } = renderEditor({ kind: null });
    await user.type(nameInput(), "Pine");
    await user.click(radio("Light", "Custom…"));
    await replaceText(user, hexInput("Light"), "#10893E");
    expect(hexInput("Light")).toHaveValue("#10893E");
    expect(hexInput("Dark")).toHaveValue("#17C95B");
    expect(preview("light")).toBe(
      "Text contrast 4.50:1 · Against background 4.50:1",
    );
    expect(within(dialog).queryByText(/Text would be hard to read/)).toBeNull();
    expect(saveButton(dialog)).toBeEnabled();
  });
});

// --- AC-5 -------------------------------------------------------------------

const CONFIRM_BODY =
  "Its events keep their details and show as Kind removed. You can't undo this.";
const DELETED_TOAST =
  "Deleted the kind Gym. Its events now show as Kind removed.";

describe("deleting a kind (AC-5, Block 5)", () => {
  it('offers a danger button "Delete {name}" when editing, and none when adding', () => {
    const { dialog } = renderEditor({ kind: GYM });
    const button = within(dialog).getByRole("button", { name: "Delete Gym" });
    expect(button).toHaveAttribute("data-variant", "danger");
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveTextContent(/^Delete Gym$/);
    expect(button).not.toHaveFocus();
  });

  it("offers no Delete button when adding a kind", () => {
    const { dialog } = renderEditor({ kind: null });
    expect(
      within(dialog).queryByRole("button", { name: /^Delete/ }),
    ).toBeNull();
  });

  it("asks first: a dialog 'Delete the kind Gym?' with the body and Cancel / Delete", async () => {
    const { user, dialog, actions } = renderEditor({ kind: GYM });
    await user.click(
      within(dialog).getByRole("button", { name: "Delete Gym" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Delete the kind Gym?",
    });
    expect(confirm).toHaveTextContent(CONFIRM_BODY);
    const buttons = within(confirm).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toStrictEqual([
      "Cancel",
      "Delete",
    ]);
    expect(
      within(confirm).getByRole("button", { name: "Delete" }),
    ).toHaveAttribute("data-variant", "danger");
    expect(actions.deleteKind).not.toHaveBeenCalled();
  });

  it("Cancel in the confirmation changes nothing: no delete, the editor stays open", async () => {
    const { user, dialog, actions, onClose } = renderEditor({ kind: GYM });
    await user.click(
      within(dialog).getByRole("button", { name: "Delete Gym" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Delete the kind Gym?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("dialog", { name: "Delete the kind Gym?" }),
    ).toBeNull();
    expect(actions.deleteKind).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Edit Gym" })).toBe(dialog);
  });

  it("Delete soft-deletes the kind once, closes the editor and shows the toast", async () => {
    const { user, dialog, actions, onClose } = renderEditor({ kind: GYM });
    await user.click(
      within(dialog).getByRole("button", { name: "Delete Gym" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Delete the kind Gym?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    expect(actions.deleteKind).toHaveBeenCalledTimes(1);
    expect(actions.deleteKind).toHaveBeenCalledWith(GYM);
    expect(actions.updateKind).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("dialog", { name: "Delete the kind Gym?" }),
    ).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(DELETED_TOAST);
  });

  it("a delete that fails closes the confirmation, shows the alert strip and keeps the editor open", async () => {
    const actions = fakeActions();
    actions.deleteKind.mockResolvedValue({ status: "offline" });
    const { user, dialog, onClose } = renderEditor({ kind: GYM, actions });
    await user.click(
      within(dialog).getByRole("button", { name: "Delete Gym" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Delete the kind Gym?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /^Couldn't save\. Try again\.$/,
    );
    expect(
      screen.queryByRole("dialog", { name: "Delete the kind Gym?" }),
    ).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).not.toHaveTextContent(/Deleted/);
  });
});

// --- AC-6 -------------------------------------------------------------------

describe("adding a kind (AC-6, Block 5)", () => {
  it("preselects the first palette pair no live kind uses: Flights after Movies and Entertainment", () => {
    renderEditor({ kind: null, kinds: [MOVIES, ENTERTAINMENT] });
    expect(nameInput()).toHaveValue("");
    expect(checked("Light")).toStrictEqual(["Flights"]);
    expect(checked("Dark")).toStrictEqual(["Flights"]);
  });

  it("compares colours ignoring case when looking for an unused pair", () => {
    renderEditor({
      kind: null,
      kinds: [kind(1, "Films", "#7e3fb8", "#cfa8f0")],
    });
    expect(checked("Light")).toStrictEqual(["Entertainment"]);
  });

  it("preselects the first palette pair when every one is in use", () => {
    const all = PALETTE_NAMES.slice(0, 11).map((name, i) =>
      kind(i + 1, name, PALETTE_LIGHTS[i] as string, "#FFFFFF"),
    );
    renderEditor({ kind: null, kinds: all });
    expect(checked("Light")).toStrictEqual(["Movies"]);
    expect(checked("Dark")).toStrictEqual(["Movies"]);
  });

  it("saving appends the kind: trimmed name, the preselected pair, the next sortOrder, not a default", async () => {
    const kinds = [MOVIES, kind(5, "Entertainment", "#BD8200", "#F5CC6A")];
    const { user, dialog, actions, onClose } = renderEditor({
      kind: null,
      kinds,
    });
    expect(saveButton(dialog)).toBeDisabled();
    await user.type(nameInput(), "  Climbing ");
    await user.click(saveButton(dialog));
    expect(actions.addKind).toHaveBeenCalledTimes(1);
    expect(actions.addKind).toHaveBeenCalledWith({
      name: "Climbing",
      colorLight: "#0B6E80",
      colorDark: "#7AD4E4",
      sortOrder: 6,
      isDefault: false,
    });
    expect(actions.updateKind).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the next sortOrder is the highest live one plus one, whatever order the kinds come in", async () => {
    const kinds = [kind(9, "Late", "#5147C9", "#B3AEF7"), MOVIES];
    const { user, dialog, actions } = renderEditor({ kind: null, kinds });
    await user.type(nameInput(), "Climbing");
    await user.click(saveButton(dialog));
    expect(actions.addKind.mock.calls[0]?.[0].sortOrder).toBe(10);
  });

  it("with no kinds at all the new kind takes sortOrder 1 and the first palette pair", async () => {
    const { user, dialog, actions } = renderEditor({ kind: null, kinds: [] });
    await user.type(nameInput(), "Climbing");
    await user.click(saveButton(dialog));
    expect(actions.addKind).toHaveBeenCalledWith({
      name: "Climbing",
      colorLight: "#7E3FB8",
      colorDark: "#CFA8F0",
      sortOrder: 1,
      isDefault: false,
    });
  });

  it("refuses a new name that matches a live kind ignoring case, and adds nothing", async () => {
    const { user, dialog, actions, onClose } = renderEditor({ kind: null });
    await user.type(nameInput(), "movies");
    await user.click(saveButton(dialog));
    expect(nameInput()).toHaveAccessibleDescription(
      "You already have a kind called Movies.",
    );
    expect(actions.addKind).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

// CAL-096 AC-1 to AC-4 (audit EPIC-02-2026-11-26, Decided 4).
describe("the custom colour's hex, picker and preview (CAL-096)", () => {
  /** One theme's preview: the surface and the Aa chip on it. */
  function previewOf(theme: "light" | "dark") {
    const surface = document.querySelector(
      `p[data-preview="${theme}"]`,
    )?.previousElementSibling;
    const chip = surface?.firstElementChild;
    if (!(surface instanceof HTMLElement) || !(chip instanceof HTMLElement)) {
      throw new Error(`no ${theme} preview`);
    }
    return { surface, chip };
  }

  async function expectRefused(typed: string) {
    const { user, dialog } = renderEditor({ kind: CLIMBING });
    await replaceText(user, hexInput("Light"), typed);
    expect(screen.queryByRole("dialog", { name: "Edit Climbing" })).toBe(
      dialog,
    );
    expect(hexInput("Light")).toHaveValue(typed);
    expect(hexInput("Light")).toHaveAttribute("aria-invalid", "true");
    expect(hexInput("Light")).toHaveAccessibleDescription(
      "Enter a colour like #BD8200.",
    );
    expect(saveButton(dialog)).toBeDisabled();
  }

  it("refuses a hex with a seventh digit (#BD82001): invalid, described, Save disabled, the editor still open (CAL-096 AC-1)", async () => {
    await expectRefused("#BD82001");
  });

  it("refuses a hex with a leading space ( #BD8200): invalid, described, Save disabled, the editor still open (CAL-096 AC-2)", async () => {
    await expectRefused(" #BD8200");
  });

  it("a colour chosen in the light picker (#2e7d32) becomes the light hex, upper-cased (CAL-096 AC-3)", () => {
    renderEditor({ kind: CLIMBING });
    const picker = within(group("Light")).getByLabelText("Pick a colour");
    expect(picker).toHaveValue("#1565c0");
    fireEvent.input(picker, { target: { value: "#2e7d32" } });
    expect(hexInput("Light")).toHaveValue("#2E7D32");
  });

  it("each preview paints its chip in the colour, with its chip text, on its theme's surface (CAL-096 AC-4)", () => {
    renderEditor({ kind: CLIMBING });
    const light = previewOf("light");
    expect(light.chip).toHaveTextContent("Aa");
    expect(light.chip).toHaveStyle({ background: "#1565C0", color: "#FFFFFF" });
    expect(light.surface).toHaveStyle({ background: "#FFFFFF" });
    const dark = previewOf("dark");
    expect(dark.chip).toHaveTextContent("Aa");
    expect(dark.chip).toHaveStyle({ background: "#7EB4F1" });
    expect(dark.surface).toHaveStyle({ background: "#121417" });
  });
});

// CAL-097 AC-1 and AC-2 (audit EPIC-02-2026-11-26, Decided 5).
describe("the name's error and the delete question's Escape (CAL-097)", () => {
  it("typing in a refused name clears its error: no longer invalid, no description (CAL-097 AC-1)", async () => {
    const { user, dialog } = renderEditor({ kind: MOVIES });
    await replaceText(user, nameInput(), "gym");
    await user.click(saveButton(dialog));
    expect(nameInput()).toHaveAttribute("aria-invalid", "true");
    expect(nameInput()).toHaveAccessibleDescription(
      "You already have a kind called Gym.",
    );
    await user.type(nameInput(), "s");
    expect(nameInput()).toHaveValue("gyms");
    expect(nameInput()).not.toHaveAttribute("aria-invalid");
    expect(nameInput()).not.toHaveAccessibleDescription();
  });

  it("Escape on the delete question closes it: nothing deleted, the editor still open (CAL-097 AC-2)", async () => {
    const { user, dialog, actions, onClose } = renderEditor({ kind: GYM });
    await user.click(
      within(dialog).getByRole("button", { name: "Delete Gym" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Delete the kind Gym?" }),
    ).toHaveAttribute("open");
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Delete the kind Gym?" }),
    ).toBeNull();
    expect(actions.deleteKind).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Edit Gym" })).toBe(dialog);
  });
});

// --- CAL-138: the booking type ----------------------------------------------
// Contract Blocks 2 to 6. The words are READ OUT of Block 2, which quotes
// docs/wiki/design/kind-templates.md, "Booking type in the kind editor",
// verbatim; none is derived from the editor's own table, which is not
// exported. Every patch is compared strictly (mock.calls, toStrictEqual), so a
// `template: undefined` key is as wrong as `template: null`.

/** Block 2, in order: option text, `<option value>`, helper sentence. */
const BOOKING_TYPES = [
  ["None", "", "Events of this kind have the standard fields."],
  [
    "Flight",
    "flight",
    "Events get From and To instead of Location. Capture also looks for the confirmation and flight numbers.",
  ],
  [
    "Hotel stay",
    "hotel",
    "Capture also looks for the room and the number of guests.",
  ],
  ["Movie", "movie", "Capture also looks for the screen and the seats."],
] as const;
const NONE_HELPER = BOOKING_TYPES[0][2];
const ALL_HELPERS = BOOKING_TYPES.map(([, , helper]) => helper);

const bookingType = () =>
  screen.getByRole("combobox", { name: "Booking type" });

/** The select's options as [text, value] pairs, in DOM order. */
function bookingOptions(): [string | null, string | null][] {
  return within(bookingType())
    .getAllByRole("option")
    .map((o) => [o.textContent, o.getAttribute("value")]);
}

/** The helper sentences of Block 2 that are anywhere in the dialog. */
function helpersShown(dialog: HTMLElement): string[] {
  return ALL_HELPERS.filter((h) => within(dialog).queryByText(h) !== null);
}

const FLIGHTS = kind(3, "Flights", "#0B6E80", "#7AD4E4", {
  template: "flight",
});
const NO_TYPE = kind(9, "Concerts", "#5147C9", "#B3AEF7", { template: null });
const CRUISES = kind(10, "Cruises", "#0D7265", "#74D3C2", {
  template: "cruise",
});

describe("the Booking type field (CAL-138 AC-1, Blocks 2, 3 and 5)", () => {
  it('a kind with no type shows one "Booking type" select offering None, Flight, Hotel stay, Movie in that order, with None chosen (AC-1)', () => {
    const { dialog } = renderEditor({ kind: NO_TYPE });
    expect(within(dialog).getAllByRole("combobox")).toStrictEqual([
      bookingType(),
    ]);
    expect(bookingType().tagName).toBe("SELECT");
    expect(bookingOptions()).toStrictEqual(
      BOOKING_TYPES.map(([text, value]) => [text, value]),
    );
    expect(bookingType()).toHaveValue("");
    expect(bookingType()).toHaveDisplayValue("None");
  });

  it.each(BOOKING_TYPES)(
    'with %s selected, the select is described by its own helper sentence and no other (AC-1, "%s")',
    async (text, value, helper) => {
      const { user, dialog } = renderEditor({ kind: NO_TYPE });
      await user.selectOptions(bookingType(), text);
      expect(bookingType()).toHaveValue(value);
      expect(bookingType()).toHaveAccessibleDescription(helper);
      expect(helpersShown(dialog)).toStrictEqual([helper]);
      expect(within(dialog).queryByRole("status")).toBeNull();
      expect(within(dialog).queryByRole("alert")).toBeNull();
    },
  );

  it("the helper follows the select as it changes, before any save: Flight, then Movie, then back to None", async () => {
    const { user, dialog, actions } = renderEditor({ kind: NO_TYPE });
    expect(bookingType()).toHaveAccessibleDescription(NONE_HELPER);
    await user.selectOptions(bookingType(), "Flight");
    expect(bookingType()).toHaveAccessibleDescription(BOOKING_TYPES[1][2]);
    await user.selectOptions(bookingType(), "Movie");
    expect(bookingType()).toHaveAccessibleDescription(BOOKING_TYPES[3][2]);
    await user.selectOptions(bookingType(), "None");
    expect(bookingType()).toHaveAccessibleDescription(NONE_HELPER);
    expect(helpersShown(dialog)).toStrictEqual([NONE_HELPER]);
    expect(actions.updateKind).not.toHaveBeenCalled();
  });

  it.each<[string, Kind | null, string, string]>([
    ['"Add kind"', null, "", "None"],
    ["a kind with no template key", GYM, "", "None"],
    ["template null", NO_TYPE, "", "None"],
    ['template "flight"', FLIGHTS, "flight", "Flight"],
    [
      'template "hotel"',
      kind(4, "Hotel stays", "#5147C9", "#B3AEF7", { template: "hotel" }),
      "hotel",
      "Hotel stay",
    ],
    ['template "movie"', { ...MOVIES, template: "movie" }, "movie", "Movie"],
  ])(
    "opens %s with its stored type selected and that type's helper (Block 3)",
    (_label, k, value, text) => {
      renderEditor({ kind: k });
      expect(bookingType()).toHaveValue(value);
      expect(bookingType()).toHaveDisplayValue(text);
      const helper = BOOKING_TYPES.find(([t]) => t === text)?.[2];
      expect(bookingType()).toHaveAccessibleDescription(helper as string);
    },
  );

  it.each(["cruise", "Flight", ""])(
    'opens a kind whose stored type is unknown ("%s") showing None with None\'s helper, and still only four options (Block 3, PO decision 4)',
    (stored) => {
      const k = { ...CRUISES, template: stored };
      const { dialog } = renderEditor({ kind: k });
      expect(bookingType()).toHaveValue("");
      expect(bookingType()).toHaveDisplayValue("None");
      expect(bookingType()).toHaveAccessibleDescription(NONE_HELPER);
      expect(bookingOptions()).toHaveLength(4);
      expect(helpersShown(dialog)).toStrictEqual([NONE_HELPER]);
    },
  );

  it("sits after the Name field and before the light colour group, in document order (Block 5)", () => {
    renderEditor({ kind: GYM });
    const following = (a: Node, b: Node) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(following(nameInput(), bookingType())).toBe(true);
    expect(following(bookingType(), group("Light"))).toBe(true);
  });

  it("a type picked and then Cancelled is gone when the editor opens again: the stored type is shown (Block 3)", async () => {
    const user = userEvent.setup();
    const actions = fakeActions();
    const tree = (open: boolean) => (
      <MemoryRouter>
        <ToastProvider>
          <KindEditor
            open={open}
            kind={FLIGHTS}
            kinds={[...KINDS, FLIGHTS]}
            onClose={() => {}}
            actions={actions}
          />
          <ToastHost />
        </ToastProvider>
      </MemoryRouter>
    );
    const { rerender } = render(tree(true));
    await user.selectOptions(bookingType(), "Movie");
    expect(bookingType()).toHaveValue("movie");
    rerender(tree(false));
    rerender(tree(true));
    expect(bookingType()).toHaveValue("flight");
    expect(actions.updateKind).not.toHaveBeenCalled();
  });
});

describe("what Save sends for the booking type (CAL-138 AC-2, Block 4)", () => {
  /** Opens `k`, picks each of `picks` in turn, saves, returns the one patch. */
  async function saveWith(k: Kind, picks: string[], newName?: string) {
    const { user, dialog, actions, onClose } = renderEditor({ kind: k });
    // The field is there even when nothing is picked (the untouched rows).
    expect(bookingType()).toBeInTheDocument();
    for (const pick of picks) await user.selectOptions(bookingType(), pick);
    if (newName !== undefined) await replaceText(user, nameInput(), newName);
    await user.click(saveButton(dialog));
    expect(actions.updateKind).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    const call = actions.updateKind.mock.calls[0];
    expect(call?.[0]).toBe(k);
    return call?.[1];
  }

  it('a kind with template null changed to Flight saves exactly { template: "flight" } (AC-2)', async () => {
    expect(await saveWith(NO_TYPE, ["Flight"])).toStrictEqual({
      template: "flight",
    });
  });

  it('a kind with no template key changed to Flight saves exactly { template: "flight" } (AC-2)', async () => {
    expect(await saveWith(GYM, ["Flight"])).toStrictEqual({
      template: "flight",
    });
  });

  it("a Flight kind changed back to None saves exactly { template: null } (AC-2)", async () => {
    expect(await saveWith(FLIGHTS, ["None"])).toStrictEqual({
      template: null,
    });
  });

  it('a Flight kind changed to Hotel stay saves exactly { template: "hotel" }', async () => {
    expect(await saveWith(FLIGHTS, ["Hotel stay"])).toStrictEqual({
      template: "hotel",
    });
  });

  it("a Flight kind changed away and back to Flight saves an empty patch, with no template key", async () => {
    expect(await saveWith(FLIGHTS, ["Movie", "Flight"])).toStrictEqual({});
  });

  it("a kind with template null saved with None untouched saves an empty patch, with no template key", async () => {
    expect(await saveWith(NO_TYPE, [])).toStrictEqual({});
  });

  it("a rename and a type change together save both keys, and only those", async () => {
    expect(await saveWith(GYM, ["Movie"], "Cinema")).toStrictEqual({
      name: "Cinema",
      template: "movie",
    });
  });

  // DV-2's assertion. It expects the ABSENCE of a key, which today's editor
  // already produces, so past the combobox lookup it passes for an editor
  // that has never heard of unknown values: it is earned at GATES by DV-2's
  // mutation (comparing with the raw stored value), not by RED.
  it.each(["cruise", "Flight", ""])(
    'renaming a kind whose stored type is unknown ("%s") saves only the name: the stored type is kept, no template key (PO decision 4, DV-2)',
    async (stored) => {
      const k = { ...CRUISES, template: stored };
      const { user, dialog, actions } = renderEditor({ kind: k });
      expect(bookingType()).toHaveValue("");
      await replaceText(user, nameInput(), "Sailing");
      await user.click(saveButton(dialog));
      expect(actions.updateKind.mock.calls).toStrictEqual([
        [k, { name: "Sailing" }],
      ]);
    },
  );

  it("an unknown stored type changed to Flight and back to None saves an empty patch, keeping the stored type (DV-2)", async () => {
    expect(await saveWith(CRUISES, ["Flight", "None"])).toStrictEqual({});
  });

  it('an unknown stored type changed to Movie saves exactly { template: "movie" }', async () => {
    expect(await saveWith(CRUISES, ["Movie"])).toStrictEqual({
      template: "movie",
    });
  });

  it("a save that fails keeps the chosen type, and pressing Save again sends it again", async () => {
    const actions = fakeActions();
    actions.updateKind.mockResolvedValueOnce({ status: "offline" });
    const { user, dialog, onClose } = renderEditor({ kind: GYM, actions });
    await user.selectOptions(bookingType(), "Flight");
    await user.click(saveButton(dialog));
    await within(dialog).findByRole("alert");
    expect(bookingType()).toHaveValue("flight");
    expect(onClose).not.toHaveBeenCalled();
    await user.click(saveButton(dialog));
    expect(actions.updateKind.mock.calls).toStrictEqual([
      [GYM, { template: "flight" }],
      [GYM, { template: "flight" }],
    ]);
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});

describe("adding a kind with a booking type (CAL-138 AC-3, Block 4)", () => {
  it.each([
    ["Flight", "flight"],
    ["Hotel stay", "hotel"],
    ["Movie", "movie"],
  ])(
    "a new kind saved with %s is created with the five keys plus template %s, and nothing else (AC-3)",
    async (text, value) => {
      const { user, dialog, actions, onClose } = renderEditor({
        kind: null,
        kinds: [],
      });
      await user.type(nameInput(), "Trips");
      await user.selectOptions(bookingType(), text);
      await user.click(saveButton(dialog));
      expect(actions.addKind.mock.calls).toStrictEqual([
        [
          {
            name: "Trips",
            colorLight: "#7E3FB8",
            colorDark: "#CFA8F0",
            sortOrder: 1,
            isDefault: false,
            template: value,
          },
        ],
      ]);
      expect(actions.updateKind).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledTimes(1);
    },
  );
});

// AC-5, observed where writes are queued (Block 6, PO decision 6): the real
// outbox actions over a cache nobody else can see, never draining (offline).
describe("a type-only save writes the kind and no event (CAL-138 AC-5)", () => {
  let db: CalendarDb;
  let run: Mock<Pick<Drain, "run">["run"]>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    db = freshDb();
    run = vi.fn<Pick<Drain, "run">["run"]>(() => new Promise(() => {}));
  });

  afterEach(() => {
    db.close();
    vi.useRealTimers();
  });

  const CACHED = cachedKind(1, { name: "Travel", template: null });

  it('changing only the select to Flight queues exactly one op, the kinds update { template: "flight" }, and leaves the cached events as they were (AC-5)', async () => {
    await db.kinds.put(CACHED);
    await db.events.bulkPut([
      ev(1, at(10, 22, 7), at(10, 22, 8), {
        kindId: CACHED.id,
        location: "Gate 12",
      }),
      ev(2, at(10, 23, 9), at(10, 23, 11), {
        kindId: CACHED.id,
        details: { "Confirmation number": "QX7P2M" },
      }),
    ]);
    const eventsBefore = await db.events.toArray();
    expect(eventsBefore).toHaveLength(2);
    expect(await db.outbox.count()).toBe(0);

    const user = userEvent.setup();
    const onClose = vi.fn<() => void>();
    render(
      <MemoryRouter>
        <ToastProvider>
          <KindEditor
            open
            kind={CACHED}
            kinds={[CACHED]}
            onClose={onClose}
            actions={createOutboxKindActions(db, { run }, () => false)}
          />
          <ToastHost />
        </ToastProvider>
      </MemoryRouter>,
    );
    const dialog = screen.getByRole("dialog", { name: "Edit Travel" });
    await user.selectOptions(bookingType(), "Flight");
    await user.click(saveButton(dialog));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));

    expect(await opsWithoutSeq(db)).toStrictEqual([
      {
        op: "update",
        table: "kinds",
        id: CACHED.id,
        patch: { template: "flight" },
        baseUpdatedAt: CACHED.updatedAt,
        clientTs: NOW_TS,
        status: "queued",
      },
    ]);
    expect(await db.events.toArray()).toStrictEqual(eventsBefore);
    expect(await db.overrides.count()).toBe(0);
    expect(await db.reminders.count()).toBe(0);
    expect(run).not.toHaveBeenCalled();
  });
});
