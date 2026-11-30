/**
 * WhatsNewCard Component - Jarvi Web
 *
 * Figma: https://www.figma.com/design/TM2wS5y3DkyW9bvfP7xzHK/JarviDS-App
 * Node: 40001781:323
 */

import React from 'react';
import {
  Bell,
  CardsThree,
  ChatTeardropText,
  X,
  type IconProps,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Button } from '../Button';
import styles from './WhatsNewCard.module.css';

type PhosphorIcon = React.ComponentType<IconProps>;

export interface WhatsNewCardFeature {
  /** Feature description shown beside the icon. */
  label: React.ReactNode;
  /** Phosphor icon used for this feature. */
  icon: PhosphorIcon;
}

export interface WhatsNewCardProps {
  className?: string;
  size?: 'default' | 'compact';
  variant?: 'default' | 'welcome';
  eyebrow?: React.ReactNode;
  heading?: React.ReactNode;
  bodyLabel?: React.ReactNode;
  features?: WhatsNewCardFeature[];
  actionLabel?: React.ReactNode;
  onAction?: () => void;
  secondaryActionLabel?: React.ReactNode;
  onSecondaryAction?: () => void;
  actionDisabled?: boolean;
  actionLoading?: boolean;
  /** Optional artwork or media rendered in the card header. */
  media?: React.ReactNode;
  /** Renders the close control on the floating card when provided. */
  onClose?: () => void;
  closeLabel?: string;
}

type FeatureId = 'tasks' | 'reminders' | 'chat';

/** Default features: ids + icons only; labels resolve in render (ui:whatsNewCard.*). */
const DEFAULT_FEATURES: ReadonlyArray<{ id: FeatureId; icon: PhosphorIcon }> = [
  { id: 'tasks', icon: CardsThree },
  { id: 'reminders', icon: Bell },
  { id: 'chat', icon: ChatTeardropText },
];

const WELCOME_MEDIA = (
  <picture>
    <source srcSet="/assets/whatsapp-welcome.avif" type="image/avif" />
    <source srcSet="/assets/whatsapp-welcome.webp" type="image/webp" />
    <img
      src="/assets/whatsapp-welcome.webp"
      width="1024"
      height="491"
      alt=""
      loading="eager"
      decoding="async"
    />
  </picture>
);

export function WhatsNewCard({
  className = '',
  size = 'default',
  variant = 'default',
  eyebrow,
  heading,
  bodyLabel,
  features,
  actionLabel,
  onAction,
  secondaryActionLabel,
  onSecondaryAction,
  actionDisabled = false,
  actionLoading = false,
  media,
  onClose,
  closeLabel,
}: WhatsNewCardProps) {
  const { t } = useTranslation(['ui', 'common']);
  const cardClasses = [styles.card, className].filter(Boolean).join(' ');
  const isWelcome = variant === 'welcome';
  const resolvedEyebrow =
    eyebrow ?? (isWelcome ? t('whatsNewCard.welcome.eyebrow') : t('whatsNewCard.floating.eyebrow'));
  const resolvedHeading =
    heading ?? (isWelcome ? t('whatsNewCard.welcome.heading') : t('whatsNewCard.floating.heading'));
  const resolvedBodyLabel = bodyLabel ?? (isWelcome ? t('whatsNewCard.welcome.bodyLabel') : null);
  const resolvedFeatures: WhatsNewCardFeature[] =
    features ??
    DEFAULT_FEATURES.map(({ id, icon }) => ({
      icon,
      label: isWelcome ? t(`whatsNewCard.welcome.features.${id}`) : t(`whatsNewCard.floating.features.${id}`),
    }));
  const resolvedActionLabel = actionLabel ?? t('common:actions.connect');
  const resolvedSecondaryActionLabel =
    secondaryActionLabel ?? (isWelcome ? t('whatsNewCard.welcome.skip') : t('whatsNewCard.floating.dismiss'));
  const resolvedCloseLabel = closeLabel ?? t('common:actions.close');
  const resolvedMedia = media ?? WELCOME_MEDIA;

  return (
    <article className={cardClasses} data-size={size} data-variant={variant}>
      <div className={styles.media}>
        {resolvedMedia && <div className={styles.mediaContent}>{resolvedMedia}</div>}

        {onClose && !isWelcome && (
          <Button
            className={styles.closeButton}
            variant="secondary"
            size="small"
            icon={X}
            iconPosition="icon-only"
            aria-label={resolvedCloseLabel}
            onClick={onClose}
          />
        )}
      </div>

      <div className={styles.content}>
        <div className={styles.copy}>
          <header className={styles.header}>
            <p className={styles.eyebrow}>{resolvedEyebrow}</p>
            <h2 className={styles.heading}>{resolvedHeading}</h2>
          </header>

          <div className={styles.body}>
            {resolvedBodyLabel && <p className={styles.bodyLabel}>{resolvedBodyLabel}</p>}
            {resolvedFeatures.length > 0 && (
              <ul className={styles.features}>
                {resolvedFeatures.map(({ icon: Icon, label }, index) => (
                  <li className={styles.feature} key={index}>
                    <Icon
                      className={styles.featureIcon}
                      size={16}
                      weight="regular"
                      aria-hidden="true"
                    />
                    <span>{label}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className={styles.actions}>
          <Button
            fullWidth
            size="small"
            onClick={onAction}
            disabled={actionDisabled}
            loading={actionLoading}
          >
            {resolvedActionLabel}
          </Button>
          {resolvedSecondaryActionLabel && (
            <Button
              fullWidth
              variant="secondary"
              size="small"
              onClick={onSecondaryAction}
              disabled={actionDisabled || actionLoading}
            >
              {resolvedSecondaryActionLabel}
            </Button>
          )}
        </div>
      </div>
    </article>
  );
}
