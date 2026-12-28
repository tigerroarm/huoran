export async function readMaterial(file: File) {
	if (file.size > 10 * 1024 * 1024) throw new Error("请选择 10 MB 以内的文件。");
	const extension = file.name.split(".").pop()?.toLowerCase();
	let text = "";
	if (extension === "pdf") {
		const pdf = await import("pdfjs-dist");
		pdf.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
		const loading = pdf.getDocument({ data: await file.arrayBuffer() });
		try {
			const doc = await loading.promise;
			for (let page = 1; page <= doc.numPages; page++) {
				const content = await (await doc.getPage(page)).getTextContent();
				const paragraph = content.items.map(item => "str" in item ? item.str : "").join(" ").trim();
				if (paragraph) text += "第 " + page + " 页\n" + paragraph + "\n\n";
				if (text.length > 100000) break;
			}
		} finally { await loading.destroy(); }
	} else if (extension && ["txt", "md", "markdown"].includes(extension)) text = await file.text();
	else throw new Error("请选择文字版 PDF、Markdown 或 TXT 文件。");
	if (!text.trim()) throw new Error("未读到文字。扫描件请在桌面版中识别。");
	if (text.length > 100000) throw new Error("资料超过 10 万字，请分章节导入。");
	return { id: crypto.randomUUID(), name: file.name, text: text.trim() };
}
