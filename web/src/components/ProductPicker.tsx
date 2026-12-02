import { useEffect, useId, useRef, useState } from 'react';
import { get } from '../api';
import { money } from '../hooks';
import type { Item } from '../types';

/** Pick a catalogue product: suggested matches first, then search. Only real catalogue items can be chosen. */
export function ProductPicker({
  current,
  suggestions,
  disabled,
  onPick,
}: {
  current: Item | null;
  suggestions: Item[];
  disabled?: boolean;
  onPick: (sku: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Item[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || q.trim().length < 2) {
      setResults([]);
      return;
    }
    let live = true;
    const t = window.setTimeout(() => {
      get<{ items: Item[] }>(`/catalogue?q=${encodeURIComponent(q)}`)
        .then((r) => live && setResults(r.items))
        .catch(() => live && setResults([]));
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [q, open]);

  const choose = (sku: string) => {
    setOpen(false);
    setQ('');
    onPick(sku);
  };

  const options = q.trim().length >= 2 ? results : suggestions;

  return (
    <div className="picker">
      {current ? (
        <div className="picked">
          <span className="sku">{current.sku}</span> {current.name}
        </div>
      ) : (
        <div className="picked missing">No product chosen</div>
      )}
      {!disabled && !open && (
        <button className="link small" onClick={() => setOpen(true)}>
          {current ? 'Change' : 'Choose product'}
        </button>
      )}
      {open && (
        <div className="picker-pop" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
          <input
            ref={inputRef}
            type="search"
            placeholder="Search SKU or name"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search the catalogue"
            aria-controls={listId}
          />
          {q.trim().length < 2 && suggestions.length > 0 && <p className="muted small">Closest matches</p>}
          <ul id={listId} className="picker-list">
            {options.map((i) => (
              <li key={i.sku}>
                <button onClick={() => choose(i.sku)}>
                  <span className="sku">{i.sku}</span> {i.name}
                  <span className="muted small"> · per {i.unit} · {money(i.price_cents)}</span>
                </button>
              </li>
            ))}
            {q.trim().length >= 2 && results.length === 0 && <li className="muted small">No products found</li>}
          </ul>
          <button className="link small" onClick={() => setOpen(false)}>Cancel</button>
        </div>
      )}
    </div>
  );
}
