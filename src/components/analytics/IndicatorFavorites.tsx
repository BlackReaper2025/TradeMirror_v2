import { rememberScroll } from "../../lib/workspace";
import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Plus, Search, Star } from "lucide-react";
import "./IndicatorFavorites.css";

type Indicator = { id: string; label: string };
type Selection = { favorites: string[]; onToggle: (id: string) => void };
type Group = { label: string; indicators: Indicator[] };

export function IndicatorSection({ label, style, actions, children }: {
  label: string; style?: CSSProperties; actions?: ReactNode; children: ReactNode;
}) {
  return (
    <section className="tm-indicator-section" aria-label={label} style={style}>
      <header>
        <h3>{label}</h3>
        {actions}
      </header>
      {children}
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
  const strip = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ first: 1, last: count });

  useLayoutEffect(() => {
    const row = strip.current!;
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
  }, [count]);

  const page = (direction: number) => {
    const row = strip.current!;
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
      <div className="tm-indicator-strip tm-strategies-strip" ref={strip} tabIndex={0} role="group"
        aria-label="Strategy stacks">{children}</div>
    </IndicatorSection>
  );
}

export function IndicatorFavorites({ groups, favorites, onToggle, onReorder, children }: Selection & {
  groups: Group[]; onReorder: (next: string[]) => void; children: ReactNode;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const reorder = useFavoriteReorder(favorites, onReorder);
  const [overflow, setOverflow] = useState(false);
  const previousCount = useRef(favorites.length);
  const hasFavorites = favorites.length > 0;

  useLayoutEffect(() => {
    if (strip.current && hasFavorites) return rememberScroll(strip.current, "favorites");
  }, [hasFavorites]);

  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    const measure = () => setOverflow(el.scrollWidth > el.clientWidth + 1);
    measure();
    if (favorites.length > previousCount.current) el.scrollLeft = el.scrollWidth;
    previousCount.current = favorites.length;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [favorites]);

  return (
    <IndicatorSection label="Favorites" style={{ marginBottom: 10 }} actions={<>
      <FavoritePicker groups={groups} favorites={favorites} onToggle={onToggle} />
      {favorites.length === 0 && <span>Star an indicator to keep a copy here.</span>}
      {favorites.length > 1 && <span>Drag the handles to reorder.</span>}
      {overflow && <div className="tm-indicator-scroll">
        <button type="button" aria-label="Previous favorites" onClick={() => strip.current?.scrollBy({ left: -strip.current.clientWidth * 0.8 })}>
          <ChevronLeft size={14} />
        </button>
        <button type="button" aria-label="Next favorites" onClick={() => strip.current?.scrollBy({ left: strip.current.clientWidth * 0.8 })}>
          <ChevronRight size={14} />
        </button>
      </div>}
    </>}>
      <div className="tm-indicator-strip tm-favorites-strip" ref={strip} {...reorder}>{children}</div>
    </IndicatorSection>
  );
}
