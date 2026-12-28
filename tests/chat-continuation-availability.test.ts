import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { autoContinueAvailability } from "../components/chat.tsx";

describe("autoContinueAvailability — the offline-open gate", () => {
	it("an unconfigured session is unavailable immediately, even before the catalog loads", () => {
		assert.equal(
			autoContinueAvailability({ catalogLoaded: false, catalogFailed: false, configured: false, modelUsable: false }),
			"unavailable",
		);
		assert.equal(
			autoContinueAvailability({ catalogLoaded: false, catalogFailed: true, configured: false, modelUsable: false }),
			"unavailable",
		);
	});

	it("an SSR-configured session waits for catalog key truth instead of firing a doomed request", () => {
		assert.equal(
			autoContinueAvailability({ catalogLoaded: false, catalogFailed: false, configured: true, modelUsable: false }),
			"pending",
		);
		// Deleted/missing provider key: the loaded catalog makes the route unusable.
		assert.equal(
			autoContinueAvailability({ catalogLoaded: true, catalogFailed: false, configured: true, modelUsable: false }),
			"unavailable",
		);
		assert.equal(
			autoContinueAvailability({ catalogLoaded: true, catalogFailed: false, configured: true, modelUsable: true }),
			"ready",
		);
	});

	it("a failed catalog read falls back to the SSR configured flag, never inventing a model", () => {
		assert.equal(
			autoContinueAvailability({ catalogLoaded: false, catalogFailed: true, configured: true, modelUsable: false }),
			"ready",
		);
	});
});
