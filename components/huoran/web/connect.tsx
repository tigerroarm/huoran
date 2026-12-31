import { useEffect, useRef, useState } from "react";
import { ArrowLeft, BookOpen, ChevronDown, ChevronRight, ExternalLink, KeyRound, LoaderCircle, X } from "lucide-react";
import { ProviderIcon } from "@/components/settings/provider-icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { keyPage, providers, type Connection, type Provider } from "./model";

type ConnectProps = {
	current: Connection | null;
	pending: boolean;
	busy: boolean;
	error: string;
	clearError: () => void;
	close: () => void;
	connect: (value: Connection) => void;
	disconnect: () => void;
};

export function Connect({ current, pending, busy, error, clearError, close, connect, disconnect }: ConnectProps) {
	const dialog = useRef<HTMLDialogElement>(null);
	const firstService = useRef<HTMLButtonElement>(null);
	const keyInput = useRef<HTMLInputElement>(null);
	const [provider, select] = useState<Provider | null>(null);
	const [model, setModel] = useState("");
	const [key, setKey] = useState("");

	useEffect(() => {
		const node = dialog.current!;
		const opener = document.activeElement;
		node.showModal();
		return () => {
			node.close();
			if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
		};
	}, []);

	useEffect(() => {
		if (provider) keyInput.current?.focus();
		else firstService.current?.focus();
	}, [provider]);

	function choose(next: Provider | null) {
		// 返回上一步就丢弃密钥，避免换服务时把凭据带到另一个域名。
		setKey("");
		clearError();
		select(next);
		setModel(next && current?.provider.id === next.id ? current.model : next?.model ?? "");
	}

	return (
		<dialog ref={dialog} aria-labelledby="connect-title" aria-describedby="connect-context"
			onCancel={event => { event.preventDefault(); close(); }}
			className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto overscroll-contain rounded-xl border bg-[var(--bg-canvas)] p-5 text-[var(--text-primary)] shadow-[var(--shadow-composer)] backdrop:bg-black/40 sm:p-6">
			<header className="flex items-center justify-between gap-3">
				{provider ? (
					<Button variant="ghost" className="-ml-2 min-h-11 px-2" disabled={busy} onClick={() => choose(null)}>
						<ArrowLeft />选择其他服务
					</Button>
				) : <h2 id="connect-title" className="text-xl font-semibold">选择模型服务</h2>}
				<Button variant="ghost" size="icon-lg" className="-mr-2 size-11" aria-label="关闭" title="关闭" onClick={close}><X /></Button>
			</header>
			{provider && <h2 id="connect-title" className="mt-2 flex items-center gap-3 text-xl font-semibold">
				<ProviderIcon provider={provider.id} className="size-6" />连接 {provider.name}
			</h2>}
			<p id="connect-context" className="mt-1 text-pretty text-sm text-[var(--text-secondary)]">
				{pending ? "问题已保留，连接后会直接发送给所选模型。" : current ? "当前已连接 " + current.provider.name : "使用自己的 API Key，费用由所选服务商收取。"}
			</p>
			{!provider ? <>
				<div className="my-5 grid gap-2">
					{providers.map((item, index) => (
						<Button key={item.id} ref={index === 0 ? firstService : undefined} variant="outline" className="min-h-13 justify-start gap-3 rounded-md px-3 text-base" onClick={() => choose(item)}>
							<span className="grid size-8 place-items-center"><ProviderIcon provider={item.id} /></span>
							{item.name}<ChevronRight className="ml-auto text-[var(--text-secondary)]" />
						</Button>
					))}
				</div>
				<div className="flex flex-wrap items-center justify-between gap-1">
					<Button variant="ghost" className="min-h-11 px-2" onClick={close}>稍后连接</Button>
					{current ? <Button variant="outline" className="min-h-11" onClick={disconnect}>断开 {current.provider.name}</Button> : (
						<Button asChild variant="ghost" className="min-h-11 px-2">
							<a href="/demo" target="_blank" rel="noopener noreferrer"><BookOpen />打开免密钥示范课</a>
						</Button>
					)}
				</div>
			</> : (
				<form className="mt-4 grid gap-4" onSubmit={event => {
					event.preventDefault();
					if (!busy && key.trim() && model.trim()) connect({ provider, model: model.trim(), key: key.trim() });
				}}>
					<fieldset disabled={busy} className="grid min-w-0 gap-2">
						<div>
							<div className="flex items-center justify-between gap-2 text-sm">
								<label htmlFor="web-key" className="font-medium">API Key</label>
								<a href={keyPage(provider)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 underline underline-offset-4">获取密钥<ExternalLink className="size-4" /></a>
							</div>
							<Input id="web-key" ref={keyInput} className="min-h-11 text-lg" required type="password" spellCheck={false} autoComplete="off" placeholder={"粘贴 " + provider.name + " 密钥"}
								aria-describedby={error ? "connect-error" : "connect-privacy"} value={key} onChange={event => { clearError(); setKey(event.target.value); }} />
						</div>
						<details className="group min-w-0 text-sm text-[var(--text-secondary)]">
							<summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
								<ChevronDown className="size-4 group-open:rotate-180" />高级设置
							</summary>
							<label className="grid gap-2">模型名称
								<Input className="min-h-11 text-lg text-[var(--text-primary)]" value={model} onChange={event => { clearError(); setModel(event.target.value); }} />
							</label>
							<p className="mt-2 break-all font-mono text-xs">{new URL(provider.url).hostname}</p>
						</details>
					</fieldset>
					<p id="connect-privacy" className="text-pretty text-sm text-[var(--text-secondary)]">
						<span className="block">密钥仅在当前页面有效，刷新后需重新输入。</span>
						{pending ? "本次提问" : "验证会发送一条短消息，"}可能产生费用。
					</p>
					{error && <p id="connect-error" role="alert" className="text-sm text-[var(--lh-error)]">{error}</p>}
					<Button type="submit" className="min-h-11" disabled={busy || !key.trim() || !model.trim()}>
						{busy ? <LoaderCircle className="motion-safe:animate-spin" /> : <KeyRound />}
						{busy ? "正在连接…" : pending ? "验证并开始学习" : "验证并连接"}
					</Button>
					{busy && <Button type="button" className="min-h-11" variant="ghost" onClick={close}>停止</Button>}
				</form>
			)}
		</dialog>
	);
}
