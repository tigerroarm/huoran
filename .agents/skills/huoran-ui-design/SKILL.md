---
name: huoran-ui-design
description: Apply Huoran's desktop-first design contract when creating, editing or reviewing UI, frontend components, layout, typography, theme, icons, responsive behavior, settings, learning views or charts. Real browser screenshots and token checks are required for UI delivery.
---

# Huoran UI design

1. **Read** the root `DESIGN.md` before editing. Inspect `app/globals.css`, `src/core/themes.ts`, the affected feature and shared components. Identify the user task, equal-weight vs primary actions, existing layouts, token sources and applicable tests. If a decision is already covered by DESIGN.md, implement it; ask only for a genuinely new design decision.
2. **Observe baseline:** launch the real app with disposable synthetic data and no model calls; enter the actual affected route and retain a before screenshot. Note the exact revision, existing grid edges and controls. For a new route observe the nearest existing pattern.
3. **Implement:** prefer shared component variants and semantic colors, standard spacing/radius/type classes; align neighboring elements and group by relationship. Keep desktop task layout, theme and keyboard behavior consistent. Make narrow, cohesive changes. Re-run the diff guard and fix new unapproved hardcoded style values; document legitimate geometry constraints through shared tokens or reviewed named exceptions, never suppress the check.
4. **Verify:** typecheck, target tests, lint, production build, `npm run ui:smoke -- --out <temporary-dir>`. Use isolated data and real Chromium; verify affected routes at 1280×800, 1440×900 and 1920×1080 in both themes, plus narrow desktop and actual UI actions (Tab, Enter, Esc, long content, empty/loading/error). Check bounding boxes and read screenshots; compare before vs after. Fix defects, rerun the failed scenario, retain evidence. If production build is blocked, a development screenshot may aid diagnosis but is not production acceptance.
5. **Report:** exact SHA/route/theme/viewport; tests and screenshots; remaining blockers, not merely a code diff. Preserve all existing CI; merge only once the applicable checks and original gates have passed. Never send real learner data or credentials.

Reference official design guide links in DESIGN.md when extending a pattern; do not install those design systems or replace the project's visual identity.
