import React from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Placeholder page (i18n reference example): every visible string comes
 * from `common:placeholderPages.finances.*` in src/locales/<locale>/common.json.
 */
export const Finances: React.FC = () => {
  const { t } = useTranslation();

  return (
    <div>
      <h1 className='text-2xl font-bold text-gray-900'>{t('placeholderPages.finances.title')}</h1>
      <p className='mt-2 text-gray-600'>{t('placeholderPages.finances.subtitle')}</p>

      <div className='mt-8'>
        <div className='bg-white shadow rounded-lg'>
          <div className='px-4 py-5 sm:p-6'>
            <h3 className='text-lg leading-6 font-medium text-gray-900'>
              {t('placeholderPages.finances.cardTitle')}
            </h3>
            <div className='mt-4'>
              <p className='text-sm text-gray-500'>{t('placeholderPages.finances.body')}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
