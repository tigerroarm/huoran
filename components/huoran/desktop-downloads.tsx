"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import {
	AlertCircleIcon,
	ArrowRightIcon,
	ChevronDownIcon,
	GlobeIcon,
	MonitorIcon,
	LaptopIcon,
	PackageIcon,
	AlertTriangleIcon,
	ArrowLeftIcon,
	DownloadIcon,
	ExternalLinkIcon,
	InfoIcon,
	ServerIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyChecksumButton } from "./desktop-download-copy";
import { PUBLIC_DEMO_DESKTOP_RELEASE_URL, PUBLIC_DEMO_SELF_HOST_URL } from "./public-demo-contract";
import type { DesktopAsset, DesktopRelease } from "@/src/core";

type PlatformKey = "mac" | "windows" | "appImage" | "deb";

interface PlatformDefinition {
	key: PlatformKey;
	name: string;
	detail: string;
	downloadLabel: string;
}

const PLATFORMS: readonly PlatformDefinition[] = [
	{
		key: "mac",
		name: "macOS Apple Silicon",
		detail: "M 系列 · .dmg",
		downloadLabel: "下载 DMG",
	},
	{
		key: "windows",
		name: "Windows 10/11 x64",
		detail: ".exe 安装包",
		downloadLabel: "下载 Windows 版",
	},
	{
		key: "appImage",
		name: "Linux AppImage",
		detail: "x86_64 · .AppImage",
		downloadLabel: "下载 AppImage",
	},
	{
		key: "deb",
		name: "Linux Debian",
		detail: "amd64 · .deb",
		downloadLabel: "下载 .deb",
	},
];

type NonAvailableRelease = Exclude<DesktopRelease, { status: "available" }>;
type NonAvailableStatus = NonAvailableRelease["status"];

function getNonAvailablePresentation(status: NonAvailableStatus): {
	statusSentence: string;
	icon: typeof InfoIcon;
	iconClassName: string;
} {
	switch (status) {
		case "unpublished":
			return {
				statusSentence: "桌面版尚未发布公开安装包。",
				icon: InfoIcon,
				iconClassName: "text-[var(--text-muted)]",
			};
		case "unavailable":
			return {
				statusSentence: "暂时无法检查桌面版发布状态，请稍后再试。",
				icon: AlertCircleIcon,
				iconClassName: "text-[var(--lh-error)]",
			};
		case "incomplete":
			return {
				statusSentence: "桌面版安装包不完整，暂时不能下载。",
				icon: AlertTriangleIcon,
				iconClassName: "text-[var(--semantic-stuck)]",
			};
	}
}

export function formatReleaseVersion(version: string): string {
	const trimmed = version.trim();
	if (!trimmed) return "未知版本";
	return /^v/i.test(trimmed) ? `v${trimmed.slice(1)}` : `v${trimmed}`;
}

export function formatDownloadSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "大小未知";
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	const units = ["KB", "MB", "GB"] as const;
	let value = bytes / 1024;
	let unitIndex = 0;
	while (value >= 1024 && unitIndex < units.length - 1) {
		value /= 1024;
		unitIndex += 1;
	}
	return `${value.toFixed(1)} ${units[unitIndex]}`;
}

// 仅按浏览器提供的系统调整排序。无法推断芯片和 Linux 发行版，保留全部下载选项。
function currentSystem() {
	const platform = navigator.platform ?? "";
	if (navigator.userAgent?.includes("Android") || navigator.userAgent?.includes("CrOS")) return null;
	if (platform.startsWith("Mac") && !(navigator.maxTouchPoints > 1)) return "mac";
	if (platform.startsWith("Win")) return "windows";
	if (platform.startsWith("Linux") && platform.includes("x86_64")) return "linux";
	return null;
}

const subscribePlatform = () => () => {};

function SelfHostNote() {
	return (
		<p className="mt-6 text-xs leading-relaxed text-[var(--text-muted)]">
			需要独立部署？
			<a
				href={PUBLIC_DEMO_SELF_HOST_URL}
				target="_blank"
				rel="noopener noreferrer"
				className="inline-flex min-h-11 items-center gap-1 text-[var(--text-secondary)] underline-offset-4 hover:text-[var(--text-primary)] hover:underline sm:min-h-8"
			>
				查看自托管指南
				<ExternalLinkIcon className="size-3.5 shrink-0" aria-hidden="true" />
			</a>
			。
		</p>
	);
}

function AvailableAssetRow({
	platform,
	asset,
	preview,
	primary,
}: {
	platform: PlatformDefinition;
	asset: DesktopAsset;
	preview: boolean;
	primary: boolean;
}) {
	const sha256 = asset.sha256?.trim();
	const fileInfo = <>
		<span>{platform.detail}</span>
		<span className="whitespace-nowrap tabular-nums" data-testid={`asset-size-${platform.key}`}>{formatDownloadSize(asset.size)}</span>
	</>;
	const Icon = platform.key === "mac" ? LaptopIcon : platform.key === "windows" ? MonitorIcon : PackageIcon;
	return (
		<li
			data-platform={platform.key}
			className="flex flex-col gap-2 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-5 sm:py-5"
		>
			<div className="flex min-w-0 flex-1 items-start gap-3">
				<Icon className="mt-1 hidden size-5 shrink-0 text-[var(--text-secondary)] sm:block" aria-hidden="true" />
				<div className="min-w-0 flex-1">
					<h3 className="text-lg font-semibold">{platform.name}</h3>
					<div className="text-sm text-[var(--text-secondary)]">
						{sha256 ? (
							<details className="group min-w-0">
								<summary className="flex min-h-11 w-fit cursor-pointer list-none flex-wrap items-center gap-x-3 sm:min-h-8 [&::-webkit-details-marker]:hidden">
									{fileInfo}
									<span className="inline-flex items-center gap-1 group-hover:text-[var(--text-primary)]">文件校验<ChevronDownIcon aria-hidden="true" className="size-4 group-open:rotate-180" /></span>
								</summary>
								<div className="mb-2 space-y-2 break-all rounded-md bg-[var(--bg-canvas)] p-3 text-xs">
									<code data-testid={`asset-name-${platform.key}`}>{asset.name}</code>
									<p>SHA-256</p>
									<code className="block select-all" data-testid={`asset-sha256-${platform.key}`}>{sha256}</code>
									<CopyChecksumButton value={sha256} platformKey={platform.key} platformName={platform.name} />
								</div>
							</details>
						) : (
							<div className="flex flex-wrap items-center gap-x-3">
								{fileInfo}
								<code className="break-all text-xs" data-testid={`asset-name-${platform.key}`}>{asset.name}</code>
							</div>
						)}
					</div>
					{preview && platform.key === "mac" ? (
						<p className="mt-1 flex items-start gap-2 text-pretty text-sm text-[var(--text-secondary)]">
							<InfoIcon className="mt-0.5 size-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
							<span>首次打开若被系统拦下：打开「系统设置 → 隐私与安全性」，在下方点「仍要打开」即可。</span>
						</p>
					) : null}
					{platform.key === "windows" ? (
						<p
							className="mt-1 flex items-start gap-2 text-pretty text-sm text-[var(--text-secondary)]"
							data-testid="windows-unsigned-notice"
						>
							<InfoIcon className="mt-0.5 size-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
							<span>首次运行若弹出提示：点「更多信息 → 仍要运行」即可。</span>
						</p>
					) : null}
				</div>
			</div>
			<Button
				asChild
				variant={primary ? "default" : "outline"}
				className="min-h-11 w-full shrink-0 sm:min-h-10 sm:w-40"
			>
				<a
					href={asset.url}
					download={asset.name}
					data-testid={`download-${platform.key}`}
					aria-label={`下载 ${platform.name}：${asset.name}`}
				>
					<DownloadIcon className="size-4" aria-hidden="true" />
					{platform.downloadLabel}
				</a>
			</Button>
		</li>
	);
}

/**
 * /demo/downloads 公开下载页内容：
 * - 只消费服务端下传的可序列化发布结果，不自行请求个人 API 或外部地址；
 * - 未发布 / 检查失败 / 文件不完整时不渲染任何下载链接或假按钮；
 * - available 时才按平台展示真实下载链接、版本、大小与可复制校验值。
 */
export function DesktopDownloadsContent({ release, webHome = false, publicSite = false }: { release: DesktopRelease; webHome?: boolean; publicSite?: boolean }) {
	const system = useSyncExternalStore(subscribePlatform, currentSystem, () => null);
	const matches = (item: PlatformDefinition) => system === "linux" ? item.key === "appImage" || item.key === "deb" : item.key === system;
	const platforms = [...PLATFORMS].sort((a, b) => Number(matches(b)) - Number(matches(a)));
	const isAvailable = release.status === "available";
	// The public root is a landing page, not a model-connected workspace.
	const showHomeEntry = webHome && (!publicSite || isAvailable);
	const presentation = isAvailable ? null : getNonAvailablePresentation(release.status);
	const displayVersion = isAvailable ? formatReleaseVersion(release.version) : null;

	return (
		<div
			data-testid="desktop-downloads-page"
			data-release-status={release.status}
			data-version={isAvailable ? release.version : undefined}
			className="lh-study-pages mx-auto w-full min-w-0 max-w-3xl px-1 py-4 sm:py-8"
		>
			<header className="grid items-center gap-x-4 gap-y-2 sm:grid-cols-[1fr_auto]">
				<h1 className="font-title text-2xl sm:text-3xl">下载豁然</h1>
				{isAvailable && displayVersion ? (
					<p className="flex flex-wrap items-center gap-x-3 text-sm text-[var(--text-secondary)] sm:col-start-1">
						<span>
							{release.preview ? "桌面预览版" : "当前正式版本"}{" "}
							<span className="whitespace-nowrap font-medium text-[var(--text-primary)]" data-testid="desktop-release-version">{displayVersion}</span>
							{release.preview ? "，仅供试用。" : "。选择适合你电脑的安装包下载。"}
						</span>
						{release.preview && (
							<a
								className="inline-flex min-h-11 items-center gap-1 underline underline-offset-4 sm:min-h-8"
								href={release.preview.releaseUrl}
								target="_blank"
								rel="noopener noreferrer"
							>
								发布说明与来源验证
								<ExternalLinkIcon className="size-3.5 shrink-0" aria-hidden="true" />
							</a>
						)}
					</p>
				) : presentation ? (
					<p className="flex max-w-xl items-start gap-2 text-base text-pretty leading-relaxed text-[var(--text-secondary)] sm:col-start-1">
						<presentation.icon
							className={`mt-1 size-4 shrink-0 ${presentation.iconClassName}`}
							aria-hidden="true"
						/>
						<span>{presentation.statusSentence}</span>
					</p>
				) : null}
				{showHomeEntry && (
					<Button asChild variant={publicSite ? "ghost" : system && isAvailable ? "outline" : "default"} className="min-h-11 sm:col-start-2 sm:row-span-2 sm:row-start-1">
						<Link href={publicSite ? "/demo" : "/"} data-web-home prefetch={false}><GlobeIcon />{publicSite ? "课程示例" : "直接使用网页版"}<ArrowRightIcon /></Link>
					</Button>
				)}
			</header>

			{!isAvailable && presentation && (
				<section
					data-testid="desktop-downloads-status"
					data-release-status={release.status}
					className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap"
				>
					{release.status === "unavailable" && (
						<Button asChild variant="outline" className="min-h-11 sm:min-h-10">
							<a href={PUBLIC_DEMO_DESKTOP_RELEASE_URL} target="_blank" rel="noopener noreferrer">
								查看 GitHub 发布页<ExternalLinkIcon />
							</a>
						</Button>
					)}
					<Button asChild variant={publicSite || showHomeEntry ? "ghost" : "default"} className="min-h-11 sm:min-h-10">
						<a href="/demo" data-testid="downloads-continue-demo">
							<ArrowLeftIcon className="size-4" aria-hidden="true" />
							{publicSite ? "课程示例" : "继续网页版示范课"}
						</a>
					</Button>
					<Button asChild variant="ghost" className="min-h-11 sm:min-h-10">
						<a
							href={PUBLIC_DEMO_SELF_HOST_URL}
							target="_blank"
							rel="noopener noreferrer"
							data-testid="downloads-self-host-link"
						>
							<ServerIcon className="size-4" aria-hidden="true" />
							个人版自托管说明
							<ExternalLinkIcon className="size-3.5 text-[var(--text-muted)]" aria-hidden="true" />
						</a>
					</Button>
				</section>
			)}

			<section aria-labelledby="desktop-platforms-heading" className="mt-8">
				<div className="flex flex-wrap items-baseline justify-between gap-2 pb-2">
					<h2
						id="desktop-platforms-heading"
						className="font-title text-xl font-semibold text-[var(--text-primary)]"
					>
						{isAvailable ? "桌面安装包" : "支持的系统与格式"}
					</h2>
					{isAvailable ? (
						<p className="text-xs text-[var(--text-muted)]">3 个系统 · 4 个安装包</p>
					) : null}
				</div>
				<ul className="divide-y divide-[var(--border-hairline)]" data-testid="desktop-platform-list">
					{platforms.map((platform) => {
						if (release.status === "available") {
							return (
								<AvailableAssetRow
									key={platform.key}
									platform={platform}
									primary={matches(platform) && system !== "linux"}
									asset={release.downloads[platform.key]}
									preview={Boolean(release.preview)}
								/>
							);
						}
						return (
							<li
								key={platform.key}
								data-platform={platform.key}
								className="flex flex-col gap-1 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
							>
								<div className="min-w-0">
									<p className="text-sm font-medium text-[var(--text-primary)]">{platform.name}</p>
									<p className="mt-0.5 text-xs text-[var(--text-muted)]">{platform.detail}</p>
								</div>
							</li>
						);
					})}
				</ul>
			</section>

			{isAvailable ? <SelfHostNote /> : null}
		</div>
	);
}
