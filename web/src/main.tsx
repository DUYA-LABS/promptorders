import { StrictMode, useCallback, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { api, get } from './api';
import { Link, Router, match, navigate, useLocation } from './router';
import type { User } from './types';
import { SessionContext } from './session';
import { Setup, Login } from './pages/Auth';
import { Inbox } from './pages/Inbox';
import { Review } from './pages/Review';
import { Catalogue } from './pages/Catalogue';
import { Customers } from './pages/Customers';
import { Settings } from './pages/Settings';
import './styles.css';


function App() {
  const [user, setUser] = useState<User | null>(null);
  const [phase, setPhase] = useState<'loading' | 'setup' | 'login' | 'ready'>('loading');
  const { path } = useLocation();

  const refresh = useCallback(async () => {
    try {
      const status = await get<{ needsOwner: boolean }>('/setup/status');
      if (status.needsOwner) {
        setUser(null);
        setPhase('setup');
        return;
      }
      setUser(await get<User>('/me'));
      setPhase('ready');
    } catch {
      setUser(null);
      setPhase('login');
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onSignedOut = () => {
      setUser(null);
      setPhase('login');
    };
    window.addEventListener('po:signed-out', onSignedOut);
    return () => window.removeEventListener('po:signed-out', onSignedOut);
  }, [refresh]);

  if (phase === 'loading') return <div className="boot" aria-busy="true" />;
  if (phase === 'setup') return <Setup onDone={refresh} />;
  if (phase === 'login' || !user) return <Login onDone={refresh} />;

  let page: ReactNode;
  let params: Record<string, string> | null;
  if ((params = match('/orders/:id', path))) page = <Review key={params.id} id={Number(params.id)} />;
  else if (path === '/catalogue') page = <Catalogue />;
  else if (path === '/customers') page = <Customers />;
  else if (path === '/settings') page = <Settings />;
  else page = <Inbox />;

  return (
    <SessionContext.Provider value={{ user, refresh }}>
      <Shell user={user}>{page}</Shell>
    </SessionContext.Provider>
  );
}

const NAV = [
  { href: '/', label: 'Orders', active: (p: string) => p === '/' || p.startsWith('/orders') },
  { href: '/catalogue', label: 'Catalogue', active: (p: string) => p === '/catalogue' },
  { href: '/customers', label: 'Customers', active: (p: string) => p === '/customers' },
  { href: '/settings', label: 'Settings', active: (p: string) => p === '/settings' },
];

function Shell({ user, children }: { user: User; children: ReactNode }) {
  const { path } = useLocation();
  const signOut = async () => {
    await api('POST', '/logout').catch(() => {});
    window.dispatchEvent(new Event('po:signed-out'));
    navigate('/', { replace: true });
  };
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <Link href="/" className="brand" aria-label="PromptOrders home">
          <img src="/favicon.svg" alt="" width={24} height={24} />
          <span>PromptOrders</span>
        </Link>
        <nav aria-label="Main">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} aria-current={n.active(path) ? 'page' : undefined}>
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="who">
          <span title={user.email}>{user.name}</span>
          <button className="link" onClick={signOut}>Sign out</button>
        </div>
      </header>
      <main id="main">{children}</main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Router>
      <App />
    </Router>
  </StrictMode>,
);
