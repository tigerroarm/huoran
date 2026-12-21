import { redirect } from "next/navigation";

/**
 * The settings surface graduated into a centered dialog over the app
 * (settings-app wave, 2026-09-20 — owner decision: modal-only, no page).
 * /settings stays routed so a bookmark or an old link still opens that
 * dialog, instead of landing on a blank new-session draft.
 */
export default function SettingsPage() {
	redirect("/?settings=1");
}
