/** Local voice mode is explicitly selected; never falls back to a network ASR. */
export type LocalAsrMode = "cloud" | "asr-zh" | "asr-en";
export type VoicePack = Exclude<LocalAsrMode, "cloud"> | "tts-zh";
export const VOICE_PACKS: readonly VoicePack[] = ["asr-zh", "asr-en", "tts-zh"];
export interface LocalVoiceStatus {
	mode: LocalAsrMode;
	packs: Record<VoicePack, { installed: boolean; bytes: number }>;
}
export function isVoicePack(value: unknown): value is VoicePack {
	return typeof value === "string" && VOICE_PACKS.includes(value as VoicePack);
}
export function isLocalAsrMode(value: unknown): value is LocalAsrMode {
	return value === "cloud" || value === "asr-zh" || value === "asr-en";
}
