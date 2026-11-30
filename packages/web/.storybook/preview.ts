import type { Preview } from '@storybook/react';
// i18n first: stories render t() text, and the toolbar switches the language.
import { applyLocale } from '../src/i18n';
import { DEFAULT_LOCALE, isLocale } from '@jarvi/shared';
import '../src/styles/reset.css';
import '../src/styles/globals.css';

const preview: Preview = {
  decorators: [
    (Story, context) => {
      const locale = context.globals.locale;
      void applyLocale(isLocale(locale) ? locale : DEFAULT_LOCALE);
      return Story();
    },
  ],
  parameters: {
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i,
      },
    },
    backgrounds: {
      default: 'light',
      values: [
        {
          name: 'light',
          value: '#ffffff',
        },
        {
          name: 'dark',
          value: '#1a1a1a',
        },
      ],
    },
  },
  globalTypes: {
    locale: {
      description: 'UI language',
      defaultValue: DEFAULT_LOCALE,
      toolbar: {
        title: 'Language',
        icon: 'globe',
        items: [
          { value: 'pt-BR', title: 'Português (Brasil)' },
          { value: 'en-US', title: 'English (US)' },
        ],
        dynamicTitle: true,
      },
    },
    theme: {
      description: 'Global theme for components',
      defaultValue: 'light',
      toolbar: {
        title: 'Theme',
        icon: 'circlehollow',
        items: ['light', 'dark'],
        dynamicTitle: true,
      },
    },
  },
};

export default preview;
