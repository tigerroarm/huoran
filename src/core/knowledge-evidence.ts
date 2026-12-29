/** Model-facing provenance, not a change to search ranking or UI navigation. */
export function knowledgeEvidence(hit: { kind: string; matchLine?: number }) {
	if (hit.kind !== "资料") return "derived" as const;
	// The search index independently locates a matching line in the body.
	// A ranked title/heading hit alone does not establish a matching excerpt.
	return hit.matchLine !== undefined ? "source-text" as const : "source-metadata" as const;
}
