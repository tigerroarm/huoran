import type { ThemeMode } from "./public-demo-contract";
import type { DemoStep } from "./demo-lesson-state";

/**
 * 公开示范课首屏水合前的受控预加载监听契约（纯同构常量与读取工具）。
 *
 * 约束：
 * - 脚本是静态常量，不拼接任何服务端/用户数据，不使用 eval、依赖或外部请求；
 * - 仅响应固定白名单内、带明确语义 data 属性的控件：主题、预测选项、步骤跳转；
 * - 每类只保留最后一次意图，不排队任意元素，不处理提交、清空、重置、下载等动作；
 * - React 接管后由公开外壳统一移除监听并清空全局状态，各组件在恢复本机进度后消费对应意图。
 */
export const PUBLIC_DEMO_PRELOAD_GLOBAL = "__huoranPublicDemoPreload" as const;
export const PUBLIC_DEMO_PRELOAD_THEME_ATTR = "data-public-demo-theme" as const;
export const PUBLIC_DEMO_PRELOAD_PREDICTION_ATTR = "data-public-demo-prediction" as const;
export const PUBLIC_DEMO_PRELOAD_STEP_ATTR = "data-public-demo-step" as const;

export const PUBLIC_DEMO_PRELOAD_PREDICTION_IDS = ["p1", "p2", "p3", "p4"] as const;
export const PUBLIC_DEMO_PRELOAD_STEPS = [
	"predict",
	"explore",
	"practice",
	"summary",
] as const satisfies readonly DemoStep[];

export const PUBLIC_DEMO_PRELOAD_SCRIPT = `(function () {
  var KEY = "__huoranPublicDemoPreload";
  var STORAGE_KEY = "huoran:public-demo-theme";
  if (!document || !document.documentElement || window[KEY]) return;
  var root = document.documentElement;
  var savedStyle = root.getAttribute("style");
  var state = { active: true, theme: null, prediction: null, step: null };
  window[KEY] = state;
  function applyTheme(mode) {
    if (mode === "dark") {
      root.classList.remove("light");
      root.classList.add("dark");
      root.removeAttribute("style");
      return;
    }
    root.classList.remove("dark");
    root.classList.add("light");
    if (savedStyle === null) root.removeAttribute("style");
    else root.setAttribute("style", savedStyle);
  }
  try {
    var stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "dark" || stored === "light") applyTheme(stored);
  } catch (error) {}
  function rememberTheme(mode) {
    state.theme = mode;
    applyTheme(mode);
    try { window.localStorage.setItem(STORAGE_KEY, mode); } catch (error) {}
  }
  function onClick(event) {
    if (!state.active || event.defaultPrevented) return;
    if (typeof event.button === "number" && event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var target = event.target;
    if (!target || typeof target.closest !== "function") return;
    var el = target.closest("[data-public-demo-theme]");
    if (el) {
      var mode = el.getAttribute("data-public-demo-theme");
      if (mode === "dark" || mode === "light") rememberTheme(mode);
      return;
    }
    el = target.closest("[data-public-demo-prediction]");
    if (el) {
      var prediction = el.getAttribute("data-public-demo-prediction");
      if (prediction === "p1" || prediction === "p2" || prediction === "p3" || prediction === "p4") {
        state.prediction = prediction;
      }
      return;
    }
    el = target.closest("[data-public-demo-step]");
    if (el) {
      var step = el.getAttribute("data-public-demo-step");
      if (step === "predict" || step === "explore" || step === "practice" || step === "summary") {
        state.step = step;
      }
    }
  }
  document.addEventListener("click", onClick, true);
  state.stop = function () {
    if (!state.active) return;
    state.active = false;
    document.removeEventListener("click", onClick, true);
  };
})();`;

interface PublicDemoPreloadState {
	active?: boolean;
	theme?: unknown;
	prediction?: unknown;
	step?: unknown;
	stop?: unknown;
}

type PreloadWindow = Window & { __huoranPublicDemoPreload?: PublicDemoPreloadState };

function getPreloadState(): PublicDemoPreloadState | null {
	if (typeof window === "undefined") return null;
	const candidate = (window as PreloadWindow)[PUBLIC_DEMO_PRELOAD_GLOBAL];
	return candidate && typeof candidate === "object" ? candidate : null;
}

/** 消费水合前记录的主题意图（只取一次，后续重复调用返回空）。 */
export function takePublicDemoPreloadTheme(): ThemeMode | null {
	const state = getPreloadState();
	if (!state) return null;
	const value = state.theme;
	state.theme = null;
	return value === "dark" || value === "light" ? value : null;
}

/** 消费水合前记录的预测选项与步骤意图（只取一次，非法值直接丢弃）。 */
export function takePublicDemoPreloadLesson(): { prediction: string | null; step: DemoStep | null } {
	const state = getPreloadState();
	if (!state) return { prediction: null, step: null };
	const rawPrediction = state.prediction;
	const rawStep = state.step;
	state.prediction = null;
	state.step = null;
	const prediction =
		typeof rawPrediction === "string" &&
		(PUBLIC_DEMO_PRELOAD_PREDICTION_IDS as readonly string[]).includes(rawPrediction)
			? rawPrediction
			: null;
	const step =
		typeof rawStep === "string" && (PUBLIC_DEMO_PRELOAD_STEPS as readonly string[]).includes(rawStep)
			? (rawStep as DemoStep)
			: null;
	return { prediction, step };
}

/** React 接管后移除预加载监听，清空全局意图并删除全局状态对象。 */
export function stopPublicDemoPreload(): void {
	const state = getPreloadState();
	if (!state) return;
	if (typeof state.stop === "function") {
		try {
			(state.stop as () => void)();
		} catch {
			// 清理失败不应影响 React 接管。
		}
	}
	state.active = false;
	state.theme = null;
	state.prediction = null;
	state.step = null;
	state.stop = undefined;
	const view = window as PreloadWindow;
	try {
		delete view[PUBLIC_DEMO_PRELOAD_GLOBAL];
	} catch {
		view[PUBLIC_DEMO_PRELOAD_GLOBAL] = undefined;
	}
}
