import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

/**
 * Demo deployments (Vercel and other ephemeral hosts) start with an empty
 * writable directory. Copy the bundled sample chats, memory and handbook into
 * it once per instance so the public demo shows a populated workspace instead
 * of an empty shell. Real deployments leave LH_DEMO_SEED unset.
 */
export function seedDemoData(): void {
	if (process.env.LH_DEMO_SEED !== "1") return;
	const marker = path.join(PATHS.data, ".demo-seeded");
	if (fs.existsSync(marker)) return;
	const source = path.join(PATHS.root, "demo-data");
	if (!fs.existsSync(source)) return;
	fs.mkdirSync(PATHS.data, { recursive: true });
	fs.cpSync(source, PATHS.data, { recursive: true, force: false, errorOnExist: false });
	fs.writeFileSync(marker, new Date().toISOString());
	console.log(`[demo] seeded sample workspace into ${PATHS.data}`);
}
