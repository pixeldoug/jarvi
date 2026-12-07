import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as WebBrowser from 'expo-web-browser';

import { appsApi } from '@/api/endpoints';
import { useCurrentUser } from '@/auth/auth-provider';
import { WEB_APP_URL } from '@/lib/links';

export const appsKeys = {
  all: ['apps'] as const,
  whatsapp: ['apps', 'whatsapp'] as const,
  assistants: ['apps', 'assistants'] as const,
};

/**
 * The user connects or disconnects an app on the web and comes back, so both
 * statuses reload every time the app returns to the front (Android opens the
 * browser as another screen of the system).
 */
const RELOAD_ON_RETURN = { staleTime: 0, refetchOnWindowFocus: 'always' } as const;

/**
 * Which apps are connected (web `useAppConnections`). WhatsApp starts from
 * the signed-in user while its status loads, and stays there if the request fails.
 */
export function useAppConnections() {
  const user = useCurrentUser();
  const whatsapp = useQuery({ queryKey: appsKeys.whatsapp, queryFn: appsApi.whatsapp, ...RELOAD_ON_RETURN });
  const assistants = useQuery({ queryKey: appsKeys.assistants, queryFn: appsApi.assistants, ...RELOAD_ON_RETURN });

  const whatsappLinked = whatsapp.data ? !!whatsapp.data.linked : !!user.whatsappVerified;
  const whatsappPhone = whatsapp.data ? (whatsapp.data.phone ?? '') : (user.whatsappPhone ?? '');
  const aiLinked = (assistants.data?.tokens?.length ?? 0) > 0 || (assistants.data?.clients?.length ?? 0) > 0;

  return {
    whatsappLinked,
    whatsappPhone: whatsappLinked ? whatsappPhone : '',
    aiLinked,
    refetch: () => Promise.all([whatsapp.refetch(), assistants.refetch()]),
  };
}

/**
 * Connecting and managing an app happens on the web for now. On iOS the
 * browser is a sheet over the app and this waits for it to close, then reloads
 * what is connected; on Android the call returns at once and the reload
 * happens when the app comes back (`RELOAD_ON_RETURN`).
 */
export function useOpenWebApps(): () => void {
  const queryClient = useQueryClient();
  return () => {
    void WebBrowser.openBrowserAsync(`${WEB_APP_URL}/apps`)
      .catch(() => undefined)
      .then(() => queryClient.invalidateQueries({ queryKey: appsKeys.all }));
  };
}
