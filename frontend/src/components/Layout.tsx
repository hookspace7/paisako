import { Suspense, type ReactNode } from "react";
import { Outlet, Link, NavLink, useLocation } from "react-router-dom";
import { ArrowRight, BadgeCheck, LogIn, LogOut, PlugZap, Trophy } from "lucide-react";
import { logout } from "../api/auth";
import IndexTicker from "./IndexTicker";
import BrandLogo from "./BrandLogo";
import { Avatar, Badge, Skeleton } from "./ui";
import { useAuth } from "../hooks/useAuth";
import { activeNavItem, homeForRole, isHostRole, navForRole } from "../roles";
import { FollowerNotificationBell } from "../hooks/useFollowerDesk";

function greeting() {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

export default function Layout() {
  const location = useLocation();
  const { user, isAuthenticated } = useAuth();
  const role = user?.role;
  const host = isHostRole(role);
  const copyMode = isAuthenticated && !host && user?.trading_mode === "COPY";
  const brokerLinked = Boolean(user?.broker_linked || user?.broker);
  const navItems = navForRole(role, isAuthenticated, user?.trading_mode);
  const active = activeNavItem(navItems, location.pathname);
  const terminal = host && location.pathname === "/markets";
  const firstName = user?.user_name?.split(/[\s@._]/)[0];
  const title = active?.to === "/dashboard" && copyMode && firstName ? `${greeting()}, ${firstName}` : active?.label ?? "PaisaKo";

  const handleLogout = async () => {
    await logout();
    window.location.href = "/";
  };

  return (
    <div className={`min-h-screen ${terminal ? "bg-term-bg" : ""} text-ink`}>
      <div className={`flex gap-6 ${terminal ? "p-0" : "p-0 lg:p-5"}`}>
        {!terminal && (
          <aside className="sticky top-5 z-30 hidden h-[calc(100vh-40px)] w-60 shrink-0 flex-col overflow-y-auto rounded-[28px] border border-white bg-white/85 p-4 shadow-card ring-1 ring-line/50 backdrop-blur-xl lg:flex">
            <Link to={isAuthenticated ? homeForRole(role) : "/discover"} className="mb-5 ml-1">
              <BrandLogo />
            </Link>

            {isAuthenticated ? (
              <div className="relative overflow-hidden rounded-[22px] bg-hero p-4 text-center">
                <span className="pointer-events-none absolute -right-6 -top-8 h-24 w-24 rounded-full bg-white/50 blur-2xl" aria-hidden />
                <Avatar name={user?.user_name || "PaisaKo user"} size="lg" className="mx-auto ring-4 ring-white" />
                <p className="mt-2 truncate text-sm font-semibold text-ink">{user?.user_name}</p>
                <p className="mt-0.5 text-xs capitalize text-ink-muted">{host ? "Host" : "Subscriber"}</p>
                <p className={`mt-2 inline-flex items-center gap-1 text-xs font-medium ${brokerLinked ? "text-brand" : "text-warn"}`}>
                  {brokerLinked ? <BadgeCheck size={13} /> : <PlugZap size={13} />}
                  {brokerLinked ? `${user?.broker || "Broker"} connected` : "Broker not linked"}
                </p>
              </div>
            ) : (
              <div className="rounded-[22px] bg-hero p-4">
                <p className="text-sm font-semibold text-ink">Browse first</p>
                <p className="mt-1 text-xs leading-5 text-ink-muted">Explore traders and practise with paper copies before you sign in.</p>
              </div>
            )}

            <nav className="mt-5 space-y-1" aria-label="Main">
              {navItems.map((item) => {
                const isActive = item === active;
                const Icon = item.icon;
                return (
                  <Link key={item.to} to={item.to} aria-current={isActive ? "page" : undefined}
                    className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors ${
                      isActive ? "bg-brand text-white shadow-brand" : "text-ink-muted hover:bg-canvas hover:text-ink"
                    }`}>
                    <Icon size={17} strokeWidth={1.8} />
                    {item.label}
                  </Link>
                );
              })}
            </nav>

            <div className="mt-auto pt-6">
              {!isAuthenticated ? (
                <SidebarCta to="/dashboard" eyebrow="Ready to start?" label="Sign in" icon={<LogIn size={15} />} />
              ) : host ? (
                <SidebarCta to="/dashboard#host-records" eyebrow="Grow your following" label="Your trading record" icon={<Trophy size={15} />} />
              ) : !brokerLinked ? (
                <SidebarCta to="/account#account-brokers" eyebrow="Ready for real trades?" label="Connect Delta" icon={<PlugZap size={15} />} />
              ) : (
                <SidebarCta to="/discover" eyebrow="Find your next trader" label="Explore traders" icon={<ArrowRight size={15} />} />
              )}
            </div>
          </aside>
        )}

        <div className="min-w-0 flex-1">
          <div className={`sticky top-0 z-40 flex items-center justify-between gap-3 border-b px-4 py-3 lg:hidden ${terminal ? "hidden" : "border-line/70 bg-panel/95 backdrop-blur"}`}>
            <Link to={isAuthenticated ? homeForRole(role) : "/discover"}><BrandLogo size="sm" /></Link>
            {copyMode && <FollowerNotificationBell />}
          </div>

          <nav aria-label="Main" className={`flex items-center gap-1.5 overflow-x-auto px-4 ${terminal ? "h-[52px] border-b border-term-line bg-term-panel" : "border-b border-line/70 bg-panel py-2 lg:hidden"}`}>
            {terminal && <Link to="/dashboard" className="mr-4 shrink-0"><BrandLogo size="sm" tone="light" /></Link>}
            {navItems.map((item) => {
              const isActive = item === active;
              return (
                <Link key={item.to} to={item.to} aria-current={isActive ? "page" : undefined}
                  className={`whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium ${
                    terminal ? isActive ? "bg-brand/15 text-[#7FB0FF]" : "text-term-muted hover:bg-term-hover hover:text-term-text" : isActive ? "bg-brand text-white" : "bg-canvas text-ink-muted"
                  }`}>
                  {item.label}
                </Link>
              );
            })}
            {terminal && (
              <div className="ml-auto flex shrink-0 items-center gap-2 pl-4">
                <span className="hidden text-xs text-term-muted md:inline">{user?.user_name}</span>
                <button type="button" onClick={handleLogout} aria-label="Sign out" title="Sign out"
                  className="grid h-8 w-8 place-items-center rounded-lg text-term-muted hover:bg-term-hover hover:text-term-text">
                  <LogOut size={16} />
                </button>
              </div>
            )}
          </nav>

          {!terminal && (
            <header className="px-4 pt-5 lg:px-0 lg:pt-1">
              <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                <h1 className="text-2xl font-semibold tracking-tight text-ink lg:text-[28px]">{title}</h1>
                {isAuthenticated && (
                  <div className="hidden min-w-0 flex-1 xl:block"><IndexTicker /></div>
                )}
                <div className="ml-auto flex items-center gap-2">
                  {isAuthenticated && !brokerLinked && <span className="hidden sm:inline"><Badge tone="warn" dot>Broker not linked</Badge></span>}
                  {copyMode && <span className="hidden lg:inline"><FollowerNotificationBell /></span>}
                  {isAuthenticated ? (
                    <>
                      <Avatar name={user?.user_name || "PaisaKo user"} size="sm" className="lg:hidden" />
                      <button type="button" onClick={handleLogout} aria-label="Sign out" title="Sign out"
                        className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-muted hover:bg-panel hover:text-ink">
                        <LogOut size={17} />
                      </button>
                    </>
                  ) : (
                    <Link to="/dashboard" className="inline-flex h-9 items-center rounded-lg bg-brand px-4 text-sm font-medium text-white shadow-brand hover:bg-brand-strong">
                      Sign in
                    </Link>
                  )}
                </div>
              </div>
              {active?.tabs && (
                <nav aria-label={`${active.label} sections`} className="mt-4 flex gap-1 border-b border-line">
                  {active.tabs.map((tab) => (
                    <NavLink key={tab.to} to={tab.to} end
                      className={({ isActive }) => `-mb-px border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
                        isActive ? "border-brand text-ink" : "border-transparent text-ink-muted hover:text-ink"
                      }`}>
                      {tab.label}
                    </NavLink>
                  ))}
                </nav>
              )}
            </header>
          )}

          <main className={terminal ? "paisako-terminal-main p-2 sm:p-3" : "px-4 py-5 lg:px-0 lg:pb-0"}>
            <Suspense fallback={<PageSkeleton />}>
              <Outlet />
            </Suspense>
          </main>
        </div>
      </div>
    </div>
  );
}

function PageSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true">
      <Skeleton className="h-28 w-full rounded-2xl" />
      <div className="grid gap-4 md:grid-cols-3">
        <Skeleton className="h-40 rounded-2xl" /><Skeleton className="h-40 rounded-2xl" /><Skeleton className="h-40 rounded-2xl" />
      </div>
    </div>
  );
}

function SidebarCta({ to, eyebrow, label, icon }: { to: string; eyebrow: string; label: string; icon: ReactNode }) {
  return (
    <Link to={to} className="flex items-center justify-between rounded-[20px] border border-white bg-tint-amber p-3 shadow-card ring-1 ring-line/50 transition hover:-translate-y-0.5 hover:shadow-lift">
      <span className="min-w-0">
        <span className="block text-[10px] font-semibold uppercase tracking-wider text-ink-subtle">{eyebrow}</span>
        <span className="block truncate text-sm font-semibold text-ink">{label}</span>
      </span>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#FCD86B] to-[#E9A93A] text-white shadow-sm">{icon}</span>
    </Link>
  );
}
