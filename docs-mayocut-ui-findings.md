# UI investigation — findings

Scope: the MayoCut editor surfaces. **Not** a restyle. Only things that are
demonstrably wrong or demonstrably missing, with the evidence for each.

| # | Finding | Evidence | Verdict |
|---|---|---|---|
| 1 | The text **align** control (left / center / right) does nothing | `align` appears only in `types.ts` (definition), `Inspector.tsx` (the buttons), and nowhere in `engine.ts`. Every line is drawn centred: `drawText` sets `startX = -measure(l) / 2` and `ctx.fillText(l, 0, yy)`. | **Real. Fix.** A control that stores state and never affects the picture is the worst kind of incomplete: the user changes it and the preview ignores them. |
| 2 | The mobile bottom bar has **two buttons that do the same thing** | `Media` and `Add` both resolve to `setSheet("media")` — the code even says so in a comment: *"'Add' and 'Media' both open the Library drawer"*. Both have distinct labels and icons, so they promise different actions. | **Real. Fix.** One of the four prime mobile slots is wasted. |
| 3 | Opening the Library on a phone has **two nested scroll containers** | The Media drawer wrapped Library in `<div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">`, and `Library.tsx` has its own `<div className="flex-1 min-h-0 overflow-y-auto p-2">`. Two scrollers, the outer one with `overscroll-contain`, so content inside the inner one can be unreachable on touch. | **Real. Fix.** |
| 3b | The desktop rail's **"Adjust" entry duplicated the inspector's ten grade sliders** | `workspaceTab === "adjust"` rendered `Scopes` *and* a second block of brightness/contrast/saturation/hue/temperature/tint/fade/sharpen/vignette/split-tone sliders with its own default handling. Two sources of truth for the same numbers, one of them behind a rail entry reached past the timeline. | **Real. Fix.** The sliders are gone; the entry is renamed **Scopes**, which is the part that exists nowhere else. |
| 4 | Selecting an **audio clip** and tapping Video / Speed / Anim / Adjust gives "No X settings for this clip" | `jumpToInspectorSection` looks for `[data-sec="<tab>"]`; the Inspector's audio branch only emits `audio` anchors. Fixing the data to be honest is not the answer — the honest fix is only offering tabs that exist for the current selection. | **Real. Fix.** Current behaviour is a toast per dead tap, so the UI knows the section is missing and offers it anyway. |
| 5 | The Library's **Adjust** tab is a dead end by design | It says "…live in the inspector" and offers one button, "Open adjust controls", disabled without a main clip. It occupies a tab in a 9-tab strip whose width is the reason "Transition"/"Caption" clip to 4 letters on a phone. | **Real. Fix.** Remove the tab; its one action already exists in the inspector. |
| 6 | The Inspector's **Effects section is missing** | There is an "Effect" `<Section>` but it holds one dropdown; effects are chosen in the Library. This is fine and is *not* changed. | Not a defect. No change. |
| 7 | **Speed curves** are still not in the property graph | Known and previously recorded as not done. Out of scope for a UI pass: it is a feature, not a layout problem. | Not this stage. |
| 8 | "Preparing video" on speed changes | Previously investigated and **not reproduced**; still not reproduced. | Not this stage. |

Findings 6–8 are listed deliberately: the request was to fix the places that
need it, not to touch everything. Three of the four surfaces I inspected were
already correct.
