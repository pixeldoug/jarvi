import type { ImageSourcePropType } from 'react-native';

/**
 * The apps of the Apps screen, in the web's order (web `APP_CATALOG`). Names
 * and descriptions are `apps:catalog.<id>`. `available: false` shows "Em breve".
 */
export type AppId = 'whatsapp' | 'ai' | 'gmail' | 'outlookMail' | 'googleCalendar' | 'alexa' | 'siri';

export interface AppEntry {
  id: AppId;
  /** null: no logo of its own (drawn with an icon). */
  logo: ImageSourcePropType | null;
  available: boolean;
}

export const APP_CATALOG: AppEntry[] = [
  { id: 'whatsapp', logo: require('../../../assets/images/apps/whatsapp.png'), available: true },
  { id: 'ai', logo: null, available: true },
  { id: 'gmail', logo: require('../../../assets/images/apps/gmail.png'), available: false },
  { id: 'outlookMail', logo: require('../../../assets/images/apps/outlook.png'), available: false },
  { id: 'googleCalendar', logo: require('../../../assets/images/apps/google-calendar.png'), available: false },
  { id: 'alexa', logo: require('../../../assets/images/apps/alexa.png'), available: false },
  { id: 'siri', logo: require('../../../assets/images/apps/siri.png'), available: false },
];
