import { useEffect, useRef, useState } from "react";
import { ExternalLink, KeyRound, LoaderCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { keyPage, providers, type Connection, type Provider } from "./model";

export function Connect({ current, pending, busy, error, close, connect, disconnect }: {
	current: Connection | null; pending: boolean; busy: boolean; error: string;
	close: () => void; connect: (value: Connection) => void; disconnect: () => void;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [provider, select] = useState<Provider>(current?.provider ?? providers[0]);
	const [model, setModel] = useState<string>(current?.model ?? provider.model);
	const [key, setKey] = useState("");
	useEffect(() => {
		const node = dialog.current!;
		node.showModal();
		return () => node.close();
	}, []);
	return <dialog ref={dialog} aria-labelledby="connect-title" onCancel={e => { e.preventDefault(); close(); }}
		className="m-auto w-full max-w-md rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-6 text-[var(--text-primary)] shadow-[var(--shadow-composer)] backdrop:bg-black/40">
		<div className="mb-4 flex items-center justify-between gap-2">
			<h2 id="connect-title" className="text-2xl font-semibold">连接自己的模型</h2>
			<Button variant="ghost" size="icon-lg" aria-label="关闭" onClick={close}><X /></Button>
		</div>
		{pending && <p className="mb-4 text-sm text-[var(--text-secondary)]">问题已保留，连接后会直接发送给所选模型。</p>}
		<form className="flex flex-col gap-4" onSubmit={e => {e.preventDefault(); if (key.trim() && model.trim() && !busy) connect({ provider, model: model.trim(), key: key.trim() });}}>
			<fieldset disabled={busy} className="flex flex-col gap-4">
				<label className="grid gap-2 text-sm">1. 选择服务
					<select value={provider.id} className="min-h-11 rounded-md border bg-[var(--bg-canvas)] px-3" onChange={e => {
						const next = providers.find(p => p.id === e.target.value)!;
						select(next); setModel(next.model); setKey("");
					}}>{providers.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}</select>
				</label>
				<div>
					<div className="flex items-center justify-between gap-2 text-sm">
						<label htmlFor="web-key">2. 粘贴 API Key</label>
						<a className="inline-flex min-h-11 items-center gap-1 underline underline-offset-4" href={keyPage(provider)} target="_blank" rel="noopener noreferrer">获取密钥<ExternalLink className="size-4" /></a>
					</div>
					<Input id="web-key" className="min-h-11" required type="password" spellCheck={false} autoComplete="off" placeholder={provider.name + " API Key"} value={key} onChange={e => setKey(e.target.value)} />
					<p className="mt-2 text-sm text-[var(--text-secondary)]">第一次使用？点击「获取密钥」，登录 {provider.name} 后创建密钥，再复制到这里。</p>
				</div>
				<details className="text-sm text-[var(--text-secondary)]"><summary className="cursor-pointer">模型 · {model}</summary>
					<Input aria-label="模型名称" className="mt-2 min-h-11" value={model} onChange={e => setModel(e.target.value)} />
				</details>
			</fieldset>
			<p className="text-xs leading-relaxed text-[var(--text-secondary)]">密钥只在当前页面使用，刷新后需重新输入。浏览器直连 {new URL(provider.url).hostname}。{pending ? "发送问题" : "验证会发送一条短消息，"}可能产生费用。</p>
			{error && <p role="alert" className="text-sm text-[var(--lh-error)]">{error}</p>}
			<Button type="submit" className="min-h-11" disabled={busy || !key.trim() || !model.trim()}>{busy ? <LoaderCircle className="animate-spin" /> : <KeyRound />}{busy ? "正在连接…" : pending ? "验证并开始学习" : "验证并连接"}</Button>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<Button type="button" className="min-h-11" variant="ghost" onClick={close}>{busy ? "停止" : "稍后再说"}</Button>
				{current && <Button type="button" variant="outline" onClick={disconnect}>断开 {current.provider.name}</Button>}
				{!current && !busy && <a href="/demo" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 text-sm underline underline-offset-4">免密钥体验示范课<ExternalLink className="size-4" /></a>}
			</div>
		</form>
	</dialog>;
}
