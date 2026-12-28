import { useKitchenStore, warmKitchen } from '@/lib/pos/use-kitchen-store';

jest.mock('@/lib/pos/kitchen-service', () => ({}));
jest.mock('@/lib/pos/kitchen-analytics-service', () => ({}));
jest.mock('@/lib/pos/kitchen-access-service', () => ({}));
jest.mock('@/lib/pos/use-session-store', () => ({ useSessionStore: { getState: () => ({ session: null }) } }));
jest.mock('expo-router', () => ({ useFocusEffect: jest.fn() }));

// Task 379: warming the kitchen starts one load, once, before a screen asks for it.
test('warmKitchen starts a load once and does nothing when loaded or loading', () => {
  const load = jest.fn(async () => undefined);
  useKitchenStore.setState({ loaded: false, loading: false, load });
  warmKitchen();
  expect(load).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledWith(true);
  useKitchenStore.setState({ loading: true });
  warmKitchen();
  useKitchenStore.setState({ loading: false, loaded: true });
  warmKitchen();
  expect(load).toHaveBeenCalledTimes(1);
});
