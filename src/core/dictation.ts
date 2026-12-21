/** Nova-3 monolingual language codes, including documented locale aliases.
 * Source: https://developers.deepgram.com/docs/models-languages-overview
 * Multilingual is a separate mode; its supported language set differs.
 * The third field is the English catalog name, kept so a search can still
 * find a language by its upstream spelling.
 */
const NOVA_3_LANGUAGES = [
	["南非荷兰语", "Afrikaans", ["af", "af-ZA"]],
	["阿拉伯语", "Arabic", ["ar", "ar-AE", "ar-SA", "ar-QA", "ar-KW", "ar-SY", "ar-LB", "ar-PS", "ar-JO", "ar-EG", "ar-SD", "ar-TD", "ar-MA", "ar-DZ", "ar-TN", "ar-IQ", "ar-IR"]],
	["亚美尼亚语", "Armenian", ["hy"]],
	["阿萨姆语", "Assamese", ["as", "as-IN"]],
	["白俄罗斯语", "Belarusian", ["be"]],
	["孟加拉语", "Bengali", ["bn"]],
	["波斯尼亚语", "Bosnian", ["bs"]],
	["保加利亚语", "Bulgarian", ["bg"]],
	["加泰罗尼亚语", "Catalan", ["ca"]],
	["粤语（繁体）", "Chinese (Cantonese, Traditional)", ["zh-HK"]],
	["中文（普通话，简体）", "Chinese (Mandarin, Simplified)", ["zh", "zh-CN", "zh-Hans"]],
	["中文（普通话，繁体）", "Chinese (Mandarin, Traditional)", ["zh-TW", "zh-Hant"]],
	["克罗地亚语", "Croatian", ["hr"]],
	["捷克语", "Czech", ["cs", "cs-CZ"]],
	["丹麦语", "Danish", ["da", "da-DK"]],
	["荷兰语", "Dutch", ["nl"]],
	["英语", "English", ["en", "en-US", "en-AU", "en-GB", "en-IN", "en-NZ"]],
	["爱沙尼亚语", "Estonian", ["et"]],
	["芬兰语", "Finnish", ["fi"]],
	["弗拉芒语", "Flemish", ["nl-BE"]],
	["法语", "French", ["fr", "fr-CA"]],
	["格鲁吉亚语", "Georgian", ["ka", "ka-GE"]],
	["德语", "German", ["de"]],
	["德语（瑞士）", "German (Switzerland)", ["de-CH"]],
	["希腊语", "Greek", ["el"]],
	["古吉拉特语", "Gujarati", ["gu", "gu-IN"]],
	["希伯来语", "Hebrew", ["he"]],
	["印地语", "Hindi", ["hi"]],
	["匈牙利语", "Hungarian", ["hu"]],
	["印度尼西亚语", "Indonesian", ["id"]],
	["意大利语", "Italian", ["it"]],
	["日语", "Japanese", ["ja"]],
	["卡纳达语", "Kannada", ["kn"]],
	["哈萨克语", "Kazakh", ["kk", "kk-KZ"]],
	["韩语", "Korean", ["ko", "ko-KR"]],
	["拉脱维亚语", "Latvian", ["lv"]],
	["立陶宛语", "Lithuanian", ["lt"]],
	["马其顿语", "Macedonian", ["mk"]],
	["马来语", "Malay", ["ms"]],
	["马拉地语", "Marathi", ["mr"]],
	["蒙古语", "Mongolian", ["mn"]],
	["尼泊尔语", "Nepali", ["ne"]],
	["挪威语", "Norwegian", ["no"]],
	["普什图语", "Pashto", ["ps", "ps-AF"]],
	["波斯语", "Persian", ["fa"]],
	["波兰语", "Polish", ["pl"]],
	["葡萄牙语", "Portuguese", ["pt", "pt-BR", "pt-PT"]],
	["旁遮普语", "Punjabi", ["pa", "pa-IN"]],
	["罗马尼亚语", "Romanian", ["ro"]],
	["俄语", "Russian", ["ru"]],
	["塞尔维亚语", "Serbian", ["sr"]],
	["斯洛伐克语", "Slovak", ["sk"]],
	["斯洛文尼亚语", "Slovenian", ["sl"]],
	["西班牙语", "Spanish", ["es", "es-419"]],
	["瑞典语", "Swedish", ["sv", "sv-SE"]],
	["菲律宾语", "Tagalog", ["tl"]],
	["泰米尔语", "Tamil", ["ta"]],
	["泰卢固语", "Telugu", ["te"]],
	["泰语", "Thai", ["th", "th-TH"]],
	["土耳其语", "Turkish", ["tr", "tr-TR"]],
	["乌克兰语", "Ukrainian", ["uk"]],
	["乌尔都语", "Urdu", ["ur"]],
	["越南语", "Vietnamese", ["vi"]],
] as const;

export type DictationLanguage = "multi" | (typeof NOVA_3_LANGUAGES)[number][2][number];

export const DICTATION_LANGUAGES: readonly { code: DictationLanguage; label: string; search: string }[] = [
	{ code: "multi", label: "多语", search: "Multilingual" },
	...NOVA_3_LANGUAGES.flatMap(([label, search, codes]) =>
		codes.map((code, i) => ({
			code,
			label: i === 0 ? label : `${label}（${code}）`,
			search: i === 0 ? search : `${search} (${code})`,
		})),
	).sort((a, b) => a.label.localeCompare(b.label, "zh-CN")),
];

export function isDictationLanguage(value: unknown): value is DictationLanguage {
	return DICTATION_LANGUAGES.some(({ code }) => code === value);
}

/** Only language varies. Keep the owner's tuned streaming parameters. */
export function deepgramListenUrl(language: DictationLanguage): string {
	return "wss://api.deepgram.com/v1/listen" +
		"?model=nova-3&encoding=linear16&sample_rate=16000&channels=1" +
		"&smart_format=true&punctuate=true&endpointing=300" +
		`&language=${encodeURIComponent(language)}`;
}
