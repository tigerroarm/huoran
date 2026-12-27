import {
	AlertCircleIcon,
	AlertTriangleIcon,
	ArrowLeftIcon,
	DownloadIcon,
	ExternalLinkIcon,
	InfoIcon,
	ServerIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyChecksumButton } from "./desktop-download-copy";
import { PUBLIC_DEMO_SELF_HOST_URL } from "./public-demo-contract";
// 下载视图只接收后端发布契约的结构化结果；按产品分工从独立模块直引类型，不经 public 首屏 barrel。
// eslint-disable-next-line import/no-restricted-paths -- 仅类型导入后端下载契约，运行时只接收页面下传的普通对象
import type { DesktopAsset, DesktopRelease } from "@/src/server/desktop-downloads";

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
		detail: "DMG 安装包 · Apple Silicon（M 系列）",
		downloadLabel: "下载 DMG",
	},
	{
		key: "windows",
		name: "Windows 10/11 x64",
		detail: "NSIS 安装程序（.exe）",
		downloadLabel: "下载 Windows 版",
	},
	{
		key: "appImage",
		name: "Linux AppImage",
		detail: "AppImage（x86_64）",
		downloadLabel: "下载 AppImage",
	},
	{
		key: "deb",
		name: "Linux Debian",
		detail: "Debian 安装包（.deb，amd64）",
		downloadLabel: "下载 .deb",
	},
];

type NonAvailableRelease = Exclude<DesktopRelease, { status: "available" }>;
type NonAvailableStatus = NonAvailableRelease["status"];

function getNonAvailablePresentation(status: NonAvailableStatus): {
	title: string;
	description: string;
	platformStatus: string;
	icon: typeof InfoIcon;
	iconClassName: string;
} {
	switch (status) {
		case "unpublished":
			return {
				title: "桌面版尚未发布",
				description:
					"豁然桌面版还没有公开发布的安装包。你可以继续网页版示范课；想在自己的电脑上运行完整版，也可以按自托管说明部署个人版。",
				platformStatus: "尚未发布",
				icon: InfoIcon,
				iconClassName: "text-[var(--text-muted)]",
			};
		case "unavailable":
			return {
				title: "暂时无法检查桌面版发布状态",
				description:
					"发布状态检查失败，暂时无法确认下载信息。请稍后重新打开本页，或先继续网页版示范课；想在本机运行完整版，也可以按自托管说明部署个人版。",
				platformStatus: "暂时无法确认",
				icon: AlertCircleIcon,
				iconClassName: "text-[var(--lh-error)]",
			};
		case "incomplete":
			return {
				title: "桌面版安装包不完整",
				description:
					"已检测到的桌面版发布文件不完整，暂时不能提供下载。请先继续网页版示范课，或按自托管说明部署个人版。",
				platformStatus: "安装包不完整",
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

function SelfHostNote() {
	return (
		<p className="mt-6 text-xs leading-relaxed text-[var(--text-muted)]">
			不想安装桌面版？也可以
			<a
				href={PUBLIC_DEMO_SELF_HOST_URL}
				target="_blank"
				rel="noopener noreferrer"
				className="inline-flex min-h-11 items-center gap-1 text-[var(--text-secondary)] underline-offset-4 hover:text-[var(--text-primary)] hover:underline sm:min-h-8"
			>
				按自托管说明部署个人版
				<ExternalLinkIcon className="size-3.5 shrink-0" aria-hidden="true" />
			</a>
			。
		</p>
	);
}

function AvailableAssetRow({
	platform,
	asset,
}: {
	platform: PlatformDefinition;
	asset: DesktopAsset;
}) {
	const sha256 = asset.sha256?.trim();
	return (
		<li
			data-platform={platform.key}
			className="flex flex-col gap-4 py-5 sm:flex-row sm:items-start sm:justify-between sm:gap-6"
		>
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
					<h3 className="text-base font-medium text-[var(--text-primary)]">{platform.name}</h3>
					<span className="text-xs text-[var(--text-muted)]">{platform.detail}</span>
				</div>
				<p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-muted)]">
					<span className="break-all font-mono text-[var(--text-secondary)]" data-testid={`asset-name-${platform.key}`}>
						{asset.name}
					</span>
					<span aria-hidden="true">·</span>
					<span className="tabular-nums" data-testid={`asset-size-${platform.key}`}>
						{formatDownloadSize(asset.size)}
					</span>
				</p>
				{sha256 ? (
					<div className="mt-2 flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-3">
						<span className="shrink-0 text-xs font-medium text-[var(--text-muted)]">SHA-256</span>
						<code
							className="min-w-0 break-all font-mono text-xs leading-relaxed text-[var(--text-secondary)]"
							data-testid={`asset-sha256-${platform.key}`}
						>
							{sha256}
						</code>
						<CopyChecksumButton
							value={sha256}
							platformKey={platform.key}
							platformName={platform.name}
							className="self-start"
						/>
					</div>
				) : null}
				{platform.key === "windows" ? (
					<p
						className="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-[var(--semantic-stuck)]"
						data-testid="windows-unsigned-notice"
					>
						<AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
						<span>Windows 安装包未签名，系统可能提示未知发布者或 SmartScreen 警告。</span>
					</p>
				) : null}
			</div>
			<Button
				asChild
				size="sm"
				className="min-h-11 w-full shrink-0 sm:min-h-9 sm:w-auto"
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
export function DesktopDownloadsContent({ release }: { release: DesktopRelease }) {
	const isAvailable = release.status === "available";
	const presentation = isAvailable ? null : getNonAvailablePresentation(release.status);
	const displayVersion = isAvailable ? formatReleaseVersion(release.version) : null;

	return (
		<div
			data-testid="desktop-downloads-page"
			data-release-status={release.status}
			data-version={isAvailable ? release.version : undefined}
			className="mx-auto w-full min-w-0 max-w-3xl"
		>
			<header className="border-b border-[var(--border-hairline)] pb-6">
				<p className="lh-kicker">桌面版</p>
				<h1 className="lh-display mt-2 text-2xl text-[var(--text-primary)] sm:text-3xl">下载豁然</h1>
				{isAvailable && displayVersion ? (
					<p className="mt-3 max-w-xl text-base text-[var(--text-secondary)]">
						当前正式版本{" "}
						<span
							className="font-medium text-[var(--text-primary)]"
							data-testid="desktop-release-version"
						>
							{displayVersion}
						</span>
						。选择适合你电脑的安装包下载。
					</p>
				) : (
					<p className="mt-3 max-w-xl text-base text-[var(--text-secondary)]">
						查看豁然桌面版支持的系统与安装包。
					</p>
				)}
			</header>

			{!isAvailable && presentation && (
				<section
					data-testid="desktop-downloads-status"
					data-release-status={release.status}
					className="mt-6 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 sm:p-6"
				>
					<div className="flex items-start gap-3">
						<presentation.icon
							className={`mt-0.5 size-5 shrink-0 ${presentation.iconClassName}`}
							aria-hidden="true"
						/>
						<div className="min-w-0">
							<h2 className="font-title text-xl font-semibold text-[var(--text-primary)]">
								{presentation.title}
							</h2>
							<p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">
								{presentation.description}
							</p>
						</div>
					</div>
					<div className="mt-5 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
						<Button asChild className="min-h-11 sm:min-h-10">
							<a href="/demo" data-testid="downloads-continue-demo">
								<ArrowLeftIcon className="size-4" aria-hidden="true" />
								继续网页版示范课
							</a>
						</Button>
						<Button asChild variant="outline" className="min-h-11 sm:min-h-10">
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
					</div>
					<p className="mt-3 text-xs leading-relaxed text-[var(--text-muted)]">
						自托管说明会打开部署文档，可在自己的电脑或服务器上运行个人版。
					</p>
				</section>
			)}

			<section aria-labelledby="desktop-platforms-heading" className="mt-8">
				<div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
					<h2
						id="desktop-platforms-heading"
						className="font-title text-xl font-semibold text-[var(--text-primary)]"
					>
						{isAvailable ? "安装包" : "支持平台"}
					</h2>
					<p className="text-xs text-[var(--text-muted)]">
						{isAvailable ? "共 4 个平台" : "暂无可下载文件"}
					</p>
				</div>
				<ul className="divide-y divide-[var(--border-hairline)]" data-testid="desktop-platform-list">
					{PLATFORMS.map((platform) => {
						if (release.status === "available") {
							return (
								<AvailableAssetRow
									key={platform.key}
									platform={platform}
									asset={release.downloads[platform.key]}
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
								<p
									className="shrink-0 text-xs font-medium text-[var(--text-secondary)]"
									data-testid={`platform-status-${platform.key}`}
								>
									{presentation?.platformStatus}
								</p>
							</li>
						);
					})}
				</ul>
			</section>

			{isAvailable ? <SelfHostNote /> : null}
		</div>
	);
}
