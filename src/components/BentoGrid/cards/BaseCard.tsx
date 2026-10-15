'use client';

import type {
  CSSProperties,
  PointerEventHandler,
  ReactNode,
  WheelEventHandler,
} from 'react';
import { motion } from 'framer-motion';
import type { CardPosition, ThemeConfig } from '../BentoGrid.types';

interface BaseCardProps {
  id: string;
  position: CardPosition;
  theme: ThemeConfig;
  isFocused?: boolean;
  entranceIndex?: number;
  className?: string;
  shellClassName?: string;
  shellStyle?: CSSProperties;
  positionMode?: 'absolute' | 'fixed';
  hoverEnabled?: boolean;
  motionMode?: 'spring' | 'instant';
  ariaLabel?: string;
  href?: string;
  children: ReactNode;
  onClick?: () => void;
  onHoverStart?: () => void;
  onHoverEnd?: () => void;
  onPointerDown?: PointerEventHandler<HTMLDivElement>;
  onWheel?: WheelEventHandler<HTMLDivElement>;
}

export function BaseCard({
  id,
  position,
  theme,
  isFocused = false,
  className,
  shellClassName,
  shellStyle,
  positionMode = 'absolute',
  hoverEnabled = true,
  ariaLabel,
  href,
  children,
  onClick,
  onHoverStart,
  onHoverEnd,
  onPointerDown,
  onWheel,
}: BaseCardProps) {
  const isInteractive = Boolean(onClick) || Boolean(href);
  const shell = (
    <div
      data-bento-cell
      className={[
        'h-full w-full overflow-hidden transition-all duration-300 ease-out',
        shellClassName,
      ].filter(Boolean).join(' ')}
      style={{
        background: theme.card.background,
        border: isFocused ? `1px solid ${theme.accent.primary}66` : theme.card.border,
        borderRadius: theme.card.borderRadius,
        boxShadow: isFocused
          ? `0 0 0 3px ${theme.accent.primary}, ${theme.card.hoverShadow}`
          : theme.card.shadow,
        ...shellStyle,
      }}
    >
      {children}
    </div>
  );

  return (
    <motion.div
      key={id}
      className={[
        positionMode,
        isInteractive ? 'cursor-pointer' : 'cursor-default',
        'select-none',
        className,
      ].filter(Boolean).join(' ')}
      style={{
        width: position.width,
        height: position.height,
      }}
      // Mount in place, fully drawn: cards mount as the board pans, and a
      // fade-in there reads as the board loading.
      initial={{ opacity: 1, x: position.x, y: position.y, rotate: position.rotation }}
      animate={{
        opacity: 1,
        x: position.x,
        y: position.y,
        rotate: position.rotation,
      }}
      // Exit must complete on the same frame so AnimatePresence cannot reuse
      // the existing DOM node if the card's id is respawned by the queue
      // before exit finishes — that reuse would interpolate the node from its
      // old position to the new one via spring, "flying" across the viewport.
      exit={{ opacity: 0, transition: { duration: 0 } }}
      transition={{
        type: 'spring',
        stiffness: 300,
        damping: 30,
        opacity: { duration: 0.35, ease: 'easeOut' },
      }}
      // Slabs lift on hover and give when pressed (.slab-lift); the image inside grows.
      onHoverStart={onHoverStart}
      onHoverEnd={onHoverEnd}
      onClick={onClick}
      onPointerDown={onPointerDown}
      onWheel={onWheel}
      aria-label={ariaLabel}
    >
      {/* A slab in the tray: an edge under it and a shadow. One you can open lifts on hover and gives when pressed. */}
      <div
        className={['slab h-full w-full', isInteractive && hoverEnabled && 'slab-lift'].filter(Boolean).join(' ')}
        style={{ '--slab-radius': `${theme.card.borderRadius}px` } as CSSProperties}
      >
        {href ? (
          <a
            href={href}
            aria-label={ariaLabel}
            className="block h-full w-full no-underline text-inherit"
          >
            {shell}
          </a>
        ) : (
          shell
        )}
      </div>
    </motion.div>
  );
}
