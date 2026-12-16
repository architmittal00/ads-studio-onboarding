import Link from "next/link";
import { useRouter } from "next/router";
import { signOut, useSession } from "next-auth/react";
import { useEffect, useState } from "react";
import styles from "@/styles/Home.module.css";
import { getSidebarCollapsed, setSidebarCollapsed, setThemePreference } from "@/lib/clientStorage";
import { track } from "@/lib/analytics";
import { useIsMobile } from "@/lib/useIsMobile";
import { useChatRuns } from "./chat/ChatRuns";
import FastrrSentinelLogo from "./FastrrSentinelLogo";
import { clearPerUserBrowserData } from "@/lib/sessionExpiry";
import { mobileNavFor } from "./MobileTabBar";
import {
  FileTextIcon,
  TargetIcon,
  DatabaseIcon,
  ListIcon,
  ChartIcon,
  PanelIcon,
  LogoutIcon,
  SunIcon,
  MoonIcon,
  HistoryIcon,
  RocketIcon,
  HandshakeIcon,
  CopyIcon,
  TagIcon,
  PlayIcon,
  RulesIcon,
  EyeIcon,
  PixelIcon,
  SlidersIcon,
  CalendarIcon,
  ClipboardCheckIcon,
  UploadCloudIcon,
  ChatIcon,
  FilterIcon,
} from "./icons";

const LINKS = [
  { href: "/chat", label: "Ask Sentinel", icon: ChatIcon },
  { href: "/report", label: "Audit Report", icon: FileTextIcon },
  { href: "/explore", label: "Custom Views", icon: ChartIcon },
  { href: "/recommendations", label: "Recommendations", icon: RulesIcon },
  { href: "/custom-rules", label: "Custom Rules", icon: SlidersIcon },
  { href: "/monitor", label: "Monitor", icon: EyeIcon },
  { href: "/recent-changes", label: "Recent Changes", icon: HistoryIcon },
  { href: "/copy-ads", label: "Copy Ads", icon: CopyIcon },
  { href: "/partnership-ads", label: "Partnership Ads", icon: HandshakeIcon },
  { href: "/media-plan", label: "Media Plan", icon: CalendarIcon },
  { href: "/media-plan-new", label: "Media Plan (new)", icon: CalendarIcon },
  { href: "/catalog-ads", label: "Catalog Ads", icon: TagIcon },
  { href: "/audience-builder", label: "Audience Builder", icon: FilterIcon },
  { href: "/launch", label: "Launch Campaign", icon: RocketIcon },
  { href: "/launch-ad", label: "Launch Ad", icon: PlayIcon },
  { href: "/bulk-launch-ads", label: "Bulk Launch Ads", icon: UploadCloudIcon },
  { href: "/pixel", label: "Check your pixel", icon: PixelIcon },
  { href: "/strategy", label: "Quick Launch", icon: TargetIcon },
  { href: "/assessments", label: "Assessments", icon: ClipboardCheckIcon },
  { href: "/dashboard", label: "Your Accounts", icon: DatabaseIcon },
  { href: "/logs", label: "API Logs", icon: ListIcon },
];

// Icon-rail sidebar, matching the slim collapsible pattern used across the
// team's other internal tools — icon-only by default, expandable to show
// labels too. The collapsed/expanded choice is a per-device preference
// (localStorage, like the rest of this app's client-side settings), not
// re-asked every visit.
export default function Sidebar() {
  const router = useRouter();
  const { data: session } = useSession();
  const [collapsed, setCollapsed] = useState(true);
  const [hovering, setHovering] = useState(false);
  const [isDark, setIsDark] = useState(false);
  const isMobile = useIsMobile();
  const { activeCount: chatRunning, unread: chatUnread } = useChatRuns();

  useEffect(() => {
    const saved = getSidebarCollapsed();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of a per-device localStorage preference on mount, not derivable from props/state
    if (saved != null) setCollapsed(saved);
    // Reflects whichever theme pages/_document.js's bootstrap script (or, with
    // no stored preference, the OS) already applied to <html> before this
    // mounted — not derived from props/state, so this can't just be computed
    // inline during render.
    setIsDark(document.documentElement.getAttribute("data-theme") === "dark");
  }, []);

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      setSidebarCollapsed(next);
      return next;
    });
  }

  function toggleTheme() {
    track("theme_toggled", { to: isDark ? "light" : "dark" });
    setIsDark((prev) => {
      const next = !prev;
      setThemePreference(next ? "dark" : "light");
      if (next) {
        document.documentElement.setAttribute("data-theme", "dark");
      } else {
        document.documentElement.removeAttribute("data-theme");
      }
      return next;
    });
  }

  function handleSignOut() {
    track("signed_out");
    // Forgets this person's cached account data, saved Recommendations data and Custom Views tabs in this browser, so the
    // next sign-in (theirs or someone else's) starts clean (lib/sessionExpiry.js has the why).
    clearPerUserBrowserData();
    signOut({ callbackUrl: "/" });
  }

  // Persisted preference stays collapsed; hovering just temporarily reveals
  // labels without writing to localStorage, so the rail snaps back once the
  // pointer leaves.
  const expanded = !collapsed || hovering;

  const name = session?.user?.name || "";
  const initials = name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("") || "?";

  if (isMobile) {
    // Phone layout: a slim top bar (screen title, theme, sign out) instead of
    // the rail; navigation between screens is the bottom tab bar.
    return (
      <nav className={styles.mobileTopBar}>
        <FastrrSentinelLogo width={28} markOnly />
        <span className={styles.mobileTopBarTitle}>{mobileNavFor(router.pathname)?.title || "Ads Dashboard"}</span>
        <button
          type="button"
          className={styles.appSidebarIconBtn}
          onClick={toggleTheme}
          title={isDark ? "Switch to light theme" : "Switch to dark theme"}
        >
          {isDark ? <SunIcon size={16} /> : <MoonIcon size={16} />}
        </button>
        <button type="button" className={styles.appSidebarIconBtn} onClick={handleSignOut} title="Sign out">
          <LogoutIcon size={16} />
        </button>
      </nav>
    );
  }

  return (
    <nav
      className={expanded ? styles.appSidebar : `${styles.appSidebar} ${styles.appSidebarCollapsed}`}
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
    >
      <div className={styles.appSidebarHeader}>
        <FastrrSentinelLogo width={expanded ? 78 : 26} markOnly={!expanded} />
      </div>

      <button
        type="button"
        className={styles.appSidebarIconBtn}
        onClick={toggleCollapsed}
        title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      >
        <PanelIcon size={17} />
      </button>

      <div className={styles.appNavList}>
        {LINKS.map((link) => {
          const active = router.pathname === link.href;
          const Icon = link.icon;
          return (
            <Link
              key={link.href}
              href={link.href}
              title={expanded ? undefined : link.label}
              data-track="nav_clicked"
              data-track-item={link.label}
              data-track-surface="sidebar"
              className={active ? `${styles.appNavLink} ${styles.appNavLinkActive}` : styles.appNavLink}
            >
              <Icon size={17} />
              {expanded && <span>{link.label}</span>}
              {link.href === "/chat" && chatRunning > 0 && <i className={expanded ? styles.navSpin : `${styles.navSpin} ${styles.navBadge}`} title="Ask Sentinel is working on an answer" />}
              {link.href === "/chat" && chatRunning === 0 && chatUnread.size > 0 && <i className={expanded ? styles.navDot : `${styles.navDot} ${styles.navBadge}`} title="An answer is ready" />}
            </Link>
          );
        })}
      </div>

      <div className={styles.appSidebarFooter}>
        <div className={styles.appAvatar} title={name || "Account"}>
          {session?.user?.image ? (
            // eslint-disable-next-line @next/next/no-img-element -- external Facebook CDN avatar; not worth Next/Image config for one small circular thumbnail
            <img src={session.user.image} alt="" className={styles.appAvatarImg} />
          ) : (
            initials
          )}
        </div>
        {expanded && <span className={styles.appSidebarUserName}>{name || "Account"}</span>}
        <button
          type="button"
          className={styles.appSidebarIconBtn}
          onClick={toggleTheme}
          title={isDark ? "Switch to light theme" : "Switch to dark theme"}
        >
          {isDark ? <SunIcon size={16} /> : <MoonIcon size={16} />}
        </button>
        <button
          type="button"
          className={styles.appSidebarIconBtn}
          onClick={handleSignOut}
          title="Sign out"
        >
          <LogoutIcon size={16} />
        </button>
      </div>
    </nav>
  );
}
