/**
 * Store links for the native app. Set them per deploy until the apps are
 * published; without them the buttons fall back to the web app sign-up.
 */
export const APP_STORE_URL = process.env.NEXT_PUBLIC_APP_STORE_URL?.trim() || '';
export const PLAY_STORE_URL = process.env.NEXT_PUBLIC_PLAY_STORE_URL?.trim() || '';
