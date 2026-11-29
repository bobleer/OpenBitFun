---
name: visualize
description: "Show an inline visual or interactive tool in chat (diagrams, charts, spatial explanations, architecture, comparisons, mockups, simulations). Use proactively when a diagram or interactive control clarifies the answer; for an explicit webpage, app, or downloadable file, deliver that file instead."
---

# Visual answers in FlowChat

Choose the format from what the reader needs to see or do.

- Use a Markdown table for a comparison the reader can understand by scanning rows and columns.
- When named nodes and labeled links tell the whole story, put a fenced `mermaid` diagram directly in the reply. This works for dependencies, message sequences, processes and state transitions. Explain what the arrows mean. Split distinct views when combining them would make the diagram hard to read. The Markdown reply is the complete deliverable for these diagrams.
- Use an inline HTML figure when spatial placement matters, something moves, or the reader needs to change an input and see the result. For example, a diagram that lets the reader switch between execution paths can use a selector to update the highlighted path. A request for a working object such as a pendulum calls for an inline simulation.
- For an explicitly requested standalone webpage, implement it in the workspace and link the entry file.

For a layered overview, draw the endpoints of the actual edges. If the dependencies are between layers, use one node per layer, for example `Clients["Clients<br/>Desktop · Web"] --> API["Application API"]`. List member packages in the accompanying text. Expand a layer into a subgraph when showing how its members connect. Use the host Mermaid theme so labels and arrows follow the reader's skin.

## Inline HTML figures

Choose the view around the reader's decision. For today or tonight, verify the current local time at the destination before choosing events. Offer start times the reader can still use today. For a dated day trip or a question about today's plans, build a clean HTML/CSS timeline or schedule with times and durations; if the arrival or departure time is flexible, provide a labeled native `<select>` or `<input>` that recalculates affected stops and return time together. On a follow-up, preserve the places and choices already made.

Use `Write` with a single patch section. The first line names the session artifact, for example `+++ openbitfun://current-session/artifacts/visualizations/v2/evening-plan.html`. Put the literal HTML fragment below it.

For an interactive diagram, chart, mockup, or spatial layout, use readable self-contained HTML, CSS, and SVG (never invent shorelines, roads, or geographic coordinates without sourced geometry; for maps/routes, use sourced SVG coordinates or a clear schematic diagram and label it honestly). Keep labels close to the elements they describe and make each control visibly update the relevant view. Use native buttons, sliders, checkboxes, and selects, explicit axis labels and units, responsive dimensions, and theme variables such as `--foreground`, `--background`, `--muted-foreground`, and `--viz-series-1`. Tabs with `role="tab"` select panels by `aria-controls`. For charts, the frame supplies Apache ECharts when the fragment uses `echarts.init()`. Give the chart a nonzero height and resize it with its container. For a simulation, implement the moving object, respect `prefers-reduced-motion`, and keep essential labels visible.

Skip temporary scripts, local servers, and browser previews. Review your HTML/JS carefully before writing, and use `Edit` on the same URI if anything needs repair. Finish with a short reader-facing reply. FlowChat attaches the figure automatically. To position multiple figures in a particular order, copy each exact reference onto its own line:

    visualize{"path":"openbitfun://current-session/artifacts/visualizations/v2/overview.html"}

Add `"mode":"wide"` to the reference for a wide figure. Use `window.openai.setWidgetState({modelContent, privateContent})` for selections that survive replay, keeping reader-only selections in `privateContent`.
