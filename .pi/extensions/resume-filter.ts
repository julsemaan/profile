import { SessionSelectorComponent, type ExtensionAPI, type SessionInfo } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";

const PATCH = Symbol.for("profile.resume-filter");

// ponytail: use the subagent package's generated name and parent link, not the transcript.
function isSubagent(session: SessionInfo): boolean {
  return !!session.parentSessionPath && /#[0-9a-f]{8}$/i.test(session.name ?? "");
}

// Pi 1.12 has no resume-picker hook. Keep its private members at this boundary.
type List = Omit<ReturnType<SessionSelectorComponent["getSessionList"]>, "confirmingDeletePath" | "pendingSelectedPath" | "selectionTouched"> & {
  confirmingDeletePath: string | null;
  pendingSelectedPath?: string;
  selectionTouched: boolean;
};
type Header = {
  render(width: number): string[];
  confirmingDeletePath: string | null;
  statusMessage: object | null;
};
type Picker = {
  getSessionList(): List;
  header: Header;
  loadScope(scope: "current" | "all"): Promise<void>;
  requestRender(): void;
  [PATCH]?: () => void;
};
type View = {
  show: boolean;
  sessions: SessionInfo[];
  ordinary: SessionInfo[];
  showCwd: boolean;
  partial: boolean;
  requestRender(): void;
};

function installPatch(): (() => void) | undefined {
  const pickerProto = SessionSelectorComponent?.prototype as unknown as Picker | undefined;
  if (typeof pickerProto?.loadScope !== "function" || typeof pickerProto.getSessionList !== "function") return;
  pickerProto[PATCH]?.();
  const loadScope = pickerProto.loadScope;
  const lists = new WeakMap<List, View>();
  const headers = new WeakMap<Header, View>();
  let restoreParts: (() => void) | undefined;

  function patchParts(list: List, header: Header) {
    const listProto: List = Object.getPrototypeOf(list);
    const headerProto: Header = Object.getPrototypeOf(header);
    const { setSessions, handleInput } = listProto;
    const { render } = headerProto;
    if (typeof setSessions !== "function" || typeof handleInput !== "function" || typeof render !== "function") return;

    listProto.setSessions = function (this: List, sessions, showCwd, partial = false) {
      const view = lists.get(this);
      if (!view) return setSessions.call(this, sessions, showCwd, partial);
      Object.assign(view, { sessions, ordinary: sessions.filter(session => !isSubagent(session)), showCwd, partial });
      setSessions.call(this, view.show ? sessions : view.ordinary, showCwd, partial);
    };
    listProto.handleInput = function (this: List, data) {
      const view = lists.get(this);
      if (!view || this.confirmingDeletePath !== null || !matchesKey(data, Key.alt("a"))) {
        return handleInput.call(this, data);
      }
      view.show = !view.show;
      const target = this.pendingSelectedPath ?? this.getSelectedSessionPath();
      // A deliberately hidden row is not waiting for a progressive load.
      const hidingTarget = !view.show && view.sessions.some(session => session.path === target && isSubagent(session));
      if (hidingTarget) this.pendingSelectedPath = undefined;
      const touched = this.selectionTouched;
      // Keep the current row for this toggle, or let Pi select the first row if there wasn't one.
      this.selectionTouched = target !== undefined;
      try {
        setSessions.call(this, view.show ? view.sessions : view.ordinary, view.showCwd, touched && view.partial && !hidingTarget);
      } finally {
        this.selectionTouched = touched;
      }
      view.requestRender();
    };
    headerProto.render = function (this: Header, width) {
      const lines = render.call(this, width);
      const view = headers.get(this);
      if (!view || this.confirmingDeletePath !== null || this.statusMessage) return lines;
      const count = view.sessions.length - view.ordinary.length;
      const hint = `Alt+A: ${view.show ? "Hide" : "Show"} subagents (${count})`;
      return [...lines, truncateToWidth(hint, width)];
    };
    return () => {
      listProto.setSessions = setSessions;
      listProto.handleInput = handleInput;
      headerProto.render = render;
    };
  }

  pickerProto.loadScope = function (this: Picker, scope) {
    const list = this.getSessionList();
    const header = this.header;
    if (list && header && !lists.has(list) && typeof this.requestRender === "function" &&
      "selectionTouched" in list && "pendingSelectedPath" in list && "confirmingDeletePath" in list &&
      "confirmingDeletePath" in header && "statusMessage" in header) {
      restoreParts ??= patchParts(list, header);
      if (restoreParts) {
        const view = {
          show: false, sessions: [], ordinary: [], showCwd: false, partial: false,
          requestRender: this.requestRender.bind(this),
        };
        lists.set(list, view);
        headers.set(header, view);
      }
    }
    return loadScope.call(this, scope);
  };

  const restore = () => {
    if (pickerProto[PATCH] !== restore) return;
    pickerProto.loadScope = loadScope;
    restoreParts?.();
    delete pickerProto[PATCH];
  };
  pickerProto[PATCH] = restore;
  return restore;
}

export default function (pi: ExtensionAPI) {
  let restore: (() => void) | undefined;
  pi.on("session_start", (_event, ctx) => {
    restore?.();
    restore = ctx.mode === "tui" ? installPatch() : undefined;
  });
  pi.on("session_shutdown", () => {
    restore?.();
    restore = undefined;
  });
}
