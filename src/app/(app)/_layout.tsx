import { ownHover } from '@/lib/pos/web-hover';
import { Redirect, Tabs, router, useSegments, usePathname } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Platform, View, Pressable, LayoutAnimation, Animated, Easing, useWindowDimensions, ScrollView, ActivityIndicator, StyleSheet, Image } from 'react-native';
import { Text } from '@/components/ui/Typography';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { UIContext } from '@/lib/pos/ui-context';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import type { TabConfig } from '@/lib/pos/tab-config';
import type { PosSession } from '@/lib/pos/session-context';

import { colors } from '@/lib/pos/brand';
import { QrOrdersBanner } from '@/components/qr/QrOrdersBanner';
import { useSessionStore } from '@/lib/pos/use-session-store';
import { warmKitchen } from '@/lib/pos/use-kitchen-store';
import { PhoneWebFrame } from '@/components/phone/PhoneWebFrame';
import { TabScene } from '@/components/ui/TabScene';
import { DailyWorkNavigation } from '@/components/layout/DailyWorkNavigation';
import { DesktopDailyWorkBar } from '@/components/layout/DesktopDailyWorkBar';
import {
  getBarTabs, getDailyWorkTabs, getDailyWorkGroups, getDailyWorkPhoneTabs,
  getDailyWorkDesktopTabs, getDesktopNavigationSelection,
  getPhoneNavigationSelection, usesDailyWorkNavigation,
} from '@/lib/pos/daily-work-navigation';

import { MapPin, User } from 'lucide-react-native';
import {
  APP_TAB_ROUTE_NAMES,
  AppTabRouteName,
  KITCHEN_HOME,
  isCentralKitchenSession,
  getInitialRouteNameForRole,
  getTabConfigForRoute,
} from '@/lib/pos/tab-config';

function getCurrentTabNameNormalized(segments: string[], pathname: string): AppTabRouteName {
  // 1. Try segments first
  if (segments && segments.length > 0) {
    const lastSegment = segments[segments.length - 1];
    if (lastSegment && lastSegment !== '(app)' && lastSegment !== 'index' && lastSegment !== '') {
      const found = APP_TAB_ROUTE_NAMES.find(name => name === lastSegment);
      if (found) return found;
    }
  }

  // 2. Try pathname
  const clean = (pathname || '').split('?')[0].replace(/^\/|\/$/g, '').toLowerCase();
  if (clean === '' || clean === 'index' || clean === '(app)' || clean === '(app)/index') {
    return 'index';
  }

  // Check for exact matches
  for (const name of APP_TAB_ROUTE_NAMES) {
    if (clean === name || clean === `(app)/${name}` || clean.endsWith(`/${name}`)) {
      return name as AppTabRouteName;
    }
  }

  // 3. Fuzzy matches (check if clean starts with or contains route name)
  for (const name of APP_TAB_ROUTE_NAMES) {
    if (name !== 'index' && (clean.includes(name) || clean.startsWith(name))) {
      return name as AppTabRouteName;
    }
  }

  return 'index';
}

const TAB_ROUTE_MAP: Record<AppTabRouteName, string> = {
  index: '/',
  orders: '/orders',
  kitchen: '/kitchen',
  inventory: '/inventory',
  supply: '/supply',
  settings: '/settings',
  dashboard: '/dashboard',
  analytics: '/analytics',
  finance: '/finance',
  staff: '/staff',
  branches: '/branches',
  billing: '/billing',
  menu: '/menu',
  more: '/more',
};

type CustomTabBarProps = BottomTabBarProps & {
  roleTabs: TabConfig[];
  tabBarHidden: boolean;
};

function CustomTabBar({ state, descriptors, navigation, roleTabs, tabBarHidden }: CustomTabBarProps) {
  const activeTabNames = roleTabs.map((tab) => tab.name);

  const activeTabName = state.routes[state.index]?.name;

  // Dictionary to store tab button layouts
  const [tabLayouts, setTabLayouts] = useState<Record<string, { x: number; width: number }>>({});

  // Animated values for horizontal sliding and width morphing
  const slideAnim = useRef(new Animated.Value(0)).current;
  const widthAnim = useRef(new Animated.Value(0)).current;
  const hasInitialPosition = useRef(false);

  // Hide / show animation for the tab bar (initialize to 1 if already hidden on mount)
  const hideAnim = useRef(new Animated.Value(tabBarHidden ? 1 : 0)).current; // 0 = visible, 1 = hidden
  useEffect(() => {
    Animated.timing(hideAnim, {
      toValue: tabBarHidden ? 1 : 0,
      duration: 280,
      easing: Easing.bezier(0.4, 0, 0.2, 1),
      useNativeDriver: true,
    }).start();
  }, [tabBarHidden, hideAnim]);

  const tabBarTranslateY = hideAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 120], // slide down out of view
  });
  const tabBarOpacity = hideAnim.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [1, 0.4, 0],
  });

  // Trigger smooth layout animations on active tab index switch
  useEffect(() => {
    LayoutAnimation.configureNext({
      duration: 250,
      create: {
        type: LayoutAnimation.Types.easeInEaseOut,
        property: LayoutAnimation.Properties.opacity,
      },
      update: {
        type: LayoutAnimation.Types.easeInEaseOut,
      },
    });
  }, [state.index]);

  // Animate the highlighter elements smoothly and continuously
  useEffect(() => {
    const layout = tabLayouts[activeTabName];
    if (layout) {
      if (!hasInitialPosition.current) {
        // Set initial positions instantly without delay on first load
        slideAnim.setValue(layout.x);
        widthAnim.setValue(layout.width);
        hasInitialPosition.current = true;
      } else {
        Animated.parallel([
          Animated.spring(slideAnim, {
            toValue: layout.x,
            stiffness: 160,
            damping: 20,
            mass: 0.8,
            useNativeDriver: false,
          }),
          Animated.spring(widthAnim, {
            toValue: layout.width,
            stiffness: 160,
            damping: 20,
            mass: 0.8,
            useNativeDriver: false,
          }),
        ]).start();
      }
    }
  }, [activeTabName, tabLayouts]);

  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isTablet = width >= 768;
  const isCompactMobile = width < 600;
  const bottomInset = Platform.OS === 'web' ? 24 : Math.max(12, insets.bottom + 6);
  // Task 264: on the till the bar sits over the menu, clear of the 390 px cart and the 52 px
  // category rail, so it never covers Hold or Save. It used to be 840 wide nudged 105 px left,
  // which still covered the cart's buttons on a 1280 px screen.
  const onTill = Platform.OS === 'web' && activeTabName === 'index';
  const tillArea = width - 52 - 12 - 12 - 390 - 12;
  const barWidth = onTill ? Math.max(320, Math.min(840, tillArea - 16)) : Platform.OS === 'web' ? 840 : 720;

  return (
    <Animated.View
      pointerEvents={tabBarHidden ? 'none' : 'auto'}
      style={isTablet ? {
        position: 'absolute',
        bottom: bottomInset,
        ...(onTill ? { left: 52 + 12 + Math.max(0, (tillArea - barWidth) / 2) } : { alignSelf: 'center' as const }),
        width: barWidth,
        maxWidth: '96%',
        zIndex: 100,
        transform: [{ translateY: tabBarTranslateY }],
        opacity: tabBarOpacity,
      } : {
        position: 'absolute',
        bottom: 0,
        left: 0,
        right: 0,
        width: '100%',
        zIndex: 100,
        transform: [{ translateY: tabBarTranslateY }],
        opacity: tabBarOpacity,
      }}
    >
    <View style={isTablet ? {
      flexDirection: 'row',
      backgroundColor: '#FFFFFF',
      borderRadius: 24,
      borderWidth: 1,
      borderColor: '#E2E8F0',
      height: 64,
      paddingHorizontal: 14,
      alignItems: 'center',
      justifyContent: 'space-around',
      shadowColor: '#0F172A',
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.08,
      shadowRadius: 16,
      elevation: 10,
      transform: [
        {
          translateX: 0,
        },
      ],
    } : {
      flexDirection: 'row',
      backgroundColor: '#FFFFFF',
      borderTopWidth: 1,
      borderTopColor: '#E2E8F0',
      height: 60 + Math.max(0, insets.bottom),
      paddingBottom: Math.max(4, insets.bottom),
      paddingHorizontal: 2,
      alignItems: 'center',
      justifyContent: 'space-around',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: -2 },
      shadowOpacity: 0.05,
      shadowRadius: 6,
      elevation: 8,
    }}>
      {/* Sliding Highlight Backdrop Pill (Tablet Only) */}
      {isTablet && tabLayouts[activeTabName] && (
        <Animated.View
          style={{
            position: 'absolute',
            left: slideAnim,
            width: widthAnim,
            height: 44,
            borderRadius: 16,
            backgroundColor: colors.primary,
            zIndex: 1,
          }}
        />
      )}

      {activeTabNames.map((tabName: string) => {
        const route = state.routes.find((r) => r.name === tabName);
        if (!route) return null;

        const isFocused = state.routes[state.index].name === tabName;
        const tabConfig = roleTabs.find((t) => t.name === tabName);
        if (!tabConfig) return null;

        const TabIcon = tabConfig.icon;
        const label = tabConfig.label;

        const onPress = () => {
          const event = navigation.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
          });

          if (!isFocused && !event.defaultPrevented) {
            navigation.navigate(route.name, route.params);
          }
        };

        if (!isTablet) {
          // ── Mobile Fixed Tab Button ──
          return (
            <Pressable
              key={tabName}
              onPress={onPress}
              style={({ pressed }) => ({
                flex: 1,
                alignItems: 'center',
                justifyContent: 'center',
                paddingVertical: 4,
                minHeight: 48,
                opacity: pressed ? 0.7 : 1,
                zIndex: 3,
                ...(Platform.OS === 'web' ? { cursor: 'pointer' } : {}),
              })}
            >
              <View
                style={{
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingHorizontal: 10,
                  paddingVertical: 3,
                  borderRadius: 12,
                  backgroundColor: isFocused ? 'rgba(0, 102, 178, 0.1)' : 'transparent',
                }}
              >
                <TabIcon
                  color={isFocused ? '#0066B2' : '#64748B'}
                  size={20}
                />
              </View>
              <Text
                style={{
                  color: isFocused ? '#0066B2' : '#64748B',
                  fontWeight: isFocused ? '700' : '500',
                  // Seven tabs share a phone's width once Finance is in; the
                  // longer labels only fit at the smaller size.
                  fontSize: activeTabNames.length > 6 ? 9 : 10,
                  marginTop: 2,
                  textAlign: 'center',
                  width: '100%',
                }}
                numberOfLines={1}
              >
                {label}
              </Text>
            </Pressable>
          );
        }

        // ── Tablet / Desktop Floating Tab Button ──
        return (
          <Pressable {...ownHover}
            key={tabName}
            onPress={onPress}
            onLayout={(event) => {
              const { x, width } = event.nativeEvent.layout;
              setTabLayouts((prev) => {
                if (prev[tabName]?.x === x && prev[tabName]?.width === width) {
                  return prev;
                }
                return {
                  ...prev,
                  [tabName]: { x, width },
                };
              });
            }}
            style={({ hovered, pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: 44,
              paddingVertical: 10,
              paddingHorizontal: isCompactMobile ? 8 : 14,
              borderRadius: 16,
              backgroundColor: hovered ? 'rgba(15, 23, 42, 0.02)' : 'transparent',
              transform: [{ scale: pressed ? 0.96 : (hovered ? 1.02 : 1) }],
              zIndex: 3,
              ...(Platform.OS === 'web' ? { cursor: 'pointer' } : {}),
            })}
          >
            <TabIcon
              color={isFocused ? '#FFFFFF' : '#64748B'}
              size={18}
              style={{ transform: [{ scale: isFocused ? 1.05 : 1 }] }}
            />
            <Text style={{
              color: isFocused ? '#FFFFFF' : '#64748B',
              fontWeight: isFocused ? '700' : '500',
              fontSize: 12,
              marginLeft: 8,
              letterSpacing: isFocused ? 0.1 : 0,
            }}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
    </Animated.View>
  );
}

export default function AppTabLayout() {
  const { session } = useSessionStore();
  const segments = useSegments();
  const pathname = usePathname();
  const { width } = useWindowDimensions();
  const isTablet = width >= 768;
  const isPhone = !isTablet;
  const lastTab = useRef<number | null>(null);

  const roleTabs = session ? getDailyWorkTabs(session.role, isPhone) : [];
  // What the plain tab bar shows: a manager's or cashier's Menu is mounted but lives under More (tasks 337, 365).
  const barTabs = session ? getBarTabs(session.role, isPhone) : [];
  const dailyWorkNavigation = session ? usesDailyWorkNavigation(session.role) : false;
  const dailyWorkDesktop = dailyWorkNavigation && isTablet && Platform.OS === 'web';
  const dailyWorkSidebar = dailyWorkNavigation && isTablet && Platform.OS !== 'web';

  // Tab bar visibility state (screens can still toggle via useTabBarHidden)
  const [tabBarHidden, setTabBarHidden] = useState(false);

  const segmentsRef = useRef(segments);
  useEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);

  const pathnameRef = useRef(pathname);
  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // Ctrl + ArrowRight (next tab) or Ctrl + ArrowLeft (previous tab)
      const isCtrl = e.ctrlKey || e.metaKey;
      if (!isCtrl || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) {
        return;
      }

      // Check if we are currently editing a quantity / notes / forms field (blocked inputs)
      const activeEl = document.activeElement;
      if (activeEl) {
        const tagName = activeEl.tagName.toLowerCase();
        if (tagName === 'input' || tagName === 'textarea' || (activeEl as HTMLElement).isContentEditable) {
          // Allow tab navigation ONLY if it's the POS search input or the Orders search input
          if (activeEl.id !== 'search-input' && activeEl.id !== 'orders-search-input') {
            return; // Block tab switching
          }
        }
      }

      // We are allowed to switch tabs! Prevent default browser behaviors (such as back/forward in page history)
      e.preventDefault();

      // Cycle the destinations visible in this layout, including the Kitchen shortcut.
      const visibleTabs = dailyWorkNavigation && session
        ? (dailyWorkDesktop ? getDailyWorkDesktopTabs(session.role) : dailyWorkSidebar
          ? getDailyWorkGroups(session.role, false).flatMap(group => group.tabs)
          : getDailyWorkPhoneTabs(session.role))
        : APP_TAB_ROUTE_NAMES.flatMap(name => barTabs.filter(tab => tab.name === name));
      const activeTabNames = visibleTabs.map(tab => tab.name);

      if (activeTabNames.length <= 1) return;

      const normalizedTabName = getCurrentTabNameNormalized(segmentsRef.current, pathnameRef.current);
      const currentTabName = dailyWorkDesktop && session
        ? getDesktopNavigationSelection(session.role, normalizedTabName)
        : dailyWorkNavigation && !dailyWorkSidebar
        ? getPhoneNavigationSelection(normalizedTabName)
        : normalizedTabName;
      let currentIndex = activeTabNames.indexOf(currentTabName);

      console.log('[AppTabLayout Debug]', {
        segments: segmentsRef.current,
        pathname: pathnameRef.current,
        currentTab: currentTabName,
        activeTabNames,
        currentIndex
      });

      if (currentIndex === -1) {
        console.warn('[AppTabLayout] Current tab name not found in active tabs list. Falling back to POS (index 0).', currentTabName);
        currentIndex = 0; // Graceful fallback to guarantee no dead ends
      }

      let nextIndex = currentIndex;
      if (e.key === 'ArrowRight') {
        nextIndex = (currentIndex + 1) % activeTabNames.length;
      } else if (e.key === 'ArrowLeft') {
        nextIndex = (currentIndex - 1 + activeTabNames.length) % activeTabNames.length;
      }

      const targetTabName = activeTabNames[nextIndex];
      const targetTabPath = dailyWorkNavigation
        ? visibleTabs[nextIndex]?.href.replace(/[/]index$/, '')
        : TAB_ROUTE_MAP[targetTabName as AppTabRouteName];
      if (!targetTabPath) return;
      console.log('[AppTabLayout] Navigating to tab:', targetTabName, 'via path:', targetTabPath);
      router.push(targetTabPath as Parameters<typeof router.push>[0]);
    };

    window.addEventListener('keydown', handleGlobalKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown, true);
    };
  }, [roleTabs, barTabs, dailyWorkNavigation, dailyWorkDesktop, dailyWorkSidebar, session]);

  // Task 379: an owner or admin reaches the kitchen from here, so its data loads quietly a moment after
  // the app is up (not racing the first screen) and is ready when they open it.
  const warmsKitchen = (session?.role === 'owner' || session?.role === 'admin')
    && (session?.accessibleBranches ?? []).some((b) => b.branch_type === 'CENTRAL_KITCHEN' || b.branch_type === 'WAREHOUSE');
  useEffect(() => {
    if (!warmsKitchen) return;
    const timer = setTimeout(warmKitchen, 1500);
    return () => clearTimeout(timer);
  }, [warmsKitchen]);

  const userRole = session?.role || 'cashier';
  const initialRouteName = getInitialRouteNameForRole(userRole, isPhone);
  // Show the global header for owners and admins on tablet/desktop
  const showHeader = session && isTablet && (session.role === 'owner' || session.role === 'admin');

  // The Central Kitchen login has its own screens and none of these tabs.
  if (session && isCentralKitchenSession(session)) return <Redirect href={KITCHEN_HOME as never} />;

  return (
    <UIContext.Provider value={{ tabBarHidden, setTabBarHidden }}>
      <PhoneWebFrame active={isPhone}>
      <View style={{ flex: 1, backgroundColor: '#F8FAFC' }}>
        {showHeader && (
          <GlobalHeader session={session} />
        )}
        {/* Task 333: table orders customers have sent, waiting for the till. */}
        {session && (session.role === 'owner' || session.role === 'admin' || session.role === 'manager' || session.role === 'cashier') ? (
          <QrOrdersBanner active topInset={!showHeader} />
        ) : null}
        <View style={{ flex: 1 }}>
          <Tabs
            initialRouteName={initialRouteName}
            tabBar={(props) => dailyWorkDesktop
              ? <DesktopDailyWorkBar {...props} role={userRole} hidden={tabBarHidden} />
              : dailyWorkNavigation
              ? <DailyWorkNavigation {...props} role={userRole} sidebar={dailyWorkSidebar} hidden={tabBarHidden} />
              : <CustomTabBar {...props} roleTabs={barTabs} tabBarHidden={tabBarHidden} />}
            screenOptions={{
              // Task 250: a tab out of view stops redrawing until it is shown again.
              freezeOnBlur: true,
              headerShown: false,
              tabBarPosition: dailyWorkSidebar ? 'left' : 'bottom',
            }}
            // Task 291: the tab being opened fades in (and slides on a phone).
            screenLayout={({ children, navigation, route }) => <TabScene navigation={navigation} routeKey={route.key} slide={isPhone} lastIndex={lastTab}>{children}</TabScene>}
          >
            {APP_TAB_ROUTE_NAMES.map((routeName) => {
              const tab = getTabConfigForRoute(routeName, roleTabs);

              if (!tab) {
                return (
                  <Tabs.Screen
                    key={routeName}
                    name={routeName}
                    options={{
                      href: null,
                    }}
                  />
                );
              }

              const TabIcon = tab.icon;

              return (
                <Tabs.Screen
                  key={routeName}
                  name={routeName}
                  options={{
                    title: tab.label,
                    headerShown: false,
                    tabBarIcon: ({ color, size }) => (
                      <TabIcon color={color} size={size} />
                    ),
                  }}
                />
              );
            })}
          </Tabs>
        </View>
        {!session && (
          <View
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: '#ffffff',
              justifyContent: 'center',
              alignItems: 'center',
              zIndex: 999999,
            }}
          >
            <ActivityIndicator size="large" color="#0066b2" />
          </View>
        )}
      </View>
      </PhoneWebFrame>
    </UIContext.Provider>
  );
}

// ─── Global Header ────────────────────────────────────────────────────────────
// Static info bar for owners/admins showing tenant context.
// Branch context is set at login and never changes while logged in.

const headerLogo = require('@/../assets/images/le-leban-logo.jpg') as number;

function GlobalHeader({ session }: { session: PosSession | null }) {
  // Hooks must run on every render: resolve insets before any early return.
  const insets = useSafeAreaInsets();
  if (!session) return null;

  const isOwner = session.role === 'owner';
  const isWeb = Platform.OS === 'web';
  const headerHeight = isWeb ? 50 : 50 + insets.top;
  const paddingTop = isWeb ? 0 : insets.top;

  return (
    <View style={[styles.headerContainer, { height: headerHeight, paddingTop }]}>
      {/* Left side: Logo and Role Badge */}
      <View style={styles.leftSection}>
        <Image
          source={headerLogo}
          style={{ width: 56, height: 26 }}
          resizeMode="contain"
          accessibilityLabel="Le Laban logo"
        />
        <View style={styles.roleBadge}>
          <Text style={styles.roleText}>{session.role.toUpperCase()}</Text>
        </View>
        {/* Tenant name — shown instead of a branch for owners */}
        <Text style={styles.tenantName}>{session.tenantName}</Text>
      </View>

      {/* Right side: Profile and Branch (for managers/admins) */}
      <View style={styles.rightSection}>
        {/* Show branch badge only for non-owner roles */}
        {!isOwner && (
          <View style={styles.branchBadge}>
            <MapPin size={13} color="#0066b2" />
            <Text style={styles.branchBadgeText}>{session.branchName}</Text>
          </View>
        )}

        {/* Profile Chip */}
        <View style={styles.profileChip}>
          <User size={12} color="#64748B" />
          <Text style={styles.profileText}>{session.displayName}</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  headerContainer: {
    height: 50,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    zIndex: 9999,
    ...Platform.select({
      web: {
        boxShadow: '0 1px 3px 0 rgba(0, 0, 0, 0.05)',
      },
      default: {
        elevation: 2,
      }
    })
  },
  leftSection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  tenantName: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748B',
  },
  roleBadge: {
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#DBEAFE',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  roleText: {
    fontSize: 9,
    fontWeight: '800',
    color: '#1E40AF',
    letterSpacing: 0.5,
  },
  rightSection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  branchBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#DBEAFE',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    gap: 6,
    height: 34,
  },
  branchBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1E40AF',
  },
  profileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    gap: 6,
    height: 34,
  },
  profileText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
});

