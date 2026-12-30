import { readWorkspace, rememberScroll, useWorkspaceFlag, useWorkspaceScroll, useWorkspaceState } from "../../lib/workspace";
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Plus, Search, Star } from "lucide-react";
import "./IndicatorFavorites.css";

type Indicator = { id: string; label: string };
type Selection = { favorites: string[]; onToggle: (id: string) => void };
type Group = { label: string; indicators: Indicator[] };

export function IndicatorWord({ word }: { word: string }) {
  return <span className="tm-indicator-word" data-word={word}><bdi>{word}</bdi></span>;
}

// Measure the original label as one run. Keep its word widths for wrapping
// while drawing the visible letters in Geist, including in narrow Favorites.
export function IndicatorName({ label, className = "", style, suffix = "" }: {
  label: string; className?: string; style?: CSSProperties; suffix?: string;
}) {
  return (
    <span className={`tm-indicator-name ${className}`} style={style} data-label={label + suffix}>
      <span>
        {label.split(/(\s+)/).map((word, index) => word.trim() ? <IndicatorWord key={index} word={word} /> : word)}
        {suffix}
      </span>
    </span>
  );
}

// The existing clamped text determines the card height, line breaks and
// alignment. Paint each visible line once so the ellipsis uses the same font.
export function IndicatorSubtitle({ label, className, style }: {
  label: string; className: string; style: CSSProperties;
}) {
  const source = useRef<HTMLSpanElement>(null);
  const display = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = source.current!;
    const layer = display.current!;
    const observer = new ResizeObserver(() => {
      const text = element.firstChild;
      if (!text || text.nodeType !== Node.TEXT_NODE) return;
      const box = element.getBoundingClientRect();
      const limit = Number(getComputedStyle(element).webkitLineClamp);
      const range = document.createRange();
      const rows: { top: number; left: number; text: string }[] = [];
      for (const match of label.matchAll(/\S+/g)) {
        range.setStart(text, match.index);
        range.setEnd(text, match.index + match[0].length);
        const { top, left } = range.getBoundingClientRect();
        const last = rows[rows.length - 1];
        if (last && Math.abs(top - last.top) < 1) {
          last.text += " " + match[0];
        } else if (last && rows.length === limit) {
          last.text += "…";
          break;
        } else {
          rows.push({ top, left, text: match[0] });
        }
      }
      layer.replaceChildren(...rows.map(row => {
        const line = document.createElement("span");
        line.style.paddingInlineStart = (row.left - box.left) + "px";
        line.dataset.text = row.text;
        return line;
      }));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [label]);

  return (
    <span ref={source} className={className} style={style}>
      {label}<span ref={display} className="tm-subtitle-lines" aria-hidden="true" />
    </span>
  );
}

const sectionKey = (label: string) => `analytics.indicators.${label}.collapsed`;
type Disclosure = { id: string; controls?: string; state: ReturnType<typeof useWorkspaceFlag> };

// These sections share a row. If the older settings disagree, show both.
export function useStructureRow(): Partial<Record<string, Disclosure>> {
  const id = useId();
  const labels = ["Price Structure", "Regime & Structure"];
  const state = useWorkspaceState(sectionKey("structureRow"), false, value =>
    typeof value === "boolean" ? value : labels.every(label => readWorkspace(sectionKey(label)) === true));
  const controls = `${id}-price ${id}-regime`;
  return {
    [labels[0]]: { id: `${id}-price`, controls, state },
    [labels[1]]: { id: `${id}-regime`, controls, state },
  };
}

type SectionProps = {
  label: string; style?: CSSProperties; actions?: ReactNode; children: ReactNode;
};

export function IndicatorSection({ linked, ...props }: SectionProps & { linked?: Disclosure }) {
  return linked ? <SectionBody {...props} disclosure={linked} /> : <StandaloneSection {...props} />;
}

function StandaloneSection(props: SectionProps) {
  const id = useId();
  const state = useWorkspaceFlag(sectionKey(props.label), false);
  return <SectionBody {...props} disclosure={{ id, state }} />;
}

function SectionBody({ label, style, actions, children, disclosure }: SectionProps & { disclosure: Disclosure }) {
  const [collapsed, setCollapsed] = disclosure.state;
  const action = `${collapsed ? "Expand" : "Collapse"} ${label}`;
  // Favorites and Strategies own their scrollable strips. The other groups scroll here.
  const restoreGrid = useWorkspaceScroll(`indicators.${label}`, !actions && !collapsed);
  return (
    <section className="tm-indicator-section" aria-label={label}
      style={collapsed ? { ...style, alignSelf: "flex-start" } : style}>
      <header>
        <h3>
          <button type="button" className="tm-indicator-disclosure" aria-expanded={!collapsed}
            aria-controls={disclosure.controls ?? disclosure.id}
            aria-description={disclosure.controls ? "Toggles both structure groups" : undefined}
            aria-label={action} title={action} onClick={() => setCollapsed(v => !v)}>
            <ChevronDown size={13} aria-hidden /><IndicatorName label={label} />
          </button>
        </h3>
        {!collapsed && actions}
      </header>
      <div id={disclosure.id} hidden={collapsed} ref={restoreGrid} className={actions ? undefined : "tm-indicator-grid"}>
        {!collapsed && children}
      </div>
    </section>
  );
}

export function IndicatorStar({ indicator, favorites, onToggle }: Selection & { indicator: Indicator }) {
  const active = favorites.includes(indicator.id);
  const name = indicator.label.replace(/\s+/g, " ");
  const action = active ? `Remove ${name} from Favorites` : `Add ${name} to Favorites`;
  return (
    <button type="button" className="tm-indicator-star" aria-pressed={active}
      title={action} aria-label={action} onClick={() => onToggle(indicator.id)}>
      <Star size={13} fill={active ? "currentColor" : "none"} aria-hidden />
    </button>
  );
}

function FavoritePicker({ groups, favorites, onToggle }: Selection & { groups: Group[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const matches = groups.map(group => ({
    ...group,
    indicators: group.indicators.filter(item =>
      item.label.replace(/\s+/g, " ").toLowerCase().includes(term) || group.label.toLowerCase().includes(term)),
  })).filter(group => group.indicators.length);

  return (
    <>
      <button className="tm-favorites-add" type="button" title="Manage favorite indicators"
        aria-label="Manage favorite indicators" aria-haspopup="dialog" onClick={() => {
          dialog.current?.showModal();
          dialog.current?.querySelector("input")?.focus();
        }}>
        <Plus size={14} aria-hidden />
      </button>
      <dialog ref={dialog} className="tm-favorite-picker" aria-label="Favorite indicators"
        onClose={() => setQuery("")} onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}
        onKeyDown={e => {
          e.stopPropagation();
          if (e.key === "Escape") dialog.current?.close();
        }}>
        <div className="tm-picker-content">
          <div className="tm-picker-title">
            <h2>Favorite indicators</h2>
            <span aria-live="polite">{favorites.length} selected</span>
            <button type="button" onClick={() => dialog.current?.close()}>Done</button>
          </div>
          <label className="tm-picker-search">
            <Search size={14} aria-hidden />
            <input type="search" aria-label="Search indicators" placeholder="Search indicators or categories"
              value={query} onChange={e => setQuery(e.target.value)} />
          </label>
          <div className="tm-picker-list">
            {matches.map(group => (
              <section key={group.label} aria-label={group.label}>
                <h3>{group.label}</h3>
                <div>
                  {group.indicators.map(({ id, label }) => {
                    const active = favorites.includes(id);
                    return (
                      <button key={id} type="button" aria-pressed={active} onClick={() => onToggle(id)}>
                        <Star size={13} fill={active ? "currentColor" : "none"} aria-hidden />
                        {label}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
            {!matches.length && <p>No matching indicators</p>}
          </div>
        </div>
      </dialog>
    </>
  );
}

// The cards keep their positions while dragging. Only change the saved order
// on drop, so cancelling never changes either list or remounts chart bodies.
function useFavoriteReorder(favorites: string[], onReorder: (next: string[]) => void) {
  const drag = useRef<{
    handle: HTMLElement; pointerId: number; source: HTMLElement; target?: HTMLElement;
    frame?: number;
  } | null>(null);

  function cancel() {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (current.frame !== undefined) cancelAnimationFrame(current.frame);
    current.source.removeAttribute("data-moving");
    current.target?.removeAttribute("data-drop");
    if (current.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
  }

  useLayoutEffect(() => {
    window.addEventListener("blur", cancel);
    return () => { window.removeEventListener("blur", cancel); cancel(); };
  }, [favorites]);

  function move(handle: HTMLElement, to: number) {
    const id = handle.closest<HTMLElement>("[data-indicator]")?.dataset.indicator;
    const from = id ? favorites.indexOf(id) : -1;
    if (from < 0 || to < 0 || to >= favorites.length || from === to) return;
    const next = [...favorites];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onReorder(next);
    requestAnimationFrame(() => {
      handle.focus({ preventScroll: true });
      handle.closest("[data-indicator]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }

  function aim(event: PointerEvent<HTMLDivElement>, scroll: boolean) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const { currentTarget: row, clientX: x, clientY: y } = event;
    if (current.frame !== undefined) cancelAnimationFrame(current.frame);
    function update() {
      if (!current || current !== drag.current) return;
      current.target?.removeAttribute("data-drop");
      current.target = undefined;
      const bounds = row.getBoundingClientRect();
      if (y < bounds.top || y > bounds.bottom || x < bounds.left || x > bounds.right) return;

      // Keep moving past the visible cards when the pointer rests at an edge.
      const before = row.scrollLeft;
      if (scroll && row.scrollWidth > row.clientWidth) {
        if (x < bounds.left + 32) row.scrollLeft -= 10;
        else if (x > bounds.right - 32) row.scrollLeft += 10;
        if (row.scrollLeft !== before) current.frame = requestAnimationFrame(update);
      }
      const cards = Array.from(row.querySelectorAll<HTMLElement>(":scope > [data-indicator]"));
      // A drop in a gap belongs between its two neighbors in either direction.
      const from = cards.indexOf(current.source);
      let to = cards.findIndex(card => x <= card.getBoundingClientRect().right);
      if (to === -1) to = cards.length - 1;
      else if (to > from && x < cards[to].getBoundingClientRect().left) to--;
      const target = cards[to];
      if (!target || target === current.source) return;
      current.target = target;
      target.dataset.drop = to < from ? "before" : "after";
    }
    update();
  }

  return {
    onPointerDown(e: PointerEvent<HTMLDivElement>) {
      const handle = (e.target as Element).closest<HTMLElement>(".tm-favorite-grip");
      const source = handle?.closest<HTMLElement>("[data-indicator]");
      if (!handle || !source || favorites.length < 2 || !e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(e.pointerId);
      drag.current = { handle, pointerId: e.pointerId, source };
      source.dataset.moving = "";
    },
    onPointerMove(e: PointerEvent<HTMLDivElement>) { aim(e, true); },
    onPointerUp(e: PointerEvent<HTMLDivElement>) {
      const current = drag.current;
      if (current?.pointerId !== e.pointerId) return;
      aim(e, false);
      const id = current.target?.dataset.indicator;
      cancel();
      if (id) move(current.handle, favorites.indexOf(id));
    },
    onLostPointerCapture(e: PointerEvent<HTMLDivElement>) { if (drag.current?.pointerId === e.pointerId) cancel(); },
    onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
      const handle = (e.target as Element).closest<HTMLElement>(".tm-favorite-grip");
      if (!handle) return;
      if (e.key === "Escape" && drag.current) {
        e.stopPropagation();
        cancel();
      }
      if (drag.current || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      e.preventDefault();
      e.stopPropagation();
      const id = handle.closest<HTMLElement>("[data-indicator]")?.dataset.indicator;
      if (id) move(handle, favorites.indexOf(id) + (e.key === "ArrowLeft" ? -1 : 1));
    },
  };
}

// A wheel/trackpad can scroll the row directly. Keep the same navigation
// available to mouse users when the system hides horizontal scrollbars.
function visibleStrategies(row: HTMLElement) {
  const cards = Array.from(row.children);
  const bounds = row.getBoundingClientRect();
  const first = cards.findIndex(card => card.getBoundingClientRect().left >= bounds.left - 1);
  const after = cards.findIndex(card => card.getBoundingClientRect().right > bounds.right + 1);
  const start = first < 0 ? cards.length : first + 1;
  return { first: start, last: after < 0 ? cards.length : Math.max(start, after) };
}

export function StrategyStrip({ count, children }: { count: number; children: ReactNode }) {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const [range, setRange] = useState({ first: 1, last: count });

  useLayoutEffect(() => {
    if (!row) return;
    const forget = rememberScroll(row, "strategies");
    const measure = () => {
      const { first: start, last: end } = visibleStrategies(row);
      setRange(prev => prev.first === start && prev.last === end ? prev : { first: start, last: end });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    for (const card of row.children) observer.observe(card);
    row.addEventListener("scroll", measure);
    return () => { forget(); row.removeEventListener("scroll", measure); observer.disconnect(); };
  }, [count, row]);

  const page = (direction: number) => {
    if (!row) return;
    // Multiple clicks may arrive before the previous scroll event is delivered.
    const { first, last } = visibleStrategies(row);
    const size = last - first + 1;
    const index = Math.min(count - 1, Math.max(0, first - 1 + direction * size));
    const target = row.children[index].getBoundingClientRect();
    row.scrollBy({ left: target.left - row.getBoundingClientRect().left - 10 });
  };

  return (
    <IndicatorSection label="Strategies" actions={
      <div className="tm-indicator-scroll">
        <span>{range.first}–{range.last} of {count}</span>
        <button type="button" aria-label="Previous strategies" disabled={range.first === 1} onClick={() => page(-1)}>
          <ChevronLeft size={14} />
        </button>
        <button type="button" aria-label="Next strategies" disabled={range.last === count} onClick={() => page(1)}>
          <ChevronRight size={14} />
        </button>
      </div>
    }>
      <div className="tm-indicator-strip tm-strategies-strip" ref={setRow} tabIndex={0} role="group"
        aria-label="Strategy stacks">{children}</div>
    </IndicatorSection>
  );
}

export function IndicatorFavorites({ groups, favorites, onToggle, onReorder, children }: Selection & {
  groups: Group[]; onReorder: (next: string[]) => void; children: ReactNode;
}) {
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  const reorder = useFavoriteReorder(favorites, onReorder);
  const [overflow, setOverflow] = useState(false);
  const previousCount = useRef(favorites.length);
  const hasFavorites = favorites.length > 0;

  useLayoutEffect(() => {
    if (strip && hasFavorites) return rememberScroll(strip, "favorites");
  }, [hasFavorites, strip]);

  useLayoutEffect(() => {
    const el = strip;
    if (!el) return;
    const measure = () => setOverflow(el.scrollWidth > el.clientWidth + 1);
    measure();
    if (favorites.length > previousCount.current) el.scrollLeft = el.scrollWidth;
    previousCount.current = favorites.length;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [favorites, strip]);

  return (
    <IndicatorSection label="Favorites" style={{ marginBottom: 10 }} actions={<>
      <FavoritePicker groups={groups} favorites={favorites} onToggle={onToggle} />
      {favorites.length === 0 && <span>Star an indicator to keep a copy here.</span>}
      {favorites.length > 1 && <span>Drag the handles to reorder.</span>}
      {overflow && <div className="tm-indicator-scroll">
        <button type="button" aria-label="Previous favorites" onClick={() => strip?.scrollBy({ left: -strip.clientWidth * 0.8 })}>
          <ChevronLeft size={14} />
        </button>
        <button type="button" aria-label="Next favorites" onClick={() => strip?.scrollBy({ left: strip.clientWidth * 0.8 })}>
          <ChevronRight size={14} />
        </button>
      </div>}
    </>}>
      <div className="tm-indicator-strip tm-favorites-strip" ref={setStrip} {...reorder}>{children}</div>
    </IndicatorSection>
  );
}
