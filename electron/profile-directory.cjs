"use strict";
const fs = require("node:fs");
const path = require("node:path");

// Storage identities are independent of the visible product name.
const STORAGE_NAME = "豁然 Huoran";
const LEGACY_STORAGE_NAME = "LearnHarness";
const CONNECTION_FILES = ["auth.json", "chatgpt-credentials.json", "github-copilot-credentials.json", "xai-credentials.json"];

function statOrAbsent(filename) {
	try { return fs.statSync(filename); }
	catch (error) {
		if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return undefined;
		throw error;
	}
}

// Presence only: never read, copy, combine or rewrite credentials or lessons.
// Keep the Python read-only skill's profile precedence in sync.
function hasProfileState(root) {
	if (CONNECTION_FILES.some(name => statOrAbsent(path.join(root, name)) !== undefined)) return true;
	const data = path.join(root, "data");
	return statOrAbsent(data)?.isDirectory() && fs.readdirSync(data).length > 0;
}

function selectProfileDirectory(appData, dev = false) {
	const suffix = dev ? "-dev" : "";
	const current = path.join(appData, STORAGE_NAME + suffix);
	const legacy = path.join(appData, LEGACY_STORAGE_NAME + suffix);
	// A renamed app may already have been used. In that case keep its state;
	// an empty renamed scaffold must not shadow the old learning profile.
	if (hasProfileState(current)) return current;
	if (hasProfileState(legacy)) return legacy;
	if (statOrAbsent(current)?.isDirectory()) return current;
	if (statOrAbsent(legacy)?.isDirectory()) return legacy;
	return current;
}

module.exports = { selectProfileDirectory };
