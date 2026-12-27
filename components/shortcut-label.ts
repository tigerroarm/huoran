"use client";

import { useCallback, useSyncExternalStore } from "react";
import { formatBinding, IS_MAC } from "@/src/core";

const subscribe = () => () => {};
const getClientSnapshot = () => IS_MAC;
const getServerSnapshot = () => false;

/** Server HTML always uses the cross-platform Ctrl labels; after hydration the
 *  browser's real platform can switch to ⌘/⌥/⇧ without a text mismatch. */
export function useIsMacPlatform(): boolean {
	return useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);
}

export function useFormatBinding(): (binding: string) => string {
	const mac = useIsMacPlatform();
	return useCallback((binding: string) => formatBinding(binding, mac), [mac]);
}
