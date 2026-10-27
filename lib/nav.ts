import { router, type Href } from 'expo-router';

/**
 * router.back() is a no-op when there is no screen to return to — on web that
 * happens after a page refresh or when a URL is opened directly.
 */
export function goBack(fallback: Href) {
  if (router.canGoBack()) router.back();
  else router.replace(fallback);
}
