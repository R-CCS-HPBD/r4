import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { menuMove, menuPosition, topbarLayout, type MenuAnchor, type TopBarActionSpec, type TopBarLayout } from '@/lib/topbar-layout';

/** The view's size drives the top bar (the webview is its own viewport, so
 * the side bar and a chat tab each measure themselves). */
export function useTopBarLayout(): TopBarLayout {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useLayoutEffect(() => {
    const onResize = (): void => setSize({ width: window.innerWidth, height: window.innerHeight });
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return topbarLayout(size.width, size.height);
}

/** A secondary action on the bar: its text is visible, the glyph is décor. */
export function TopBarActionButton({ spec, onRun }: { spec: TopBarActionSpec; onRun: () => void }): ReactElement {
  return (
    <button type="button" className="r4-btn r4-topbar-action" data-action={spec.id} title={spec.name} aria-label={spec.name} onClick={onRun}>
      {spec.glyph ? <span aria-hidden="true">{spec.glyph}</span> : null}
      <span>{spec.label}</span>
    </button>
  );
}

interface MenuProps {
  actions: TopBarActionSpec[];
  onRun: (spec: TopBarActionSpec) => void;
  onClose: (refocus: boolean) => void;
  /** The button's box: the bar clips its own overflow, so the menu is fixed
   * and placed from this (inside the view, see `menuPosition`). */
  anchor: MenuAnchor;
}

/** Width assumed until the menu has been measured (its CSS min-width). */
const MENU_MIN_WIDTH = 150;

function MoreMenu({ actions, onRun, onClose, anchor }: MenuProps): ReactElement {
  const items = useRef<Array<HTMLButtonElement | null>>([]);
  const menu = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(() => menuPosition(anchor, MENU_MIN_WIDTH, window.innerWidth, window.innerHeight));
  // Placed from its real width before the first paint.
  useLayoutEffect(() => {
    setAt(menuPosition(anchor, menu.current?.offsetWidth ?? MENU_MIN_WIDTH, window.innerWidth, window.innerHeight));
  }, [anchor]);
  useEffect(() => {
    items.current[0]?.focus();
  }, []);

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    const next = menuMove(event.key, index, actions.length);
    if (next === null) return;
    event.preventDefault();
    items.current[next]?.focus();
  };

  return (
    <div ref={menu} className="r4-topbar-menu" role="menu" aria-label="More actions" style={at}>
      {actions.map((spec, index) => (
        <button
          key={spec.id}
          ref={(node) => {
            items.current[index] = node;
          }}
          type="button"
          role="menuitem"
          className="r4-topbar-menuitem"
          data-action={spec.id}
          title={spec.name}
          onKeyDown={(event) => onKey(event, index)}
          onClick={() => onRun(spec)}
        >
          {spec.label}
        </button>
      ))}
    </div>
  );
}

/** "More": the secondary actions when the bar is too narrow to show them. */
interface MoreProps {
  actions: TopBarActionSpec[];
  /** Show the word "More" beside the sign (false below the default side-bar
   * width: the sign alone, still named for assistive technology). */
  word: boolean;
  onRun: (spec: TopBarActionSpec) => void;
}

export default function TopBarMore({ actions, word, onRun }: MoreProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<MenuAnchor>({ left: 0, right: 0, bottom: 0 });
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // The button says what it holds, also when it shows its sign only.
  const names = actions.map((spec) => spec.label).join(', ');

  // A click or focus anywhere else closes the menu.
  useEffect(() => {
    if (!open) return undefined;
    const onOutside = (event: Event): void => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('focusin', onOutside);
    window.addEventListener('blur', onOutside);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('focusin', onOutside);
      window.removeEventListener('blur', onOutside);
    };
  }, [open]);

  const toggle = (): void => {
    const rect = button.current?.getBoundingClientRect();
    if (rect) setAnchor({ left: rect.left, right: rect.right, bottom: rect.bottom });
    setOpen((was) => !was);
  };

  const close = (refocus: boolean): void => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  return (
    <span className="r4-topbar-more" ref={root}>
      <button
        ref={button}
        type="button"
        className="r4-btn r4-topbar-more-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More actions: ${names}`}
        title={`More: ${names}`}
        onClick={toggle}
      >
        <span aria-hidden="true">⋯</span>
        {word ? <span>More</span> : null}
      </button>
      {open ? (
        <MoreMenu
          actions={actions}
          anchor={anchor}
          onClose={close}
          onRun={(spec) => {
            close(false);
            onRun(spec);
          }}
        />
      ) : null}
    </span>
  );
}
