import { useEffect, useRef, useState } from 'react';
import { Bell as BellIcon } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { api, type Notification } from './api';
import { formatTime } from './ui';

/** The bell: what needs this person, newest first. Opening an item goes to its file and marks it read. */
export function Bell({ unread, onChange }: { unread: number; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Notification[] | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) return;
    void api<{ items: Notification[] }>('/notifications').then((data) => setItems(data.items)).catch(() => setItems([]));
    const away = (event: MouseEvent) => { if (box.current && !box.current.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', escape); };
  }, [open]);

  const read = async (ids?: string[]) => {
    await api('/notifications/read', { body: ids ? { ids } : {} }).catch(() => undefined);
    setItems((list) => list?.map((item) => (!ids || ids.includes(item.id) ? { ...item, read: true } : item)) ?? null);
    onChange();
  };
  const go = (item: Notification) => {
    if (!item.read) void read([item.id]);
    setOpen(false);
    if (item.link) navigate(item.link);
  };

  return (
    <div className="relative" ref={box}>
      <button type="button" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} aria-expanded={open} onClick={() => setOpen(!open)}
        className="relative grid size-11 place-items-center rounded-md hover:bg-fg hover:text-canvas">
        <BellIcon className="size-5" aria-hidden="true" />
        {unread > 0 && <span className="tabular absolute right-1 top-1 min-w-[1.15rem] rounded-full bg-fg px-1 text-center text-[0.7rem] font-bold leading-[1.15rem] text-canvas">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div role="dialog" aria-label="Notifications" className="absolute right-0 top-12 z-50 w-[22rem] lg:left-0 lg:right-auto max-w-[calc(100vw-2rem)] rounded-md border border-line bg-surface text-fg shadow-lg">
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <span className="text-small font-semibold">Notifications</span>
            {items?.some((item) => !item.read) && <button type="button" className="text-caption font-semibold underline" onClick={() => void read()}>Mark all read</button>}
          </div>
          <ul className="max-h-[26rem] overflow-y-auto">
            {!items ? <li className="px-4 py-6 text-center text-small text-muted">Loading…</li> : !items.length ? (
              <li className="px-4 py-8 text-center text-small text-muted">Nothing yet. Files given to you, mentions, tasks, deadlines and approvals appear here.</li>
            ) : items.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => go(item)} className={cn('flex w-full gap-2.5 border-b border-line px-4 py-3 text-left last:border-0 hover:bg-sunken', !item.read && 'bg-sunken/60')}>
                  <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', item.read ? 'bg-transparent' : 'bg-fg')} aria-hidden="true" />
                  <span className="min-w-0">
                    <span className={cn('block text-small', !item.read && 'font-semibold')}>{item.title}</span>
                    {item.body && <span className="line-clamp-2 block text-caption text-muted">{item.body}</span>}
                    <span className="block text-caption text-muted">{formatTime(item.at)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
