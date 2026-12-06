import { useQuery } from '@tanstack/react-query';

import { appsApi } from '@/api/endpoints';
import { useCurrentUser } from '@/auth/auth-provider';

export const appsKeys = {
  whatsapp: ['apps', 'whatsapp'] as const,
  assistants: ['apps', 'assistants'] as const,
};

/**
 * Which apps are connected (web `useAppConnections`). WhatsApp starts from
 * the signed-in user while its status loads, and stays there if the request fails.
 */
export function useAppConnections() {
  const user = useCurrentUser();
  const whatsapp = useQuery({ queryKey: appsKeys.whatsapp, queryFn: appsApi.whatsapp });
  const assistants = useQuery({ queryKey: appsKeys.assistants, queryFn: appsApi.assistants });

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
