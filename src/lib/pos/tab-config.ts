import { Platform } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import {
  BarChart3,
  ChefHat,
  Receipt,
  Settings2,
  ShoppingCart,
  Boxes,
  Users,
  TrendingUp,
  GitBranch,
  BookOpen,
  Landmark,
  Truck,
} from 'lucide-react-native';

import type { PosSession, UserRole } from './session-context';

/** Deferred at the client's request. Keep its UI, services and data for later. */
export const FINANCE_MODULE_ENABLED: boolean = false;

export type TabConfig = {
  name: string;
  href: string;
  icon: LucideIcon;
  label: string;
};

// Task 346: a branch's requests to the Central Kitchen. Every branch login but the accountant and
// the brand owner, who answers requests from the kitchen's side.
const SUPPLY_TAB: TabConfig = { name: 'supply', href: '/(app)/supply', icon: Truck, label: 'Supply' };

// Cashier: POS-focused. The Menu (task 365) is the one management screen.
const CASHIER_TABS: TabConfig[] = [
  { name: 'index',    href: '/(app)/index',    icon: Receipt,   label: 'POS' },
  { name: 'orders',   href: '/(app)/orders',   icon: ShoppingCart, label: 'Orders' },
  { name: 'kitchen',  href: '/(app)/kitchen',  icon: ChefHat,   label: 'Kitchen' },
  SUPPLY_TAB,
  { name: 'menu',     href: '/(app)/menu',     icon: BookOpen,  label: 'Menu' },
  { name: 'settings', href: '/(app)/settings', icon: Settings2, label: 'Settings' },
];

// Manager: Branch-level operational view. POS + management for own branch.
const MANAGER_TABS: TabConfig[] = [
  { name: 'index',     href: '/(app)/index',     icon: Receipt,     label: 'POS' },
  { name: 'orders',    href: '/(app)/orders',    icon: ShoppingCart, label: 'Orders' },
  { name: 'kitchen',   href: '/(app)/kitchen',   icon: ChefHat,     label: 'Kitchen' },
  { name: 'inventory', href: '/(app)/inventory', icon: Boxes,       label: 'Inventory' },
  SUPPLY_TAB,
  { name: 'menu',      href: '/(app)/menu',      icon: BookOpen,    label: 'Menu' },
  { name: 'analytics', href: '/(app)/analytics', icon: BarChart3,   label: 'Reports' },
  { name: 'finance',   href: '/(app)/finance',   icon: Landmark,    label: 'Finance' },
  { name: 'settings',  href: '/(app)/settings',  icon: Settings2,   label: 'Settings' },
];

// Owner: Management dashboard. No POS — use a dedicated cashier account to bill.
const OWNER_TABS: TabConfig[] = [
  { name: 'orders',    href: '/(app)/orders',    icon: ShoppingCart, label: 'Orders' },
  { name: 'inventory', href: '/(app)/inventory', icon: Boxes,        label: 'Inventory' },
  { name: 'menu',      href: '/(app)/menu',      icon: BookOpen,     label: 'Menu' },
  { name: 'analytics', href: '/(app)/analytics', icon: TrendingUp,   label: 'Analytics' },
  { name: 'finance',   href: '/(app)/finance',   icon: Landmark,     label: 'Finance' },
  { name: 'staff',     href: '/(app)/staff',     icon: Users,        label: 'Staff' },
  { name: 'branches',  href: '/(app)/branches',  icon: GitBranch,    label: 'Branches' },
  { name: 'settings',  href: '/(app)/settings',  icon: Settings2,    label: 'Settings' },
];

// Admin: Similar to Owner but has POS option and no branches option
const ADMIN_TABS: TabConfig[] = [
  { name: 'index',     href: '/(app)/index',     icon: Receipt,      label: 'POS' },
  { name: 'orders',    href: '/(app)/orders',    icon: ShoppingCart, label: 'Orders' },
  { name: 'inventory', href: '/(app)/inventory', icon: Boxes,        label: 'Inventory' },
  SUPPLY_TAB,
  { name: 'menu',      href: '/(app)/menu',      icon: BookOpen,     label: 'Menu' },
  { name: 'analytics', href: '/(app)/analytics', icon: TrendingUp,   label: 'Analytics' },
  { name: 'finance',   href: '/(app)/finance',   icon: Landmark,     label: 'Finance' },
  { name: 'staff',     href: '/(app)/staff',     icon: Users,        label: 'Staff' },
  { name: 'settings',  href: '/(app)/settings',  icon: Settings2,    label: 'Settings' },
];

// Kitchen at a restaurant: the KOT display and printer settings only.
const KITCHEN_TABS: TabConfig[] = [
  { name: 'kitchen',  href: '/(app)/kitchen',  icon: ChefHat,   label: 'Kitchen' },
  SUPPLY_TAB,
  { name: 'settings', href: '/(app)/settings', icon: Settings2, label: 'Settings' },
];

// Task 370: a branch login that only asks the kitchen for supplies and checks what arrives. The same
// two tabs on every device; Settings is there to sign out and for the phone alerts.
const SUPPLY_ONLY_TABS: TabConfig[] = [
  SUPPLY_TAB,
  { name: 'settings', href: '/(app)/settings', icon: Settings2, label: 'Settings' },
];

// Kitchen at the Central Kitchen branch: its own screens live in
// src/app/central-kitchen and have none of these tabs.
export const KITCHEN_HOME = '/central-kitchen/home';

const CENTRAL_KITCHEN_BRANCH_TYPES: ReadonlySet<string> = new Set(['CENTRAL_KITCHEN', 'WAREHOUSE']);

type SessionShape = Pick<PosSession, 'role' | 'branchId' | 'accessibleBranches'>;

/**
 * True for the kitchen login whose own branch is the central kitchen (or a
 * warehouse). The same role at a restaurant is that restaurant's KOT screen.
 */
export function isCentralKitchenSession(session: SessionShape): boolean {
  if (session.role !== 'kitchen') return false;
  const own = session.accessibleBranches.find((b) => b.id === session.branchId);
  return own?.branch_type !== null && own?.branch_type !== undefined && CENTRAL_KITCHEN_BRANCH_TYPES.has(own.branch_type);
}

/** Where a sign-in lands: the Central Kitchen home for its login, else the role's default screen. */
export function getDefaultHrefForSession(session: SessionShape, isPhone = false): string {
  return isCentralKitchenSession(session) ? KITCHEN_HOME : getDefaultHrefForRole(session.role, isPhone);
}

// Accountant: records finance entries under the owner's rules. The same two
// tabs on every device, because the role exists for the ledger alone.
const ACCOUNTANT_TABS: TabConfig[] = [
  { name: 'finance',  href: '/(app)/finance',  icon: Landmark,  label: 'Finance' },
  { name: 'settings', href: '/(app)/settings', icon: Settings2, label: 'Settings' },
];

// The management layout. Every device that is not a till gets these: any
// phone-width window, and every native build whatever its screen size.
// POS and Orders are deliberately absent — see usesManagementTabs below.
export const MOBILE_TABS: TabConfig[] = [
  { name: 'analytics', href: '/(app)/analytics', icon: TrendingUp, label: 'Analytics' },
  { name: 'finance',   href: '/(app)/finance',   icon: Landmark,   label: 'Finance' },
  { name: 'inventory', href: '/(app)/inventory', icon: Boxes,      label: 'Inventory' },
  SUPPLY_TAB,
  { name: 'menu',      href: '/(app)/menu',      icon: BookOpen,   label: 'Menu' },
  { name: 'staff',     href: '/(app)/staff',     icon: Users,      label: 'Staff' },
  { name: 'branches',  href: '/(app)/branches',  icon: GitBranch,  label: 'Branches' },
  { name: 'settings',  href: '/(app)/settings',  icon: Settings2,  label: 'Settings' },
];

/**
 * Tabs on MOBILE_TABS that only owners and admins may open.
 *
 * The Staff and Branches screens already restrict editing to those two roles.
 * Their contents are still tenant administration — staff email addresses, branch
 * GSTIN and approval configuration — so a cashier or manager on a phone should
 * not reach them at all.
 */
const OWNER_ONLY_MOBILE_TABS: ReadonlySet<string> = new Set(['staff', 'branches']);

/**
 * Tabs on MOBILE_TABS that a cashier does not get.
 *
 * Finance shows the profit and loss, the cash book and the day close, and
 * lets its user record and void expenses. That is the manager's job and up;
 * a cashier works the till.
 */
const MANAGER_AND_ABOVE_MOBILE_TABS: ReadonlySet<string> = new Set(['finance']);

export const APP_TAB_ROUTE_NAMES = [
  'index',
  'orders',
  'kitchen',
  'inventory',
  'supply',
  'settings',
  'dashboard',
  'analytics',
  'finance',
  'staff',
  'branches',
  'billing',
  'menu',
  'more',
] as const;

export type AppTabRouteName = (typeof APP_TAB_ROUTE_NAMES)[number];

/**
 * True when a screen shows the management tabs rather than the till.
 *
 * Two cases lead here. A phone-width window, where the POS grid does not fit.
 * And any native build, because billing happens on a till running the web app
 * — the installed app is for running the business, not for taking payment.
 * An iPad is wide enough for the till layout but still must not offer it.
 */
export function usesManagementTabs(isPhone: boolean): boolean {
  return isPhone || Platform.OS !== 'web';
}

function getConfiguredTabsForRole(role: UserRole, isPhone: boolean): TabConfig[] {
  if (role === 'kitchen') return KITCHEN_TABS;
  if (role === 'supply') return SUPPLY_ONLY_TABS;
  if (usesManagementTabs(isPhone)) {
    if (role === 'accountant') return ACCOUNTANT_TABS;
    if (role === 'admin') return MOBILE_TABS;
    if (role === 'owner') return MOBILE_TABS.filter((tab) => tab.name !== 'supply');
    if (role === 'manager') return MOBILE_TABS.filter((tab) => !OWNER_ONLY_MOBILE_TABS.has(tab.name));
    return MOBILE_TABS.filter(
      (tab) => !OWNER_ONLY_MOBILE_TABS.has(tab.name) && !MANAGER_AND_ABOVE_MOBILE_TABS.has(tab.name),
    );
  }
  switch (role) {
    case 'cashier':
      return CASHIER_TABS;
    case 'manager':
      return MANAGER_TABS;
    case 'owner':
      return OWNER_TABS;
    case 'admin':
      return ADMIN_TABS;
    case 'accountant':
      return ACCOUNTANT_TABS;
    default:
      return CASHIER_TABS;
  }
}

export function getTabsForRole(role: UserRole, isPhone = false): TabConfig[] {
  return getConfiguredTabsForRole(role, isPhone).filter(tab => tab.name !== 'finance' || FINANCE_MODULE_ENABLED);
}

export function getDefaultScreenForRole(role: UserRole, isPhone = false): string {
  if (role === 'accountant' && !FINANCE_MODULE_ENABLED) return '/(app)/settings';
  if (role === 'kitchen') return '/(app)/kitchen';
  if (role === 'supply') return '/(app)/supply';
  if (usesManagementTabs(isPhone)) {
    if (role === 'accountant') return '/(app)/finance';
    return '/(app)/analytics'; // Analytics is flagship home for phone
  }
  switch (role) {
    case 'cashier':
      return '/(app)/index';
    case 'manager':
      return '/(app)/index';
    case 'owner':
      return '/(app)/orders';
    case 'admin':
      return '/(app)/index';
    case 'accountant':
      return '/(app)/finance';
    default:
      return '/(app)/index';
  }
}

/**
 * Navigable href for the role/device default screen.
 * Tab hrefs use the "/index" suffix for matching, but Expo Router only
 * accepts "/(app)" for the index route, so strip it here.
 */
export function getDefaultHrefForRole(role: UserRole, isPhone = false): string {
  return getDefaultScreenForRole(role, isPhone).replace(/[/]index$/, '');
}

export function getInitialRouteNameForRole(role: UserRole, isPhone = false): string {
  const defaultHref = getDefaultScreenForRole(role, isPhone);
  const tabs = getTabsForRole(role, isPhone);
  const tab = tabs.find((entry) => entry.href === defaultHref);
  return tab?.name ?? (usesManagementTabs(isPhone) ? 'analytics' : 'index');
}

export function getTabConfigForRoute(
  routeName: string,
  roleTabs: TabConfig[],
): TabConfig | undefined {
  return roleTabs.find((tab) => tab.name === routeName);
}
